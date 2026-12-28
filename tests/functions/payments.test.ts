import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, type TestDb } from '../db/harness';
import { createBackend } from '../support/functions';

let db: TestDb;
let backend: Awaited<ReturnType<typeof createBackend>>;

beforeAll(async () => {
  db = await createTestDb();
  backend = await createBackend(db);
});
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => db.close());

const sessionIdOf = (url: string) => url.split('/').pop()!;
const purchasesOf = (artworkId: string) =>
  db.admin(`SELECT * FROM purchases WHERE artwork_id = $1 ORDER BY created_at, status`, [artworkId]);
const statusOf = async (artworkId: string) => (await db.artwork(artworkId)).status;

async function listing(price = 100) {
  const seller = await db.createArtist();
  return { seller, artwork: await db.createArtwork(seller.artistId, price), buyer: await db.createUser('buyer') };
}

async function checkout(buyer: string, artworkId: string) {
  const result = await backend.call('stripe-checkout', buyer, { artworkId });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return backend.stripe.sessions.get(sessionIdOf(result.body.url))!;
}

describe('checkout', () => {
  it('charges the database price with a 10% fee and pays out to the artist', async () => {
    const { seller, artwork, buyer } = await listing(1234.55);
    const result = await backend.call('stripe-checkout', buyer, { artworkId: artwork, price: 1, amount_cents: 1 });
    const { request } = backend.stripe.sessions.get(sessionIdOf(result.body.url))!;
    expect(request['line_items[0][price_data][unit_amount]']).toBe('123455');
    expect(request['payment_intent_data[application_fee_amount]']).toBe('12346');
    expect(request['payment_intent_data[transfer_data][destination]']).toBe(seller.accountId);
    expect(request.success_url).toBe('https://www.artisanvaults.com/#/payment-success?session={CHECKOUT_SESSION_ID}');
    expect(await purchasesOf(artwork)).toMatchObject([
      { status: 'pending', amount_cents: 123455, marketplace_fee_cents: 12346, artist_amount_cents: 111109 },
    ]);
    expect(await statusOf(artwork)).toBe('pending');
  });

  it('sells several artworks by one artist in one session', async () => {
    const { seller, artwork, buyer } = await listing(100);
    const second = await db.createArtwork(seller.artistId, 50.5);
    const { status, body } = await backend.call('stripe-cart-checkout', buyer, { artworkIds: [artwork, second] });
    expect(status).toBe(200);
    const session = backend.stripe.pay(sessionIdOf(body.url));
    expect(session.request['payment_intent_data[application_fee_amount]']).toBe('1505');
    await backend.sendEvent('checkout.session.completed', session);
    expect([await statusOf(artwork), await statusOf(second)]).toEqual(['sold', 'sold']);
  });

  it('reserves all items or none', async () => {
    const { seller, artwork, buyer } = await listing();
    const taken = await db.createArtwork(seller.artistId, 10, 'pending');
    const { status } = await backend.call('stripe-cart-checkout', buyer, { artworkIds: [artwork, taken] });
    expect(status).toBe(409);
    expect(await statusOf(artwork)).toBe('available');
    expect(await purchasesOf(artwork)).toEqual([]);
  });

  it('rejects invalid requests with a clear message', async () => {
    const { seller, artwork, buyer } = await listing();
    const other = await listing();
    const unready = await db.createArtist({ payable: false });
    const unpayable = await db.createArtwork(unready.artistId);
    const cases: [string | null, unknown, number, RegExp][] = [
      [null, [artwork], 401, /sign in/],
      [seller.userId, [artwork], 400, /your own/],
      [buyer, [artwork, other.artwork], 400, /different artists/],
      [buyer, [unpayable], 400, /not set up payments/],
      [buyer, [], 400, /No items/],
      [buyer, ["x' OR 1=1"], 400, /Invalid/],
      [buyer, [crypto.randomUUID()], 404, /not be found/],
    ];
    for (const [user, artworkIds, status, message] of cases) {
      const result = await backend.call('stripe-cart-checkout', user, { artworkIds });
      expect(result.status).toBe(status);
      expect(result.body.error).toMatch(message);
    }
    expect(await statusOf(artwork)).toBe('available');
  });

  it('lets exactly one of many simultaneous buyers reserve an artwork', async () => {
    const { artwork } = await listing();
    const buyers = await Promise.all(Array.from({ length: 10 }, () => db.createUser()));
    const results = await Promise.all(buyers.map((b) => backend.call('stripe-checkout', b, { artworkId: artwork })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(9);
    expect(await purchasesOf(artwork)).toHaveLength(1);
  });

  it('undoes the reservation and hides the reason when Stripe fails', async () => {
    const { artwork, buyer } = await listing();
    backend.stripe.failNext = 'POST /v1/checkout/sessions';
    const result = await backend.call('stripe-checkout', buyer, { artworkId: artwork });
    expect(result.status).toBe(500);
    expect(JSON.stringify(result.body)).not.toContain('secret internal detail');
    expect(await statusOf(artwork)).toBe('available');
  });

  it('expires the session when it cannot be saved', async () => {
    const { artwork, buyer } = await listing();
    const before = new Set(backend.stripe.sessions.keys());
    backend.faults.supabase = 'PATCH /rest/v1/purchases';
    expect((await backend.call('stripe-checkout', buyer, { artworkId: artwork })).status).toBe(500);
    const created = [...backend.stripe.sessions.values()].filter((s) => !before.has(s.id));
    expect(created.map((s) => s.status)).toEqual(['expired']);
    expect(await statusOf(artwork)).toBe('available');
  });

  it('recovers artwork left behind by a checkout that crashed before reaching Stripe', async () => {
    const { artwork, buyer } = await listing();
    await db.service(`SELECT * FROM reserve_artworks($1, $2, 10)`, [await db.createUser(), [artwork]]);
    expect((await backend.call('stripe-checkout', buyer, { artworkId: artwork })).status).toBe(409);
    await db.admin(`UPDATE purchases SET created_at = now() - interval '11 minutes' WHERE artwork_id = $1`, [artwork]);
    await checkout(buyer, artwork);
  });
});

describe('leaving checkout', () => {
  it('puts the artwork back on sale when the buyer cancels', async () => {
    const { artwork, buyer } = await listing();
    const session = await checkout(buyer, artwork);
    expect((await backend.call('stripe-cancel-checkout', buyer, { artworkId: artwork })).status).toBe(200);
    expect(session.status).toBe('expired');
    expect(await statusOf(artwork)).toBe('available');
    expect(await purchasesOf(artwork)).toMatchObject([{ status: 'cancelled' }]);
  });

  it("does not let anyone cancel another buyer's checkout", async () => {
    const { artwork, buyer } = await listing();
    const session = await checkout(buyer, artwork);
    await backend.call('stripe-cancel-checkout', await db.createUser(), { artworkId: artwork });
    expect(session.status).toBe('open');
    expect(await statusOf(artwork)).toBe('pending');
  });

  it('replaces the old session when the same buyer starts again', async () => {
    const { artwork, buyer } = await listing();
    const first = await checkout(buyer, artwork);
    const second = await checkout(buyer, artwork);
    expect([first.status, second.status]).toEqual(['expired', 'open']);
  });

  it('refuses to cancel once the buyer has paid, even before the webhook arrives', async () => {
    const { artwork, buyer } = await listing();
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    expect((await backend.call('stripe-cancel-checkout', buyer, { artworkId: artwork })).status).toBe(409);
    expect((await backend.call('stripe-checkout', buyer, { artworkId: artwork })).status).toBe(409);
    await backend.sendEvent('checkout.session.completed', session);
    expect(await statusOf(artwork)).toBe('sold');
  });

  it('releases the artwork when the session expires', async () => {
    const { artwork, buyer } = await listing();
    await backend.sendEvent('checkout.session.expired', await checkout(buyer, artwork));
    expect(await statusOf(artwork)).toBe('available');
  });

  it('releases the artwork on expiry even if the session id was never saved', async () => {
    const { artwork, buyer } = await listing();
    const session = await checkout(buyer, artwork);
    await db.admin(`UPDATE purchases SET stripe_checkout_session_id = NULL WHERE artwork_id = $1`, [artwork]);
    await backend.sendEvent('checkout.session.expired', session);
    expect(await statusOf(artwork)).toBe('available');
  });
});

describe('payment', () => {
  it('marks the artwork sold, hides its price, and stores where to ship it', async () => {
    const { seller, artwork, buyer } = await listing(200);
    const address = { line1: '1 Main St', city: 'Springfield', country: 'US' };
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id, {
      customer_details: { email: 'buyer@example.com' },
      collected_information: { shipping_details: { name: 'Bea Buyer', address } },
    });
    expect((await backend.sendEvent('checkout.session.completed', session)).status).toBe(200);
    expect(await db.anon(`SELECT status, price FROM artworks WHERE id = $1`, [artwork])).toEqual([{ status: 'sold', price: null }]);

    const sale = `SELECT amount_cents, shipping_name, shipping_address, buyer_email FROM purchases WHERE artwork_id = '${artwork}'`;
    const expected = [{ amount_cents: 20000, shipping_name: 'Bea Buyer', shipping_address: address, buyer_email: 'buyer@example.com' }];
    expect(await db.as(seller.userId, sale)).toEqual(expected);
    expect(await db.as(buyer, sale)).toEqual(expected);
    expect(await db.anon(sale)).toEqual([]);
    expect((await backend.call('stripe-checkout', await db.createUser(), { artworkId: artwork })).status).toBe(409);
  });

  it('is recorded once when Stripe delivers the event several times', async () => {
    const { artwork, buyer } = await listing();
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    const deliver = () => backend.sendEvent('checkout.session.completed', session, { id: 'evt_repeat' });
    const results = await Promise.all([deliver(), deliver(), deliver(), deliver(), deliver()]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await deliver()).body.duplicate).toBe(true);
    expect(await purchasesOf(artwork)).toHaveLength(1);
    expect(backend.stripe.refunds).toEqual([]);
  });

  it('is not lost when the database fails while handling the event', async () => {
    const { artwork, buyer } = await listing();
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    backend.faults.supabase = 'POST /rest/v1/rpc/fulfill_checkout';
    expect((await backend.sendEvent('checkout.session.completed', session, { id: 'evt_retry' })).status).toBe(500);
    expect((await backend.sendEvent('checkout.session.completed', session, { id: 'evt_retry' })).status).toBe(200);
    expect(await statusOf(artwork)).toBe('sold');
  });

  it('keeps the reservation after a declined card, because the buyer can retry', async () => {
    const { artwork, buyer } = await listing();
    const session = await checkout(buyer, artwork);
    await backend.sendEvent('payment_intent.payment_failed', { id: 'pi_x', object: 'payment_intent' });
    expect(await statusOf(artwork)).toBe('pending');
    expect((await backend.call('stripe-checkout', await db.createUser(), { artworkId: artwork })).status).toBe(409);
    await backend.sendEvent('checkout.session.completed', backend.stripe.pay(session.id));
    expect(await statusOf(artwork)).toBe('sold');
  });

  it('waits for delayed payment methods to settle', async () => {
    const start = async () => {
      const { artwork, buyer } = await listing();
      const session = backend.stripe.pay((await checkout(buyer, artwork)).id, { payment_status: 'unpaid' });
      await backend.sendEvent('checkout.session.completed', session);
      expect(await statusOf(artwork)).toBe('pending');
      return { artwork, session };
    };
    const settled = await start();
    await backend.sendEvent('checkout.session.async_payment_succeeded', { ...settled.session, payment_status: 'paid' });
    expect(await statusOf(settled.artwork)).toBe('sold');

    const bounced = await start();
    await backend.sendEvent('checkout.session.async_payment_failed', bounced.session);
    expect(await statusOf(bounced.artwork)).toBe('available');
    expect(await purchasesOf(bounced.artwork)).toMatchObject([{ status: 'failed' }]);
  });

  it('refunds a buyer whose artwork went to someone else, and retries a failed refund', async () => {
    const { artwork, buyer } = await listing(300);
    const session = await checkout(buyer, artwork);
    // Force the state that should never happen: the reservation is gone but the session is still payable.
    await db.admin(`UPDATE purchases SET status = 'cancelled' WHERE artwork_id = $1`, [artwork]);
    await db.admin(`UPDATE artworks SET status = 'available' WHERE id = $1`, [artwork]);
    const winner = await checkout(await db.createUser(), artwork);
    await backend.sendEvent('checkout.session.completed', backend.stripe.pay(winner.id));

    backend.stripe.pay(session.id);
    backend.stripe.failNext = 'POST /v1/refunds';
    expect((await backend.sendEvent('checkout.session.completed', session, { id: 'evt_late' })).status).toBe(500);
    expect((await backend.sendEvent('checkout.session.completed', session, { id: 'evt_late' })).status).toBe(200);
    expect(backend.stripe.refunds).toEqual([
      { payment_intent: session.payment_intent, amount: '30000', reverse_transfer: 'true', refund_application_fee: 'true' },
    ]);
    expect((await purchasesOf(artwork)).map((p) => p.status).sort()).toEqual(['paid', 'refunded']);
    expect(await statusOf(artwork)).toBe('sold');
  });
});

describe('refunds', () => {
  const charge = (session: { payment_intent: string | null }, refunded = true) => ({
    id: 'ch_1',
    object: 'charge',
    payment_intent: session.payment_intent,
    refunded,
  });

  async function sell(artwork: string, buyer: string) {
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    await backend.sendEvent('checkout.session.completed', session);
    return session;
  }

  it('put the artwork back on sale at its original price', async () => {
    const { artwork, buyer } = await listing(75.25);
    await backend.sendEvent('charge.refunded', charge(await sell(artwork, buyer)));
    expect(await db.artwork(artwork)).toMatchObject({ status: 'available', price: '75.25', sold_at: null });
    expect(await purchasesOf(artwork)).toMatchObject([{ status: 'refunded' }]);
  });

  it('keep the sale when only part of the amount is refunded', async () => {
    const { artwork, buyer } = await listing();
    await backend.sendEvent('charge.refunded', charge(await sell(artwork, buyer), false));
    expect(await statusOf(artwork)).toBe('sold');
  });

  it('win over a payment event that arrives late', async () => {
    const { artwork, buyer } = await listing();
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    await backend.sendEvent('charge.refunded', charge(session));
    await backend.sendEvent('checkout.session.completed', session);
    expect(await purchasesOf(artwork)).toMatchObject([{ status: 'refunded' }]);
    expect(await statusOf(artwork)).toBe('available');
  });

  it('do not disturb a later sale of the same artwork', async () => {
    const { artwork, buyer } = await listing();
    const first = await sell(artwork, buyer);
    await backend.sendEvent('charge.refunded', charge(first));
    await sell(artwork, await db.createUser());
    await backend.sendEvent('charge.refunded', charge(first));
    await backend.sendEvent('checkout.session.completed', first);
    expect(await statusOf(artwork)).toBe('sold');
  });
});

describe('webhook security', () => {
  it('rejects missing and wrong signatures', async () => {
    const { artwork, buyer } = await listing();
    const session = backend.stripe.pay((await checkout(buyer, artwork)).id);
    expect((await backend.sendEvent('checkout.session.completed', session, { secret: 'whsec_wrong' })).status).toBe(400);
    const unsigned = await backend.handlers['stripe-webhook'](new Request('http://x/', { method: 'POST', body: '{}' }));
    expect(unsigned.status).toBe(400);
    expect(await statusOf(artwork)).toBe('pending');
  });

  it('accepts the separate secret of the connected-accounts endpoint', async () => {
    const seller = await db.createArtist({ payable: false });
    backend.env.STRIPE_CONNECT_WEBHOOK_SECRET = 'whsec_connect';
    const account = { id: seller.accountId, object: 'account', details_submitted: true, charges_enabled: true, payouts_enabled: true };
    expect((await backend.sendEvent('account.updated', account, { secret: 'whsec_connect' })).status).toBe(200);
    expect(await db.admin(`SELECT stripe_charges_enabled FROM artists WHERE id = $1`, [seller.artistId])).toEqual([
      { stripe_charges_enabled: true },
    ]);
  });
});

describe('Stripe Connect', () => {
  it('creates one account per artist and reports its status', async () => {
    const user = await db.createUser();
    expect((await backend.call('stripe-connect', user, {})).status).toBe(400);
    await db.as(user, `INSERT INTO artists (user_id, name, slug) VALUES ($1, 'n', $2)`, [user, user]);
    expect((await backend.call('stripe-connect-status', user, {})).body.connected).toBe(false);

    const before = backend.stripe.accounts.size;
    const results = await Promise.all([backend.call('stripe-connect', user, {}), backend.call('stripe-connect', user, {})]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(backend.stripe.accounts.size).toBe(before + 1);
    expect((await backend.call('stripe-connect-status', user, {})).body).toMatchObject({
      connected: true,
      onboarding_complete: false,
      onboarding_url: expect.stringContaining('connect.stripe.com'),
    });
  });
});

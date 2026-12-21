import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from './harness';

let db: TestDb;
beforeAll(async () => { db = await createTestDb(); });
afterAll(() => db.close());

const insertPurchase = `
  INSERT INTO purchases (artwork_id, buyer_id, seller_id, amount_cents, marketplace_fee_cents, artist_amount_cents, status, stripe_checkout_session_id)
  VALUES ($1, $2, $3, $4, 0, $4, $5, $6)`;

describe('purchases', () => {
  it('cannot be created by clients, even as pending', async () => {
    // A forged pending row carrying the session id of a cheap, real checkout
    // would be marked paid together with it.
    const { artistId } = await db.createArtist();
    const artwork = await db.createArtwork(artistId, 10_000);
    const buyer = await db.createUser();
    await expect(db.as(buyer, insertPurchase, [artwork, buyer, artistId, 1, 'pending', 'cs_mine'])).rejects.toThrow();
    await expect(db.as(buyer, insertPurchase, [artwork, buyer, artistId, 1, 'paid', null])).rejects.toThrow();
  });

  it('are visible to the buyer and the seller only', async () => {
    const seller = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    const buyer = await db.createUser();
    const stranger = await db.createUser();
    await db.admin(insertPurchase, [artwork, buyer, seller.artistId, 100, 'paid', null]);
    const query = `SELECT id FROM purchases WHERE artwork_id = '${artwork}'`;
    expect(await db.as(buyer, query)).toHaveLength(1);
    expect(await db.as(seller.userId, query)).toHaveLength(1);
    expect(await db.as(stranger, query)).toHaveLength(0);
    expect(await db.anon(query)).toHaveLength(0);
  });

  it('cannot be edited or deleted by the buyer', async () => {
    const seller = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    const buyer = await db.createUser();
    await db.admin(insertPurchase, [artwork, buyer, seller.artistId, 100, 'pending', null]);
    await db.as(buyer, `UPDATE purchases SET status = 'paid'`).catch(() => {});
    await db.as(buyer, `DELETE FROM purchases`).catch(() => {});
    expect(await db.admin(`SELECT status FROM purchases WHERE artwork_id = $1`, [artwork])).toEqual([{ status: 'pending' }]);
  });

  it('survive deletion of the buyer account and block deletion of the seller', async () => {
    const seller = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    const buyer = await db.createUser();
    await db.admin(insertPurchase, [artwork, buyer, seller.artistId, 100, 'paid', null]);
    await db.admin(`DELETE FROM auth.users WHERE id = $1`, [buyer]);
    await db.as(seller.userId, `DELETE FROM artists WHERE id = $1`, [seller.artistId]).catch(() => {});
    expect(await db.admin(`SELECT buyer_id FROM purchases WHERE artwork_id = $1`, [artwork])).toEqual([{ buyer_id: null }]);
  });
});

describe('artworks', () => {
  it('cannot be put back on sale by the artist once pending or sold', async () => {
    const seller = await db.createArtist();
    for (const status of ['pending', 'sold']) {
      const artwork = await db.createArtwork(seller.artistId, 100, status);
      await expect(db.as(seller.userId, `UPDATE artworks SET status = 'available' WHERE id = $1`, [artwork])).rejects.toThrow();
    }
  });

  it('can still be edited by their artist, but not by another artist', async () => {
    const seller = await db.createArtist();
    const other = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    const update = `UPDATE artworks SET title = 'New', price = 250 WHERE id = $1 RETURNING title`;
    expect(await db.as(seller.userId, update, [artwork])).toEqual([{ title: 'New' }]);
    expect(await db.as(other.userId, update, [artwork])).toEqual([]);
  });

  it('reject invalid prices', async () => {
    const seller = await db.createArtist();
    const insert = `INSERT INTO artworks (artist_id, title, slug, price, category, image_url) VALUES ($1, 't', $2, $3, 'Painting', 'https://x.co/i.jpg')`;
    for (const price of [-5, 0, 0.1, 1_000_000]) {
      await expect(db.as(seller.userId, insert, [seller.artistId, `bad${price}`, price])).rejects.toThrow();
    }
    await db.as(seller.userId, insert, [seller.artistId, `good-${seller.artistId}`, 0.5]);
  });

  it('can be archived and restored by the artist', async () => {
    const seller = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    for (const status of ['archived', 'available']) {
      await db.as(seller.userId, `UPDATE artworks SET status = $2 WHERE id = $1`, [artwork, status]);
      expect((await db.artwork(artwork)).status).toBe(status);
    }
  });
});

describe('artists', () => {
  it('do not expose Stripe account ids to other users', async () => {
    const seller = await db.createArtist();
    await expect(db.anon(`SELECT stripe_account_id FROM artists`)).rejects.toThrow();
    await expect(db.as(seller.userId, `SELECT * FROM artists`)).rejects.toThrow();
    expect(await db.anon(`SELECT id, name, slug, stripe_charges_enabled FROM artists WHERE id = $1`, [seller.artistId])).toHaveLength(1);
  });

  it('cannot set their own Stripe or featured columns', async () => {
    const seller = await db.createArtist({ payable: false });
    for (const change of [`stripe_account_id = 'acct_x'`, `stripe_charges_enabled = true`, `featured = true`]) {
      await expect(db.as(seller.userId, `UPDATE artists SET ${change} WHERE id = $1`, [seller.artistId])).rejects.toThrow();
    }
    const newcomer = await db.createUser();
    await expect(
      db.as(newcomer, `INSERT INTO artists (user_id, name, slug, stripe_charges_enabled) VALUES ($1, 'n', $2, true)`, [newcomer, newcomer]),
    ).rejects.toThrow();
  });

  it('can create and edit their own profile', async () => {
    const user = await db.createUser();
    await db.as(user, `INSERT INTO artists (user_id, name, slug) VALUES ($1, 'n', $2)`, [user, user]);
    expect(await db.as(user, `UPDATE artists SET bio = 'hi' WHERE user_id = $1 RETURNING bio`, [user])).toEqual([{ bio: 'hi' }]);
  });

  it('are limited to one profile per user', async () => {
    const { userId } = await db.createArtist();
    await expect(db.as(userId, `INSERT INTO artists (user_id, name, slug) VALUES ($1, 'n', $2)`, [userId, `second-${userId}`])).rejects.toThrow();
  });
});

describe('profiles', () => {
  it('do not let users set their own role', async () => {
    const user = await db.createUser();
    await expect(db.as(user, `UPDATE profiles SET role = 'admin' WHERE id = $1`, [user])).rejects.toThrow();
    await expect(db.as(user, `SELECT set_user_role($1, 'admin')`, [user])).rejects.toThrow();
    await db.admin(`DELETE FROM profiles WHERE id = $1`, [user]);
    await expect(db.as(user, `INSERT INTO profiles (id, role) VALUES ($1, 'admin')`, [user])).rejects.toThrow();
  });

  it('do not let users change someone else', async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    expect(await db.as(user, `UPDATE profiles SET display_name = 'x' WHERE id = $1 RETURNING id`, [other])).toEqual([]);
    await expect(db.as(user, `SELECT set_user_role($1, 'artist')`, [other])).rejects.toThrow();
  });
});

describe('legacy orders', () => {
  it('cannot be forged', async () => {
    const user = await db.createUser();
    await expect(db.as(user, `INSERT INTO orders (user_id, subtotal, total, status) VALUES ($1, 5, 5, 'paid')`, [user])).rejects.toThrow();
  });
});

describe('reviews', () => {
  it('require a paid purchase and cannot be moved to another artwork', async () => {
    const seller = await db.createArtist();
    const [bought, notBought] = [await db.createArtwork(seller.artistId), await db.createArtwork(seller.artistId)];
    const buyer = await db.createUser();
    await db.admin(insertPurchase, [bought, buyer, seller.artistId, 100, 'paid', null]);
    const insert = `INSERT INTO reviews (user_id, artwork_id, rating) VALUES ($1, $2, 5)`;
    await expect(db.as(buyer, insert, [buyer, notBought])).rejects.toThrow();
    await db.as(buyer, insert, [buyer, bought]);
    await expect(db.as(buyer, `UPDATE reviews SET artwork_id = $1 WHERE user_id = $2`, [notBought, buyer])).rejects.toThrow();
    expect(await db.as(buyer, `UPDATE reviews SET rating = 4, comment = 'ok' WHERE user_id = $1 RETURNING rating`, [buyer])).toEqual([{ rating: 4 }]);
  });
});

describe('private data', () => {
  it('keeps wishlists and webhook events private', async () => {
    const seller = await db.createArtist();
    const artwork = await db.createArtwork(seller.artistId);
    const [user, other] = [await db.createUser(), await db.createUser()];
    await db.as(user, `INSERT INTO wishlist (artwork_id) VALUES ($1)`, [artwork]);
    expect(await db.as(other, `SELECT * FROM wishlist`)).toEqual([]);
    await db.admin(`INSERT INTO stripe_webhook_events (stripe_event_id, event_type) VALUES ('evt_1', 'x')`);
    expect(await db.as(user, `SELECT * FROM stripe_webhook_events`).catch(() => [])).toEqual([]);
  });

  it('has RLS enabled on every table', async () => {
    expect(await db.admin(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity`)).toEqual([]);
  });

  it('only lets users upload into their own storage folder', async () => {
    const [user, other] = [await db.createUser(), await db.createUser()];
    const upload = `INSERT INTO storage.objects (bucket_id, name) VALUES ('artworks', $1)`;
    await db.as(user, upload, [`${user}/a.jpg`]);
    await expect(db.as(user, upload, [`${other}/a.jpg`])).rejects.toThrow();
    await expect(db.anon(upload, [`${user}/b.jpg`])).rejects.toThrow();
    expect(await db.as(other, `DELETE FROM storage.objects WHERE name = $1 RETURNING id`, [`${user}/a.jpg`])).toEqual([]);
  });
});

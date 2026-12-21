import type Stripe from "npm:stripe@^16";
import { type AuthedContext, UserError } from "./http.ts";

const MARKETPLACE_COMMISSION_PERCENT = 10;
// One metadata key per item; Stripe allows 50 keys.
const MAX_ITEMS = 40;
// Stripe's minimum is 30 minutes. The artwork is reserved for this long if the
// buyer walks away without cancelling.
const SESSION_MINUTES = 31;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Raised by the reserve_artworks() database function.
const RESERVE_ERRORS: Record<string, UserError> = {
  NOT_FOUND: new UserError(404, "One or more items could not be found."),
  MULTIPLE_ARTISTS: new UserError(400, "Items from different artists must be checked out separately."),
  UNAVAILABLE: new UserError(409, "One or more items are no longer available for purchase."),
  OWN_ARTWORK: new UserError(400, "You cannot purchase your own artwork."),
  ARTIST_NOT_READY: new UserError(400, "This artist has not set up payments yet. Please check back later."),
};

interface ReservedItem {
  purchase_id: string;
  artwork_id: string;
  title: string;
  image_url: string;
  amount_cents: number;
  fee_cents: number;
  artist_id: string;
  artist_name: string;
  stripe_account_id: string;
}

export function parseArtworkIds(value: unknown): string[] {
  const ids = Array.isArray(value) ? [...new Set(value)] : [];
  if (ids.length === 0) throw new UserError(400, "No items to check out.");
  if (ids.length > MAX_ITEMS) throw new UserError(400, `Please check out at most ${MAX_ITEMS} items at a time.`);
  if (!ids.every((id) => typeof id === "string" && UUID.test(id))) throw new UserError(400, "Invalid artwork ID.");
  return ids;
}

/** Ends the user's own unfinished checkouts for these artworks and frees the artworks. */
export async function cancelOwnCheckouts({ supabase, stripe, user }: AuthedContext, artworkIds: string[]) {
  const { data: sessionIds, error } = await supabase.rpc("open_checkout_sessions", {
    p_buyer: user.id,
    p_artwork_ids: artworkIds,
  });
  if (error) throw error;

  for (const sessionId of sessionIds as string[]) {
    try {
      await stripe.checkout.sessions.expire(sessionId);
    } catch (err) {
      // Expiring fails if the session already ended. Only an expired one is
      // safe to release: a completed one is a payment in progress.
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.status === "complete") {
        throw new UserError(409, "Your payment for this artwork is already being processed.");
      }
      if (session.status !== "expired") throw err;
    }
    const { error: releaseError } = await supabase.rpc("release_checkout", { p_session_id: sessionId });
    if (releaseError) throw releaseError;
  }
}

/**
 * Reserves the artworks and creates a Stripe Checkout Session for them.
 *
 * All artworks must belong to one artist, because a session can only transfer
 * funds to one Connect account. The client splits a mixed cart accordingly.
 */
export async function startCheckout(ctx: AuthedContext, artworkIds: string[]): Promise<{ url: string | null }> {
  const { supabase, stripe, user, origin } = ctx;

  // Lets a buyer who came back from Stripe without paying try again.
  await cancelOwnCheckouts(ctx, artworkIds);

  // Prices and fees come from the database, never from the client.
  const { data, error } = await supabase.rpc("reserve_artworks", {
    p_buyer: user.id,
    p_artwork_ids: artworkIds,
    p_fee_percent: MARKETPLACE_COMMISSION_PERCENT,
  });
  if (error) throw RESERVE_ERRORS[error.message] ?? error;

  const items = data as ReservedItem[];
  const purchaseIds = items.map((i) => i.purchase_id);
  const artist = items[0];
  let session: Stripe.Checkout.Session | undefined;

  try {
    const params: Stripe.Checkout.SessionCreateParams & { managed_payments: { enabled: boolean } } = {
      mode: "payment",
      // This platform account has Stripe's newer Managed Payments enabled
      // by default, which is incompatible with the classic Connect
      // destination-charge pattern (application_fee_amount + transfer_data)
      // used below — disable it for this request so Connect works.
      managed_payments: { enabled: false },
      expires_at: Math.floor(Date.now() / 1000) + SESSION_MINUTES * 60,
      payment_intent_data: {
        application_fee_amount: items.reduce((sum, i) => sum + i.fee_cents, 0),
        transfer_data: { destination: artist.stripe_account_id },
      },
      line_items: items.map((i) => ({
        price_data: {
          currency: "usd",
          product_data: {
            name: i.title,
            description: `Original artwork by ${artist.artist_name}`,
            images: /^https:\/\//.test(i.image_url) ? [i.image_url] : [],
          },
          unit_amount: i.amount_cents,
        },
        quantity: 1,
      })),
      shipping_address_collection: { allowed_countries: ["US", "CA", "GB", "AU", "DE", "FR", "IT", "ES", "NL", "IE", "NZ"] },
      success_url: `${origin}/#/payment-success?session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/#/payment-cancelled?artwork=${artworkIds[0]}`,
      // One id per key: a single metadata value is limited to 500 characters.
      metadata: {
        buyer_id: user.id,
        artist_id: artist.artist_id,
        ...Object.fromEntries(purchaseIds.map((id, i) => [`purchase_${i}`, id])),
      },
    };
    session = await stripe.checkout.sessions.create(params);

    const { data: saved, error: saveError } = await supabase
      .from("purchases")
      .update({ stripe_checkout_session_id: session.id })
      .in("id", purchaseIds)
      .select("id");
    if (saveError) throw saveError;
    if (saved.length !== purchaseIds.length) throw new Error("Checkout session was not saved on every purchase");
  } catch (err) {
    // The buyer never received a payment link, so undo the reservation.
    if (session) await stripe.checkout.sessions.expire(session.id).catch(() => {});
    await supabase.rpc("release_checkout", { p_purchase_ids: purchaseIds });
    throw err;
  }

  return { url: session.url };
}

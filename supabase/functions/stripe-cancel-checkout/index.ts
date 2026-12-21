import { cancelOwnCheckouts, parseArtworkIds } from "../_shared/checkout.ts";
import { serveAuthed } from "../_shared/http.ts";

// Called when a buyer returns from Stripe without paying, so the artwork goes
// back on sale right away instead of when the session expires.
serveAuthed("stripe-cancel-checkout", "We couldn't cancel this checkout. Please try again.", async (ctx) => {
  await cancelOwnCheckouts(ctx, parseArtworkIds([ctx.body.artworkId]));
  return { cancelled: true };
});

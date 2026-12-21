import { parseArtworkIds, startCheckout } from "../_shared/checkout.ts";
import { serveAuthed } from "../_shared/http.ts";

// "Buy Now" for a single artwork.
serveAuthed(
  "stripe-checkout",
  "We couldn't start checkout. Please try again.",
  (ctx) => startCheckout(ctx, parseArtworkIds([ctx.body.artworkId])),
);

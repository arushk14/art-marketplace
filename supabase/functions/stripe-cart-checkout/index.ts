import { parseArtworkIds, startCheckout } from "../_shared/checkout.ts";
import { serveAuthed } from "../_shared/http.ts";

// Checkout for several artworks by the same artist.
serveAuthed(
  "stripe-cart-checkout",
  "We couldn't start checkout. Please try again.",
  (ctx) => startCheckout(ctx, parseArtworkIds(ctx.body.artworkIds)),
);

/*
# Hide the price of artwork that was sold before prices became private

DATA CHANGE. Clears artworks.price on already sold pieces, but only where the
same amount is recorded on a paid purchase, so nothing is lost. To undo:

  UPDATE artworks w SET price = p.amount_cents / 100.0
  FROM purchases p WHERE p.artwork_id = w.id AND p.status = 'paid' AND w.price IS NULL;

To list sold pieces this leaves alone because no matching purchase exists:

  SELECT id, title, price FROM artworks WHERE status = 'sold' AND price IS NOT NULL;
*/

UPDATE artworks w SET price = NULL
WHERE w.status = 'sold'
  AND EXISTS (
    SELECT 1 FROM purchases p
    WHERE p.artwork_id = w.id AND p.status = 'paid' AND p.amount_cents = round(w.price * 100)
  );

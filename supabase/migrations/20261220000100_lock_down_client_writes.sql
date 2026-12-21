/*
# Lock down what signed-in users can write (and read) directly

RLS decides which rows a user can touch, but not which columns or values.
Several tables relied on RLS alone, so a user calling the REST API directly could:

- insert a "pending" purchase for an expensive artwork carrying the Stripe
  session id of their own cheap checkout, and have both marked as paid
- put their own sold or reserved artwork back on sale, selling it twice
- set their own stripe_account_id / stripe_charges_enabled / featured
- insert fabricated "paid" legacy orders
- move a verified review onto an artwork they never bought
- read every artist's Stripe account id

It also stops account deletion from erasing purchase records.

No existing rows are modified.

NOTE: `select=*` on `artists` stops working for the public API. The frontend
that ships with this migration lists its columns explicitly.
*/

-- Purchases and legacy orders: written by Edge Functions (service role) only.
DROP POLICY IF EXISTS "purchase_insert_own" ON purchases;
DROP POLICY IF EXISTS "order_insert_own" ON orders;
DROP POLICY IF EXISTS "order_items_insert_own" ON order_items;
REVOKE INSERT, UPDATE, DELETE ON purchases, orders, order_items FROM anon, authenticated;
REVOKE ALL ON stripe_webhook_events FROM anon, authenticated;

-- Artists: Stripe and `featured` columns are managed server-side.
REVOKE SELECT, INSERT, UPDATE ON artists FROM anon, authenticated;
GRANT SELECT (
  id, user_id, name, slug, tagline, bio, portrait_url, location, specialties,
  featured, website, instagram, twitter, stripe_charges_enabled, created_at
) ON artists TO anon, authenticated;
GRANT INSERT (
  user_id, name, slug, tagline, bio, portrait_url, location, specialties,
  website, instagram, twitter
) ON artists TO authenticated;
GRANT UPDATE (
  name, tagline, bio, portrait_url, location, specialties, website, instagram, twitter
) ON artists TO authenticated;

-- Profiles: `role` could still be chosen on INSERT if the row was missing.
REVOKE INSERT ON profiles FROM anon, authenticated;
GRANT INSERT (id, display_name, avatar_url) ON profiles TO authenticated;

-- Reviews: only the content is editable, not which artwork it belongs to.
REVOKE UPDATE ON reviews FROM anon, authenticated;
GRANT UPDATE (rating, comment) ON reviews TO authenticated;

-- Financial records outlive the accounts involved. Deleting a buyer keeps the
-- purchase without the link; deleting an artist who has sales is refused.
ALTER TABLE purchases ALTER COLUMN buyer_id DROP DEFAULT;
ALTER TABLE purchases ALTER COLUMN buyer_id DROP NOT NULL;
ALTER TABLE purchases DROP CONSTRAINT IF EXISTS purchases_buyer_id_fkey;
ALTER TABLE purchases ADD CONSTRAINT purchases_buyer_id_fkey
  FOREIGN KEY (buyer_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE purchases DROP CONSTRAINT IF EXISTS purchases_seller_id_fkey;
ALTER TABLE purchases ADD CONSTRAINT purchases_seller_id_fkey
  FOREIGN KEY (seller_id) REFERENCES artists(id) ON DELETE RESTRICT;
ALTER TABLE orders ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_user_id_fkey;
ALTER TABLE orders ADD CONSTRAINT orders_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;

-- Artworks: 'archived' lets an artist retire a listing that can no longer be
-- deleted because a past checkout refers to it.
ALTER TABLE artworks DROP CONSTRAINT IF EXISTS artworks_status_check;
ALTER TABLE artworks ADD CONSTRAINT artworks_status_check
  CHECK (status IN ('available', 'pending', 'sold', 'archived'));

-- Stripe's limits for a USD charge. NOT VALID: enforced from now on without
-- rejecting the migration over an old row.
ALTER TABLE artworks DROP CONSTRAINT IF EXISTS artworks_price_check;
ALTER TABLE artworks ADD CONSTRAINT artworks_price_check
  CHECK (price BETWEEN 0.50 AND 999999.99) NOT VALID;

CREATE OR REPLACE FUNCTION public.guard_artwork_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Edge Functions (service_role) run the sale lifecycle and are not limited here.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'available' OR NEW.sold_at IS NOT NULL THEN
      RAISE EXCEPTION 'New artwork must be available';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.sold_at IS DISTINCT FROM OLD.sold_at THEN
    RAISE EXCEPTION 'The sale date cannot be changed';
  END IF;
  IF NEW.status <> OLD.status
     AND NOT (OLD.status IN ('available', 'archived') AND NEW.status IN ('available', 'archived')) THEN
    RAISE EXCEPTION 'This artwork is reserved or sold, so its status cannot be changed';
  END IF;
  IF NEW.price IS DISTINCT FROM OLD.price AND OLD.status IN ('pending', 'sold') THEN
    RAISE EXCEPTION 'This artwork is reserved or sold, so its price cannot be changed';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.guard_artwork_write() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS guard_artwork_write ON artworks;
CREATE TRIGGER guard_artwork_write
  BEFORE INSERT OR UPDATE ON artworks
  FOR EACH ROW EXECUTE FUNCTION public.guard_artwork_write();

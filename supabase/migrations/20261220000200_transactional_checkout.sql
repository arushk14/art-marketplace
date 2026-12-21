/*
# Move the sale lifecycle into transactions

Edge Functions previously made several separate writes per step (lock artwork,
insert purchase, mark paid, mark sold). A crash or a dropped request between two
of them left artwork stuck or a payment half recorded. Each step is now a single
function call that fully happens or doesn't, and is safe to repeat.

Life of a purchase:   pending -> paid -> refunded
                      pending -> cancelled | failed
Life of an artwork:   available -> pending -> sold (-> available on refund)

Sale prices are private once an artwork is sold: `artworks` is publicly readable,
so its price is cleared on sale. The amount stays on the purchase, which only the
buyer and seller can read, and is restored if the sale is refunded.

Also stores the shipping address collected by Stripe, which was being discarded,
so the artist had no way to know where to send the piece.

No existing rows are modified. All functions are callable by the service role only.
*/

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS shipping_name text;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS shipping_address jsonb;
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS buyer_email text;
CREATE INDEX IF NOT EXISTS idx_purchases_payment_intent ON purchases(stripe_payment_intent_id);

ALTER TABLE artworks ALTER COLUMN price DROP NOT NULL;
ALTER TABLE artworks DROP CONSTRAINT IF EXISTS artworks_price_required;
ALTER TABLE artworks ADD CONSTRAINT artworks_price_required
  CHECK (price IS NOT NULL OR status = 'sold');

-- Ends pending purchases and puts their artwork back on sale.
CREATE OR REPLACE FUNCTION public.release_checkout(
  p_session_id text DEFAULT NULL,
  p_purchase_ids uuid[] DEFAULT '{}',
  p_status text DEFAULT 'cancelled'
) RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  WITH released AS (
    UPDATE purchases SET status = p_status
    WHERE (stripe_checkout_session_id = p_session_id OR id = ANY (p_purchase_ids))
      AND status = 'pending'
    RETURNING artwork_id
  )
  UPDATE artworks SET status = 'available'
  WHERE id IN (SELECT artwork_id FROM released) AND status = 'pending';
$$;

-- Reserves artworks for one buyer: all of them, or none.
CREATE OR REPLACE FUNCTION public.reserve_artworks(
  p_buyer uuid,
  p_artwork_ids uuid[],
  p_fee_percent int
) RETURNS TABLE (
  purchase_id uuid, artwork_id uuid, title text, image_url text, amount_cents int,
  fee_cents int, artist_id uuid, artist_name text, stripe_account_id text
)
LANGUAGE plpgsql
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_artist artists%ROWTYPE;
BEGIN
  -- A checkout that crashed before reaching Stripe has no session, so no
  -- webhook will ever resolve it.
  PERFORM release_checkout(p_purchase_ids => ARRAY(
    SELECT id FROM purchases
    WHERE status = 'pending' AND stripe_checkout_session_id IS NULL
      AND created_at < now() - interval '10 minutes'
  ));

  PERFORM 1 FROM artworks WHERE id = ANY (p_artwork_ids) ORDER BY id FOR UPDATE;

  IF (SELECT count(*) FROM artworks WHERE id = ANY (p_artwork_ids)) <> cardinality(p_artwork_ids) THEN
    RAISE EXCEPTION 'NOT_FOUND';
  END IF;
  IF (SELECT count(DISTINCT artist_id) FROM artworks WHERE id = ANY (p_artwork_ids)) <> 1 THEN
    RAISE EXCEPTION 'MULTIPLE_ARTISTS';
  END IF;
  IF EXISTS (SELECT 1 FROM artworks WHERE id = ANY (p_artwork_ids) AND status <> 'available') THEN
    RAISE EXCEPTION 'UNAVAILABLE';
  END IF;

  SELECT a.* INTO v_artist FROM artists a
  WHERE a.id = (SELECT w.artist_id FROM artworks w WHERE w.id = p_artwork_ids[1]);
  IF v_artist.user_id = p_buyer THEN
    RAISE EXCEPTION 'OWN_ARTWORK';
  END IF;
  IF v_artist.stripe_account_id IS NULL OR NOT v_artist.stripe_charges_enabled THEN
    RAISE EXCEPTION 'ARTIST_NOT_READY';
  END IF;

  UPDATE artworks SET status = 'pending' WHERE id = ANY (p_artwork_ids);

  RETURN QUERY
  WITH priced AS (
    SELECT w.id, w.title, w.image_url, round(w.price * 100)::int AS cents,
           round(w.price * p_fee_percent)::int AS fee
    FROM artworks w WHERE w.id = ANY (p_artwork_ids)
  ), created AS (
    INSERT INTO purchases (artwork_id, buyer_id, seller_id, amount_cents, marketplace_fee_cents, artist_amount_cents)
    SELECT p.id, p_buyer, v_artist.id, p.cents, p.fee, p.cents - p.fee FROM priced p
    RETURNING purchases.id, purchases.artwork_id
  )
  SELECT c.id, p.id, p.title, p.image_url, p.cents, p.fee,
         v_artist.id, v_artist.name, v_artist.stripe_account_id
  FROM created c JOIN priced p ON p.id = c.artwork_id;
END;
$$;

-- Records a completed payment. Returns any purchases that can no longer be
-- honoured because the artwork went to someone else; the caller refunds those.
CREATE OR REPLACE FUNCTION public.fulfill_checkout(
  p_session_id text,
  p_payment_intent_id text,
  p_purchase_ids uuid[] DEFAULT '{}',
  p_shipping_name text DEFAULT NULL,
  p_shipping_address jsonb DEFAULT NULL,
  p_buyer_email text DEFAULT NULL
) RETURNS TABLE (purchase_id uuid, amount_cents int)
LANGUAGE plpgsql
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_purchase purchases%ROWTYPE;
  v_artwork_status text;
BEGIN
  FOR v_purchase IN
    SELECT * FROM purchases
    WHERE (stripe_checkout_session_id = p_session_id OR id = ANY (p_purchase_ids))
      AND status IN ('pending', 'cancelled', 'failed')
    ORDER BY id FOR UPDATE
  LOOP
    SELECT status INTO v_artwork_status FROM artworks WHERE id = v_purchase.artwork_id FOR UPDATE;

    -- 'pending' only counts as ours while our own purchase is still pending.
    IF v_artwork_status = 'available' OR (v_artwork_status = 'pending' AND v_purchase.status = 'pending') THEN
      UPDATE purchases SET
        status = 'paid',
        paid_at = now(),
        stripe_checkout_session_id = p_session_id,
        stripe_payment_intent_id = p_payment_intent_id,
        shipping_name = p_shipping_name,
        shipping_address = p_shipping_address,
        buyer_email = p_buyer_email
      WHERE id = v_purchase.id;
      UPDATE artworks SET status = 'sold', sold_at = now(), price = NULL WHERE id = v_purchase.artwork_id;
    ELSE
      purchase_id := v_purchase.id;
      amount_cents := v_purchase.amount_cents;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

-- Records a full refund and puts the artwork back on sale at the price it sold for.
CREATE OR REPLACE FUNCTION public.refund_checkout(
  p_payment_intent_id text DEFAULT NULL,
  p_session_id text DEFAULT NULL,
  p_purchase_ids uuid[] DEFAULT '{}'
) RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_purchase purchases%ROWTYPE;
BEGIN
  FOR v_purchase IN
    SELECT * FROM purchases
    WHERE (stripe_payment_intent_id = p_payment_intent_id
        OR stripe_checkout_session_id = p_session_id
        OR id = ANY (p_purchase_ids))
      AND status <> 'refunded'
    ORDER BY id FOR UPDATE
  LOOP
    UPDATE purchases SET status = 'refunded' WHERE id = v_purchase.id;
    -- Only a purchase that held the artwork may release it.
    IF v_purchase.status = 'paid' THEN
      UPDATE artworks SET status = 'available', sold_at = NULL, price = v_purchase.amount_cents / 100.0
      WHERE id = v_purchase.artwork_id AND status = 'sold';
    ELSIF v_purchase.status = 'pending' THEN
      UPDATE artworks SET status = 'available' WHERE id = v_purchase.artwork_id AND status = 'pending';
    END IF;
  END LOOP;
END;
$$;

-- The buyer's own unfinished Stripe sessions that hold any of these artworks.
CREATE OR REPLACE FUNCTION public.open_checkout_sessions(p_buyer uuid, p_artwork_ids uuid[])
RETURNS SETOF text
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT DISTINCT stripe_checkout_session_id FROM purchases
  WHERE buyer_id = p_buyer AND artwork_id = ANY (p_artwork_ids)
    AND status = 'pending' AND stripe_checkout_session_id IS NOT NULL;
$$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'release_checkout(text, uuid[], text)',
    'reserve_artworks(uuid, uuid[], int)',
    'fulfill_checkout(text, text, uuid[], text, jsonb, text)',
    'refund_checkout(text, text, uuid[])',
    'open_checkout_sessions(uuid, uuid[])'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

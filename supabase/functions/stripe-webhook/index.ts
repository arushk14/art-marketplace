import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import Stripe from "npm:stripe@^16";
import { createClients, json } from "../_shared/http.ts";

// Every handler below is safe to run more than once for the same event. An
// event is only recorded as processed after it succeeded; on any failure we
// answer 500 and Stripe delivers it again.

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "Method not allowed" });

  const signature = req.headers.get("stripe-signature");
  if (!signature) return json(400, { error: "Missing stripe-signature header" });

  try {
    const { supabase, stripe } = createClients();
    const event = await verifyEvent(stripe, await req.text(), signature);
    if (!event) return json(400, { error: "Invalid signature" });

    const { data: processed, error: lookupError } = await supabase
      .from("stripe_webhook_events")
      .select("stripe_event_id")
      .eq("stripe_event_id", event.id)
      .maybeSingle();
    if (lookupError) throw lookupError;
    if (processed) return json(200, { received: true, duplicate: true });

    await handleEvent(event, supabase, stripe);

    const { error: recordError } = await supabase
      .from("stripe_webhook_events")
      .upsert({ stripe_event_id: event.id, event_type: event.type }, { onConflict: "stripe_event_id", ignoreDuplicates: true });
    if (recordError) throw recordError;

    return json(200, { received: true });
  } catch (err) {
    console.error("stripe-webhook failed:", err instanceof Error ? err.message : err);
    return json(500, { error: "Webhook processing failed" });
  }
});

/**
 * Events about connected accounts (account.updated) arrive through a separate
 * Stripe endpoint with its own signing secret, hence the optional second one.
 */
async function verifyEvent(stripe: Stripe, body: string, signature: string): Promise<Stripe.Event | null> {
  const secrets = [Deno.env.get("STRIPE_WEBHOOK_SECRET"), Deno.env.get("STRIPE_CONNECT_WEBHOOK_SECRET")].filter((s) => !!s);
  if (secrets.length === 0) throw new Error("Missing environment variable: STRIPE_WEBHOOK_SECRET");

  const cryptoProvider = Stripe.createSubtleCryptoProvider();
  for (const secret of secrets) {
    try {
      return await stripe.webhooks.constructEventAsync(body, signature, secret!, undefined, cryptoProvider);
    } catch {
      // Try the next secret.
    }
  }
  return null;
}

async function handleEvent(event: Stripe.Event, supabase: SupabaseClient, stripe: Stripe): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      // Bank debits and similar complete the session first and pay later.
      if (event.data.object.payment_status !== "unpaid") await fulfill(event.data.object, supabase, stripe);
      break;

    case "checkout.session.expired":
      await release(event.data.object, "cancelled", supabase);
      break;

    // payment_intent.payment_failed is deliberately not handled: after a
    // declined card the session stays open and the buyer can try another one.
    case "checkout.session.async_payment_failed":
      await release(event.data.object, "failed", supabase);
      break;

    case "charge.refunded":
      await refund(event.data.object, supabase, stripe);
      break;

    case "account.updated": {
      const account = event.data.object;
      const { error } = await supabase
        .from("artists")
        .update({
          stripe_onboarding_complete: account.details_submitted,
          stripe_charges_enabled: account.charges_enabled,
          stripe_payouts_enabled: account.payouts_enabled,
        })
        .eq("stripe_account_id", account.id);
      if (error) throw error;
      break;
    }
  }
}

/**
 * Purchases are normally found by session id. The ids in the metadata cover a
 * checkout that crashed between creating the session and saving its id.
 */
function purchaseIds(session: Stripe.Checkout.Session): string[] {
  const metadata = session.metadata ?? {};
  return Object.keys(metadata).filter((key) => /^purchase_\d+$/.test(key)).map((key) => metadata[key]);
}

async function release(session: Stripe.Checkout.Session, status: "cancelled" | "failed", supabase: SupabaseClient) {
  const { error } = await supabase.rpc("release_checkout", {
    p_session_id: session.id,
    p_purchase_ids: purchaseIds(session),
    p_status: status,
  });
  if (error) throw error;
}

async function fulfill(session: Stripe.Checkout.Session, supabase: SupabaseClient, stripe: Stripe) {
  const paymentIntentId = idOf(session.payment_intent);
  // Newer Stripe API versions moved the shipping details.
  const { collected_information: collected } = session as { collected_information?: { shipping_details?: Stripe.Checkout.Session.ShippingDetails | null } | null };
  const shipping = session.shipping_details ?? collected?.shipping_details;

  const { data, error } = await supabase.rpc("fulfill_checkout", {
    p_session_id: session.id,
    p_payment_intent_id: paymentIntentId,
    p_purchase_ids: purchaseIds(session),
    p_shipping_name: shipping?.name ?? null,
    p_shipping_address: shipping?.address ?? null,
    p_buyer_email: session.customer_details?.email ?? null,
  });
  if (error) throw error;

  // Reservations make this practically impossible, but if a paid artwork did go
  // to someone else, the buyer gets their money back.
  const conflicts = data as { purchase_id: string; amount_cents: number }[];
  if (conflicts.length === 0) return;
  if (!paymentIntentId) throw new Error(`Session ${session.id} has unfulfillable purchases but no payment to refund`);

  console.error(`Refunding ${conflicts.length} unfulfillable purchase(s) from session ${session.id}`);
  await stripe.refunds.create(
    {
      payment_intent: paymentIntentId,
      amount: conflicts.reduce((sum, c) => sum + c.amount_cents, 0),
      reverse_transfer: true,
      refund_application_fee: true,
    },
    { idempotencyKey: `unfulfillable-${session.id}` },
  );
  const { error: refundError } = await supabase.rpc("refund_checkout", {
    p_purchase_ids: conflicts.map((c) => c.purchase_id),
  });
  if (refundError) throw refundError;
}

async function refund(charge: Stripe.Charge, supabase: SupabaseClient, stripe: Stripe) {
  // `refunded` is only true once the full amount is back with the buyer. After
  // a partial refund the sale still stands.
  const paymentIntentId = idOf(charge.payment_intent);
  if (!charge.refunded || !paymentIntentId) return;

  // Look the session up too, in case the refund arrives before the event that
  // stores the payment intent on the purchase.
  const sessions = await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 });
  const { error } = await supabase.rpc("refund_checkout", {
    p_payment_intent_id: paymentIntentId,
    p_session_id: sessions.data[0]?.id ?? null,
  });
  if (error) throw error;
}

function idOf(value: string | { id: string } | null): string | null {
  return typeof value === "string" ? value : value?.id ?? null;
}

import { serveAuthed, UserError } from "../_shared/http.ts";

// Starts (or resumes) Stripe onboarding for the signed-in artist.
serveAuthed("stripe-connect", "We couldn't start Stripe onboarding. Please try again.", async ({ supabase, stripe, user, origin }) => {
  const { data: artist, error } = await supabase
    .from("artists")
    .select("id, stripe_account_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (!artist) throw new UserError(400, "Artist profile not found. Please create your artist profile first.");

  let accountId = artist.stripe_account_id;
  if (!accountId) {
    const account = await stripe.accounts.create(
      { type: "express", metadata: { artist_id: artist.id, user_id: user.id } },
      // A double click must not create two accounts.
      { idempotencyKey: `connect-account-${artist.id}` },
    );
    accountId = account.id;

    const { error: saveError } = await supabase
      .from("artists")
      .update({ stripe_account_id: accountId })
      .eq("id", artist.id);
    if (saveError) throw saveError;
  }

  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: `${origin}/#/artist-dashboard`,
    return_url: `${origin}/#/artist-dashboard`,
    type: "account_onboarding",
  });
  return { url: link.url };
});

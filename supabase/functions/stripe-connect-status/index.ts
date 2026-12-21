import { serveAuthed, UserError } from "../_shared/http.ts";

// Reads the artist's live Stripe status and saves it.
serveAuthed("stripe-connect-status", "We couldn't check your Stripe status. Please try again.", async ({ supabase, stripe, user, origin }) => {
  const { data: artist, error } = await supabase
    .from("artists")
    .select("id, stripe_account_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throw error;
  if (!artist) throw new UserError(400, "Artist profile not found.");

  if (!artist.stripe_account_id) {
    return {
      connected: false,
      onboarding_complete: false,
      charges_enabled: false,
      payouts_enabled: false,
      onboarding_url: null,
      dashboard_url: null,
    };
  }

  const account = await stripe.accounts.retrieve(artist.stripe_account_id);
  const { error: saveError } = await supabase
    .from("artists")
    .update({
      stripe_onboarding_complete: account.details_submitted,
      stripe_charges_enabled: account.charges_enabled,
      stripe_payouts_enabled: account.payouts_enabled,
    })
    .eq("id", artist.id);
  if (saveError) throw saveError;

  let onboardingUrl: string | null = null;
  let dashboardUrl: string | null = null;
  if (!account.details_submitted) {
    const link = await stripe.accountLinks.create({
      account: account.id,
      refresh_url: `${origin}/#/artist-dashboard`,
      return_url: `${origin}/#/artist-dashboard`,
      type: "account_onboarding",
    });
    onboardingUrl = link.url;
  } else {
    // Not every account can log in to an Express dashboard; it's only a shortcut.
    dashboardUrl = await stripe.accounts.createLoginLink(account.id).then((link) => link.url, () => null);
  }

  return {
    connected: true,
    onboarding_complete: account.details_submitted,
    charges_enabled: account.charges_enabled,
    payouts_enabled: account.payouts_enabled,
    onboarding_url: onboardingUrl,
    dashboard_url: dashboardUrl,
  };
});

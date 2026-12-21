import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";
import Stripe from "npm:stripe@^16";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing environment variable: ${name}`);
  return value;
}

export function createClients(): { supabase: SupabaseClient; stripe: Stripe } {
  return {
    supabase: createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
    stripe: new Stripe(requireEnv("STRIPE_SECRET_KEY"), { httpClient: Stripe.createFetchHttpClient() }),
  };
}

export interface AuthedContext {
  supabase: SupabaseClient;
  stripe: Stripe;
  user: User;
  body: Record<string, unknown>;
  /** The site the request came from, for building redirect URLs. */
  origin: string;
}

/**
 * Serves a POST endpoint for signed-in users. Handles CORS, authentication and
 * errors: UserError messages reach the client, anything else is only logged.
 */
export function serveAuthed(name: string, failureMessage: string, handle: (ctx: AuthedContext) => Promise<unknown>) {
  Deno.serve(async (req: Request) => {
    if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
    if (req.method !== "POST") return json(405, { error: "Method not allowed" });

    try {
      const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
      if (!token) throw new UserError(401, "Please sign in to continue.");

      const { supabase, stripe } = createClients();
      const { data: { user }, error } = await supabase.auth.getUser(token);
      if (error || !user) throw new UserError(401, "Please sign in to continue.");

      const origin = req.headers.get("Origin") ?? Deno.env.get("SITE_URL");
      if (!origin) throw new UserError(400, "Missing Origin header.");

      const body = await req.json().catch(() => null);
      return json(200, await handle({ supabase, stripe, user, body: body ?? {}, origin: new URL(origin).origin }));
    } catch (err) {
      if (err instanceof UserError) return json(err.status, { error: err.message });
      console.error(`${name} failed:`, err instanceof Error ? err.message : err);
      return json(500, { error: failureMessage });
    }
  });
}

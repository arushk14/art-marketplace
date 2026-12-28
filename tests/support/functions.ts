import Stripe from 'stripe';
import { vi } from 'vitest';
import type { TestDb } from '../db/harness';
import { FakeStripe } from './fakeStripe';
import { createToken, handleRest, readToken } from './supabaseApi';

const FUNCTION_NAMES = [
  'stripe-checkout',
  'stripe-cart-checkout',
  'stripe-cancel-checkout',
  'stripe-webhook',
  'stripe-connect',
  'stripe-connect-status',
] as const;
type FunctionName = (typeof FUNCTION_NAMES)[number];
type Handler = (request: Request) => Promise<Response>;

const SUPABASE_URL = 'http://supabase.test';
const WEBHOOK_SECRET = 'whsec_test';

/** Loads the real Edge Functions, wired to the test database and a fake Stripe. */
export async function createBackend(db: TestDb) {
  const stripe = new FakeStripe();
  const handlers = {} as Record<FunctionName, Handler>;
  const env: Record<string, string | undefined> = {
    SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: createToken('service_role'),
    STRIPE_SECRET_KEY: 'sk_test_fake',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  };
  /** Makes the next matching Supabase request fail, e.g. 'PATCH /rest/v1/purchases'. */
  const faults = { supabase: null as string | null };

  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === 'api.stripe.com') return stripe.handle(request);
    if (faults.supabase === `${request.method} ${url.pathname}`) {
      faults.supabase = null;
      return Response.json({ code: 'XX000', message: 'database unavailable' }, { status: 500 });
    }
    if (url.pathname === '/auth/v1/user') {
      const { sub } = readToken(request);
      return sub ? Response.json({ id: sub, aud: 'authenticated' }) : Response.json({ message: 'invalid JWT' }, { status: 401 });
    }
    return handleRest(db, request);
  });

  for (const name of FUNCTION_NAMES) {
    vi.stubGlobal('Deno', {
      env: { get: (key: string) => env[key] },
      serve: (handler: Handler) => {
        handlers[name] = handler;
      },
    });
    await import(`../../supabase/functions/${name}/index.ts`);
  }

  const post = async (name: FunctionName, headers: Record<string, string>, body: string) => {
    const request = new Request(`${SUPABASE_URL}/functions/v1/${name}`, { method: 'POST', headers, body });
    const response = await handlers[name](request);
    return { status: response.status, body: await response.json() };
  };

  /** Calls a function from the website, signed in as the given user. */
  const call = (name: FunctionName, userId: string | null, body: unknown) => {
    const headers: Record<string, string> = { Origin: 'https://www.artisanvaults.com' };
    if (userId) headers.Authorization = `Bearer ${createToken('authenticated', userId)}`;
    return post(name, headers, JSON.stringify(body));
  };

  /** Delivers a signed webhook event. */
  const signer = new Stripe('sk_test_fake');
  const sendEvent = (type: string, object: unknown, options: { id?: string; secret?: string } = {}) => {
    const payload = JSON.stringify({ id: options.id ?? `evt_${crypto.randomUUID()}`, object: 'event', type, data: { object } });
    const signature = signer.webhooks.generateTestHeaderString({ payload, secret: options.secret ?? WEBHOOK_SECRET });
    return post('stripe-webhook', { 'stripe-signature': signature }, payload);
  };

  return { stripe, handlers, env, faults, call, sendEvent };
}

import { randomUUID } from 'node:crypto';

export interface FakeSession {
  id: string;
  object: 'checkout.session';
  status: 'open' | 'complete' | 'expired';
  payment_status: 'paid' | 'unpaid';
  payment_intent: string | null;
  url: string;
  metadata: Record<string, string>;
  /** The form fields the session was created with. */
  request: Record<string, string>;
}

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function invalid(message: string): Response {
  return reply(400, { error: { type: 'invalid_request_error', message } });
}

/** The parts of the Stripe API the Edge Functions call, including its rules about session states. */
export class FakeStripe {
  sessions = new Map<string, FakeSession>();
  refunds: Record<string, string>[] = [];
  accounts = new Map<string, Record<string, unknown>>();
  /** Makes the next matching request fail, e.g. 'POST /v1/refunds'. */
  failNext: string | null = null;
  private idempotent = new Map<string, unknown>();

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    const form = Object.fromEntries(new URLSearchParams(await request.text()));

    if (this.failNext === route) {
      this.failNext = null;
      return invalid('secret internal detail');
    }

    const key = request.headers.get('Idempotency-Key');
    if (key && this.idempotent.has(key)) return reply(200, this.idempotent.get(key));
    const result = this.route(route, url, form);
    if (typeof result === 'string') return invalid(result);
    if (key) this.idempotent.set(key, result);
    return reply(200, result);
  }

  /** Returns the response body, or an error message. */
  private route(route: string, url: URL, form: Record<string, string>): object | string {
    if (route === 'POST /v1/checkout/sessions') return this.createSession(form);
    if (route === 'GET /v1/checkout/sessions') {
      const intent = url.searchParams.get('payment_intent');
      const data = [...this.sessions.values()].filter((s) => s.payment_intent === intent);
      return { object: 'list', has_more: false, data };
    }
    if (route === 'POST /v1/refunds') {
      this.refunds.push(form);
      return { id: `re_${randomUUID()}`, object: 'refund' };
    }
    if (route === 'POST /v1/accounts') {
      const id = `acct_${randomUUID().slice(0, 8)}`;
      const account = { id, object: 'account', details_submitted: false, charges_enabled: false, payouts_enabled: false };
      this.accounts.set(id, account);
      return account;
    }
    if (route === 'POST /v1/account_links') {
      return { object: 'account_link', url: `https://connect.stripe.com/setup/${form.account}` };
    }

    const [, , resource, id, ...rest] = url.pathname.split('/');
    if (resource === 'accounts' && this.accounts.has(id)) {
      if (rest[0] === 'login_links') return { object: 'login_link', url: 'https://connect.stripe.com/express' };
      return this.accounts.get(id)!;
    }
    const session = resource === 'checkout' ? this.sessions.get(rest[0]) : undefined;
    if (session) {
      if (rest[1] === 'expire') {
        if (session.status !== 'open') return `Only open sessions can be expired; this one is ${session.status}`;
        session.status = 'expired';
      }
      return session;
    }
    return `Unhandled route: ${route}`;
  }

  private createSession(form: Record<string, string>): FakeSession {
    const id = `cs_test_${randomUUID()}`;
    const metadata: Record<string, string> = {};
    for (const [name, value] of Object.entries(form)) {
      const match = name.match(/^metadata\[(.+)\]$/);
      if (match) metadata[match[1]] = value;
    }
    const session: FakeSession = {
      id,
      object: 'checkout.session',
      status: 'open',
      payment_status: 'unpaid',
      payment_intent: null,
      url: `https://checkout.stripe.com/c/${id}`,
      metadata,
      request: form,
    };
    this.sessions.set(id, session);
    return session;
  }

  /** The buyer pays on Stripe's page. */
  pay(sessionId: string, extra: Record<string, unknown> = {}): FakeSession {
    const session = this.sessions.get(sessionId)!;
    if (session.status !== 'open') throw new Error(`Cannot pay a session that is ${session.status}`);
    return Object.assign(session, {
      status: 'complete',
      payment_status: 'paid',
      payment_intent: `pi_${randomUUID()}`,
      ...extra,
    });
  }
}

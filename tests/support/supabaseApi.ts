import type { Row, TestDb } from '../db/harness';

// A small stand-in for Supabase's REST API covering the query features this app
// uses. Statements run in Postgres under the caller's role, so grants, RLS,
// triggers and constraints are the real ones.

const RELATIONS: Record<string, { table: string; on: string; many?: boolean }> = {
  'artworks.artist': { table: 'artists', on: 'r.id = t.artist_id' },
  'purchases.artwork': { table: 'artworks', on: 'r.id = t.artwork_id' },
  'purchases.artist': { table: 'artists', on: 'r.id = t.seller_id' },
  'wishlist.artwork': { table: 'artworks', on: 'r.id = t.artwork_id' },
  'follows.artist': { table: 'artists', on: 'r.id = t.artist_id' },
  'reviews.reviewer': { table: 'profiles', on: 'r.id = t.user_id' },
  'orders.items': { table: 'order_items', on: 'r.order_id = t.id', many: true },
};

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  return [...parts, current].map((p) => p.trim()).filter(Boolean);
}

function ident(name: string): string {
  if (!/^[a-z_0-9]+$/.test(name)) throw new Error(`Unsupported identifier: ${name}`);
  return `"${name}"`;
}

function selectList(table: string, select: string, alias: string): string {
  return splitTopLevel(select)
    .map((column) => {
      const embed = column.match(/^(\w+):[\w!]+\((.*)\)$/s);
      if (!embed) return column === '*' ? `${alias}.*` : `${alias}.${ident(column)}`;
      const relation = RELATIONS[`${table}.${embed[1]}`];
      if (!relation) throw new Error(`Unknown relation: ${table}.${embed[1]}`);
      const next = `${alias}r`;
      const on = relation.on.replace(/\b([rt])\./g, (_, side) => `${side === 'r' ? next : alias}.`);
      const inner = `SELECT ${selectList(relation.table, embed[2], next)} FROM ${ident(relation.table)} ${next} WHERE ${on}`;
      const value = relation.many ? `coalesce(json_agg(e), '[]')` : 'row_to_json(e)';
      return `(SELECT ${value} FROM (${inner}) e) AS ${ident(embed[1])}`;
    })
    .join(', ');
}

const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'columns', 'on_conflict']);
const OPERATORS: Record<string, string> = { eq: '=', neq: '<>', ilike: 'ILIKE' };

function filters(params: URLSearchParams, values: unknown[]): string {
  const conditions = [...params]
    .filter(([key]) => !RESERVED.has(key))
    .map(([key, raw]) => {
      const [, operator, value] = raw.match(/^(\w+)\.(.*)$/s)!;
      const column = `t.${ident(key)}::text`;
      if (operator === 'in') {
        values.push(value.slice(1, -1).split(',').map((v) => v.replace(/^"|"$/g, '')));
        return `${column} = ANY ($${values.length})`;
      }
      if (!OPERATORS[operator]) throw new Error(`Unsupported operator: ${operator}`);
      values.push(operator === 'ilike' ? value.replaceAll('*', '%') : value);
      return `${column} ${OPERATORS[operator]} $${values.length}`;
    });
  return conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
}

/** jsonb parameters must be sent as text; arrays map to Postgres arrays. */
function toParam(value: unknown): unknown {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? JSON.stringify(value) : value;
}

function respond(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** Access tokens in tests are unsigned JWTs; only the payload matters. */
export function createToken(role: string, userId?: string): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ role, sub: userId, exp })}.test`;
}

export function readToken(request: Request): { role: string; sub?: string } {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '') ?? '';
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  } catch {
    return { role: 'anon' };
  }
}

type Run = (sql: string, params: unknown[]) => Promise<Row[]>;

async function handleRpc(db: TestDb, run: Run, name: string, body: Row): Promise<Response> {
  const args = Object.entries(body);
  const call = `public.${ident(name)}(${args.map(([key], i) => `${ident(key)} => $${i + 1}`).join(', ')})`;
  const [info] = await db.admin(
    `SELECT proretset AS is_set, prorettype = 'record'::regtype AS is_table FROM pg_proc WHERE proname = $1`,
    [name],
  );
  const rows = await run(`SELECT * FROM ${call} AS result`, args.map(([, value]) => toParam(value)));
  if (info.is_table) return respond(200, rows);
  return respond(200, info.is_set ? rows.map((r) => r.result) : (rows[0]?.result ?? ''));
}

export async function handleRest(db: TestDb, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const query = url.searchParams;
  const path = url.pathname.replace('/rest/v1/', '');
  const { role, sub } = readToken(request);
  const run: Run = (sql, params) => {
    if (role === 'authenticated') return db.as(sub!, sql, params);
    return role === 'service_role' ? db.service(sql, params) : db.anon(sql, params);
  };
  const prefer = request.headers.get('Prefer') ?? '';
  const isRead = request.method === 'GET' || request.method === 'HEAD';
  const body = isRead ? null : await request.json().catch(() => null);

  try {
    if (path.startsWith('rpc/')) return await handleRpc(db, run, path.slice(4), body ?? {});

    const table = ident(path);
    const params: unknown[] = [];
    const columns = selectList(path, query.get('select') ?? '*', 't');
    const headers: Record<string, string> = {};
    let rows: Row[];

    if (isRead) {
      const where = filters(query, params);
      if (prefer.includes('count=exact')) {
        const [{ count }] = await run(`SELECT count(*)::int AS count FROM ${table} t ${where}`, params);
        headers['Content-Range'] = `*/${count}`;
        headers['Access-Control-Expose-Headers'] = 'Content-Range';
      }
      if (request.method === 'HEAD') return respond(200, null, headers);
      const order = (query.get('order') ?? '').split(',').filter(Boolean).map((o) => {
        const [column, direction] = o.split('.');
        return `t.${ident(column)} ${direction === 'desc' ? 'DESC' : 'ASC'}`;
      });
      const clauses = [
        order.length ? `ORDER BY ${order.join(', ')}` : '',
        query.has('limit') ? `LIMIT ${Number(query.get('limit'))}` : '',
        query.has('offset') ? `OFFSET ${Number(query.get('offset'))}` : '',
      ];
      rows = await run(`SELECT ${columns} FROM ${table} t ${where} ${clauses.join(' ')}`, params);
    } else {
      const returning = prefer.includes('return=representation') ? `RETURNING ${columns}` : '';
      const bind = (value: unknown) => `$${params.push(toParam(value))}`;
      let sql: string;
      if (request.method === 'POST') {
        const records = (Array.isArray(body) ? body : [body]) as Row[];
        const keys = Object.keys(records[0]);
        const tuples = records.map((r) => `(${keys.map((k) => bind(r[k])).join(', ')})`);
        const conflict = prefer.includes('resolution=ignore-duplicates') ? 'ON CONFLICT DO NOTHING' : '';
        sql = `INSERT INTO ${table} AS t (${keys.map(ident).join(', ')}) VALUES ${tuples.join(', ')} ${conflict}`;
      } else if (request.method === 'PATCH') {
        const set = Object.entries(body as Row).map(([key, value]) => `${ident(key)} = ${bind(value)}`);
        sql = `UPDATE ${table} AS t SET ${set.join(', ')} ${filters(query, params)}`;
      } else {
        sql = `DELETE FROM ${table} AS t ${filters(query, params)}`;
      }
      rows = await run(`${sql} ${returning}`, params);
      if (!returning) return respond(request.method === 'POST' ? 201 : 204, null);
    }

    if (request.headers.get('Accept')?.includes('vnd.pgrst.object')) {
      if (rows.length === 1) return respond(200, rows[0], headers);
      return respond(406, {
        code: 'PGRST116',
        message: 'Cannot coerce the result to a single JSON object',
        details: `The result contains ${rows.length} rows`,
      });
    }
    return respond(200, rows, headers);
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    const status = code === '42501' ? 403 : code === '23503' || code === '23505' ? 409 : 400;
    return respond(status, { code: code ?? 'TEST', message });
  }
}

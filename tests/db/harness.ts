import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { inject } from 'vitest';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase/migrations');

// The parts of a Supabase project that the migrations rely on: the API roles,
// Supabase's default grants, auth.uid(), and the storage tables.
const SUPABASE_STUBS = `
  DO $$ BEGIN
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$;

  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;

  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}');
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

  CREATE SCHEMA storage;
  GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
  CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  GRANT ALL ON storage.objects TO anon, authenticated, service_role;
  CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS
    $$ SELECT (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
`;

type Role = { as: 'anon' } | { as: 'service_role' } | { as: 'authenticated'; userId: string };

export type Row = Record<string, unknown>;

export class TestDb {
  constructor(readonly pool: pg.Pool) {}

  /** Runs as the database owner, bypassing RLS. For arranging and asserting. */
  async admin(sql: string, params: unknown[] = []): Promise<Row[]> {
    return (await this.pool.query(sql, params)).rows;
  }

  /** Runs one statement exactly as the Supabase API would for the given caller. */
  async run(role: Role, sql: string, params: unknown[] = []): Promise<Row[]> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role.as}`);
      await client.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [
        role.as === 'authenticated' ? role.userId : '',
      ]);
      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return result.rows;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  as(userId: string, sql: string, params: unknown[] = []) {
    return this.run({ as: 'authenticated', userId }, sql, params);
  }

  anon(sql: string, params: unknown[] = []) {
    return this.run({ as: 'anon' }, sql, params);
  }

  service(sql: string, params: unknown[] = []) {
    return this.run({ as: 'service_role' }, sql, params);
  }

  async createUser(name = 'user'): Promise<string> {
    const id = randomUUID();
    await this.admin(`INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, $3)`, [
      id,
      `${name}-${id}@example.com`,
      { display_name: name },
    ]);
    return id;
  }

  async createArtist(options: { payable?: boolean } = {}): Promise<{ userId: string; artistId: string; accountId: string }> {
    const userId = await this.createUser('artist');
    const accountId = `acct_${userId.slice(0, 8)}`;
    const [row] = await this.admin(
      `INSERT INTO artists (user_id, name, slug, stripe_account_id, stripe_charges_enabled)
       VALUES ($1, 'Artist', $2, $3, $4) RETURNING id`,
      [userId, `artist-${userId}`, accountId, options.payable ?? true],
    );
    return { userId, artistId: row.id as string, accountId };
  }

  async createArtwork(artistId: string, price = 100, status = 'available'): Promise<string> {
    const [row] = await this.admin(
      `INSERT INTO artworks (artist_id, title, slug, price, category, image_url, status)
       VALUES ($1, 'Piece', $2, $3, 'Painting', 'https://example.com/a.jpg', $4) RETURNING id`,
      [artistId, `piece-${randomUUID()}`, price, status],
    );
    return row.id as string;
  }

  async artwork(id: string): Promise<Row> {
    return (await this.admin(`SELECT * FROM artworks WHERE id = $1`, [id]))[0];
  }

  close() {
    return this.pool.end();
  }
}

/** Fresh database with every migration applied (or only those up to `until`). */
export async function createTestDb(until = process.env.MIGRATIONS_UNTIL): Promise<TestDb> {
  const port = inject('pgPort');
  const database = `test_${randomUUID().replaceAll('-', '')}`;
  const connection = { host: '127.0.0.1', port, user: 'postgres', password: 'postgres' };

  const root = new pg.Client({ ...connection, database: 'postgres' });
  await root.connect();
  await root.query(`CREATE DATABASE ${database}`);
  await root.end();

  const pool = new pg.Pool({ ...connection, database, max: 12 });
  pool.on('error', () => {});
  await pool.query(SUPABASE_STUBS);

  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    if (until && file.slice(0, 14) > until) break;
    await pool.query(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  }
  return new TestDb(pool);
}

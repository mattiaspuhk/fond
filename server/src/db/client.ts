import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { fileURLToPath } from 'node:url';
import * as schema from './schema.ts';

/** Any Drizzle Postgres database with our schema (postgres-js in production, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const migrationsFolder = fileURLToPath(new URL('./migrations', import.meta.url));

export function connect(url: string) {
  // Without jit, because Postgres would spend a fifth of a second preparing a query over someone's saves that takes a twentieth.
  const sql = postgres(url, { max: 5, connection: { jit: 'off' } });
  const db = drizzle(sql, { schema });
  return { db: db as unknown as Db, close: () => sql.end() };
}

export async function runMigrations(url: string): Promise<void> {
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    // web and worker both migrate on start. The lock makes the second one wait for the first.
    await sql`select pg_advisory_lock(hashtext('fond-migrations'))`;
    await migrate(drizzle(sql), { migrationsFolder });
  } finally {
    await sql.end();
  }
}

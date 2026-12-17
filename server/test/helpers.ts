import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '../src/db/schema.ts';
import { migrationsFolder, type Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { createApp } from '../src/app.ts';

export const TEST_SECRET = 'test-app-secret-not-real';
export const TEST_VERIFY = 'test-verify-token';
export const TEST_SHARE_TOKEN = 'test-share-token';

/** An in-memory Postgres (PGlite) with the real migrations applied, and the app wired to it. */
export async function testApp() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  const app = createApp({
    store: drizzleStore(db as unknown as Db),
    metaAppSecret: TEST_SECRET,
    metaVerifyToken: TEST_VERIFY,
    shareCaptureToken: TEST_SHARE_TOKEN,
    gitCommit: 'testsha',
  });
  return { app, db, close: () => client.close() };
}

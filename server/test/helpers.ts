import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { fromPglite } from 'pg-boss';
import * as schema from '../src/db/schema.ts';
import { migrationsFolder, type Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { createApp } from '../src/app.ts';
import { placeholderExtractor, type Extractor } from '../src/jobs/extractPost.ts';
import { createBoss, ensureQueues, jobQueue } from '../src/jobs/queue.ts';
import { startWorkers } from '../src/jobs/workers.ts';
import { signBody } from '../src/meta/signature.ts';

export const TEST_SECRET = 'test-app-secret-not-real';
export const TEST_VERIFY = 'test-verify-token';
export const TEST_SHARE_TOKEN = 'test-share-token';

/** An in-memory Postgres (PGlite) with the real migrations applied, and the app wired to it. */
export async function testApp(options: { enqueueWebhook?: (id: string) => Promise<void> } = {}) {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  const app = createApp({
    store: drizzleStore(db as unknown as Db),
    enqueueWebhook: options.enqueueWebhook,
    metaAppSecret: TEST_SECRET,
    metaVerifyToken: TEST_VERIFY,
    shareCaptureToken: TEST_SHARE_TOKEN,
    gitCommit: 'testsha',
  });
  return { app, client, db, close: () => client.close() };
}

/** testApp plus the real queue and workers. Nothing runs until drain(). */
export async function testServer() {
  const extractor: Extractor = { ...placeholderExtractor };
  let enqueue = async (_id: string) => {};
  const t = await testApp({ enqueueWebhook: (id) => enqueue(id) });
  const boss = createBoss({ db: fromPglite(t.client), backend: 'pglite', supervise: false, schedule: false, registerInstance: false });
  await boss.start();
  await ensureQueues(boss);
  const queue = jobQueue(boss);
  enqueue = queue.processWebhook;
  await startWorkers(boss, t.db as unknown as Db, extractor);

  return {
    ...t,
    boss,
    queue,
    asDb: t.db as unknown as Db,
    setEnqueue: (fn: (id: string) => Promise<void>) => { enqueue = fn; },
    setExtractor: (run: Extractor['run'], version = extractor.version) => { Object.assign(extractor, { run, version }); },
    /** Posts a delivery to the real webhook route, signed like Meta's. */
    deliver: (payload: unknown) => {
      const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(body, TEST_SECRET) }, body });
    },
    /** Runs every waiting job, and the jobs those add. */
    drain: () => boss.drain({ timeoutSeconds: 10 }),
    close: async () => {
      await boss.stop({ graceful: false });
      await t.close();
    },
  };
}

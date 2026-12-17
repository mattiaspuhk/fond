import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { connect } from './db/client.ts';
import { drizzleStore } from './db/store.ts';
import { createBoss, ensureQueues, jobQueue } from './jobs/queue.ts';
import { loadAppConfig, loadErrorConfig, required } from './lib/config.ts';
import { initErrorTracking, reportError } from './lib/errors.ts';

initErrorTracking('web', loadErrorConfig());

const config = loadAppConfig();
const url = required('DATABASE_URL');
const { db } = connect(url);

// This service only adds jobs. src/worker.ts runs them.
const boss = createBoss({ connectionString: url, max: 2, connectionTimeoutMillis: 3000, supervise: false, schedule: false, instanceName: 'web' });
const queue = jobQueue(boss);
const app = createApp({ store: drizzleStore(db), enqueueWebhook: (id) => queue.processWebhook(id), ...config });

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Fond server listening on http://localhost:${info.port} (commit ${config.gitCommit})`);
});

// Deliveries are stored even while the queue is down. The worker's sweeper picks them up later.
boss.start({ attempts: 5 }).then(() => ensureQueues(boss)).catch((err) => reportError(err, { source: 'queue start' }));

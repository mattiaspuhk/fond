import { randomBytes } from 'node:crypto';
import { Server } from 'node:http';
import { serve } from '@hono/node-server';
import { appleDisconnect, appleOnTheWeb, appleSignIn, SignInRefused } from './accounts/apple.ts';
import { createApp } from './app.ts';
import { connect } from './db/client.ts';
import { drizzleStore } from './db/store.ts';
import { instagramFor } from './creators/chosen.ts';
import { creatorQueue, ensureCreatorQueues } from './creators/jobs.ts';
import { createBoss, ensureQueues, jobQueue } from './jobs/queue.ts';
import { isLocalPrototype, loadAppConfig, loadCreatorsConfig, loadErrorConfig, loadIphoneAppConfig, loadVideoConfig, required } from './lib/config.ts';
import { flushErrors, initErrorTracking, reportError } from './lib/errors.ts';

initErrorTracking('web', loadErrorConfig());

const isLocal = isLocalPrototype();
const config = loadAppConfig();
const creators = loadCreatorsConfig();
if (creators?.mode === 'on' && !config.publicUrl) throw new Error('FOND_CREATORS=on needs PUBLIC_BASE_URL, because Meta sends creators back to it.');
const instagram = instagramFor(creators);
const url = required('DATABASE_URL');
const { db, close } = connect(url);

const port = Number(process.env.PORT ?? 3000);
const publicUrl = isLocal ? `http://localhost:${port}` : config.publicUrl;

function withApple() {
  // The app's API without Apple's keys. Nobody gets in through Apple, only through localPrototype below.
  if (isLocal) return { iphoneApp: { db, queue, checkSignIn: async () => { throw new SignInRefused('There is no Sign in with Apple on this Mac'); }, disconnectApple: async () => {}, encryptionKey: randomBytes(32), teamId: 'local', bundleId: 'local' } };
  const apple = loadIphoneAppConfig();
  if (!apple) return {};
  const web = apple.servicesId && publicUrl ? appleOnTheWeb(apple, apple.servicesId, `${publicUrl}/oauth/apple`) : undefined;
  return { iphoneApp: { ...apple, db, queue, checkSignIn: appleSignIn(apple), disconnectApple: appleDisconnect(apple) }, appleOnTheWeb: web };
}

// This service only adds jobs. src/worker.ts runs them.
const boss = createBoss({ connectionString: url, max: 2, connectionTimeoutMillis: 3000, supervise: false, schedule: false, instanceName: 'web' });
const queue = jobQueue(boss);
const app = createApp({
  store: drizzleStore(db), enqueueWebhook: (id) => queue.processWebhook(id), ...config, publicUrl, agents: { db }, ...withApple(), queue, creators: instagram ? { ...instagram, queue: creatorQueue(boss) } : undefined,
  // Whose videos may be read is also whose saves these are: the list may only hold the user's own ID.
  localPrototype: isLocal ? { db, yourSender: loadVideoConfig().videoSenders[0] } : undefined,
});

const server = serve({ fetch: app.fetch, port, ...(isLocal && { hostname: '127.0.0.1' }) }, (info) => {
  console.log(`Fond server listening on http://localhost:${info.port} (commit ${config.gitCommit})`);
});

// Deliveries are stored even while the queue is down. The worker's sweeper picks them up later.
boss.start({ attempts: 5 }).then(() => ensureQueues(boss)).then(() => instagram && ensureCreatorQueues(boss)).catch((err) => reportError(err, { source: 'queue start' }));

// A deploy sends SIGTERM. Requests that are being answered get to finish, for a while.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    const cutOff = setTimeout(() => server instanceof Server && server.closeAllConnections(), 8000);
    await new Promise((resolve) => server.close(resolve));
    clearTimeout(cutOff);
    await boss.stop({ graceful: true, timeout: 2000 }).catch(() => {});
    await close();
    await flushErrors();
    process.exit(0);
  });
}

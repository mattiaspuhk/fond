import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { connect } from './db/client.ts';
import { drizzleStore } from './db/store.ts';
import { loadAppConfig, required } from './lib/config.ts';

const config = loadAppConfig();
const { db } = connect(required('DATABASE_URL'));
const app = createApp({ store: drizzleStore(db), ...config });

const port = Number(process.env.PORT ?? 3000);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Stash server listening on http://localhost:${info.port} (commit ${config.gitCommit})`);
});

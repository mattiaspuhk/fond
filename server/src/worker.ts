import { connect } from './db/client.ts';
import { createBoss, ensureQueues } from './jobs/queue.ts';
import { startWorkers } from './jobs/workers.ts';
import { loadClaudeConfig, loadErrorConfig, required } from './lib/config.ts';
import { flushErrors, initErrorTracking } from './lib/errors.ts';
import { captionExtractor } from './pipeline/captionExtractor.ts';
import { askClaude } from './pipeline/claude.ts';

initErrorTracking('worker', loadErrorConfig());

const url = required('DATABASE_URL');
const extractor = captionExtractor(askClaude(loadClaudeConfig())); // before connecting, so a missing key fails at once
const { db, close } = connect(url);
const boss = createBoss({ connectionString: url, max: 4, instanceName: 'worker' });
await boss.start({ attempts: 5 });
await ensureQueues(boss);
await startWorkers(boss, db, extractor);
console.log('Fond worker running');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    await boss.stop({ graceful: true, timeout: 20_000 });
    await close();
    await flushErrors();
    process.exit(0);
  });
}

import { connect } from './db/client.ts';
import { instagramFor } from './creators/chosen.ts';
import { startCreatorWorkers } from './creators/jobs.ts';
import { recipesNotRead, videosNowAllowed } from './jobs/extractPost.ts';
import { createBoss, ensureQueues, jobQueue } from './jobs/queue.ts';
import { startWorkers } from './jobs/workers.ts';
import { repliesTo } from './jobs/sendReply.ts';
import { isLocalPrototype, loadClaudeConfig, loadCreatorsConfig, loadErrorConfig, loadLimits, loadRecipeConfig, loadReplyConfig, loadVideoConfig, required } from './lib/config.ts';
import { flushErrors, initErrorTracking } from './lib/errors.ts';
import { askClaude, searchWeb } from './pipeline/claude.ts';
import { postExtractor } from './pipeline/postExtractor.ts';
import { checkVideoTools, readVideo } from './video/readVideo.ts';
import { clearLeftovers } from './video/tempFiles.ts';
import { fetchPage } from './web/fetchPage.ts';

initErrorTracking('worker', loadErrorConfig());

const isLocal = isLocalPrototype();
const url = required('DATABASE_URL');
const { apiKey, model, videoModel } = loadClaudeConfig(); // before connecting, so a missing key fails at once
const { videoSenders } = loadVideoConfig();
const recipeConfig = loadRecipeConfig();
const replyConfig = isLocal ? null : loadReplyConfig();
const creators = loadCreatorsConfig();
const limits = loadLimits();
const extractor = postExtractor({
  ask: askClaude({ apiKey, model }), askAboutVideo: askClaude({ apiKey, model: videoModel }), readVideo, videoSenders,
  pages: { fetchPage, ...(recipeConfig.search && { search: searchWeb({ apiKey, model }) }) },
});
clearLeftovers();
if (videoSenders.length) await checkVideoTools();
console.log(`Reading videos: ${videoSenders.length ? `on, for ${videoSenders.length} sender(s)` : 'off'}`);
console.log(`Searching for creators' recipe pages: ${recipeConfig.search ? 'on' : 'off'}`);
console.log(`Sending replies: ${!replyConfig ? 'off' : replyConfig.senders.includes('everyone') ? 'on, for everyone' : `on, for ${replyConfig.senders.length} sender(s)`}`);
if (creators) console.log(`Creators' own Instagram: ${creators.mode}`);
console.log(`Spending: up to $${limits.everyone} a day, and $${limits.person} for each person`);
const { db, close } = connect(url);
const boss = createBoss({ connectionString: url, max: 4, instanceName: 'worker' });
await boss.start({ attempts: 5 });
await ensureQueues(boss);
await startWorkers(boss, db, extractor, replyConfig ? repliesTo(replyConfig) : undefined, limits);
await startCreatorWorkers(boss, db, instagramFor(creators));
if (isLocal) for (const postId of new Set([...await videosNowAllowed(db, extractor), ...await recipesNotRead(db, extractor)])) await jobQueue(boss).extractPost(postId, db);
console.log('Fond worker running');

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, async () => {
    await boss.stop({ graceful: true, timeout: 20_000 });
    await close();
    await flushErrors();
    process.exit(0);
  });
}

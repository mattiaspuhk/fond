import { eq } from 'drizzle-orm';
import type { PgBoss, WorkOptions } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { posts } from '../db/schema.ts';
import { describeError, reportError } from '../lib/errors.ts';
import { cleanUp, tryFailedAgain } from './cleanUp.ts';
import { extractPost, recordFailedExtraction, type Extractor } from './extractPost.ts';
import { markWebhookFailed, processWebhook } from './processWebhook.ts';
import { CLEAN_UP, EXTRACT_POST, GAVE_UP, jobQueue, PROCESS_WEBHOOK, READ_LATER, RUN_IMPORT, SEND_REPLY, SWEEP_WEBHOOKS, type ExtractPostJob, type JobQueue, type ProcessWebhookJob, type RunImportJob, type SendReplyJob } from './queue.ts';
import { markImportFailed, runImport } from './runImport.ts';
import { noReplies, queueReplies, sendReply, type Replies } from './sendReply.ts';
import { goOn, NO_LIMITS, OverLimit, tomorrow, waitingPosts, type Limits } from './spending.ts';
import { sweepWebhooks } from './sweepWebhooks.ts';

export async function startWorkers(boss: PgBoss, db: Db, extractor: Extractor, replies: Replies = noReplies, limits: Limits = NO_LIMITS): Promise<void> {
  const queue = jobQueue(boss);
  const waitForTomorrow = waiter(db, queue);
  const work = workOn(boss);

  // First, so that nothing can fail before there is something to record it.
  await boss.work<Partial<ProcessWebhookJob & ExtractPostJob & SendReplyJob & RunImportJob>, void, WorkOptions & { includeMetadata: true }>(GAVE_UP, { includeMetadata: true, burstWhenBatchFull: true }, async (jobs) => {
    for (const { data, sourceName, sourceOutput } of jobs) {
      const error = (sourceOutput as { message?: string } | null)?.message ?? 'Stopped without an error';
      reportError(new Error(error), { job: sourceName ?? 'unknown', ...data });
      if (data?.eventId) await markWebhookFailed(db, data.eventId, error);
      if (data?.importId) await markImportFailed(db, data.importId);
      if (data?.postId) {
        await recordFailedExtraction(db, data.postId, error, extractor);
        await queueReplies(db, queue, data.postId);
      }
    }
  });
  await work<ProcessWebhookJob>(PROCESS_WEBHOOK, 2, (d) => processWebhook(db, queue, d.eventId, extractor, replies));
  await work<ExtractPostJob>(EXTRACT_POST, 4, async (d, signal) => {
    try {
      await queueReplies(db, queue, await extractPost(db, d.postId, extractor, signal, limits));
    } catch (err) {
      if (!(err instanceof OverLimit)) throw err;
      return waitForTomorrow(d.postId, err);
    }
  });
  await work<ExtractPostJob>(READ_LATER, 1, (d) => goOn(db, queue, d.postId));
  // One at a time, so the first message, which says Fond is a bot, always comes before the others.
  await work<SendReplyJob>(SEND_REPLY, 1, (d) => sendReply(db, replies, d.mid, extractor));
  await work<RunImportJob>(RUN_IMPORT, 1, (d, signal) => runImport(db, queue, d.importId, extractor, signal));
  await work(SWEEP_WEBHOOKS, 1, () => sweepWebhooks(db, queue));
  await boss.schedule(SWEEP_WEBHOOKS, '* * * * *');
  await work(CLEAN_UP, 1, async () => {
    await cleanUp(db);
    await tryFailedAgain(db, queue);
  });
  await boss.schedule(CLEAN_UP, '30 3 * * *');
  // The limit may be higher now.
  for (const postId of await waitingPosts(db)) await goOn(db, queue, postId);
}

export const workOn = (boss: PgBoss) =>
  // Without burstWhenBatchFull, pg-boss waits two seconds after every job, however many are queued.
  <T extends object>(name: string, atOnce: number, run: (data: T, signal: AbortSignal) => Promise<unknown>) =>
    boss.work<T>(name, { burstWhenBatchFull: true, localConcurrency: atOnce }, async (jobs) => {
      for (const job of jobs) {
        try {
          await inTime(run(job.data, job.signal), job.signal);
        } catch (err) {
          console.warn(`[job failed] ${name}: ${describeError(err)}`);
          throw new Error(describeError(err)); // pg-boss stores this, so keep it free of captions
        }
      }
    });

/** Puts a post off until there is money again. Reports it once a day when that's because of everyone together. */
function waiter(db: Db, queue: Pick<JobQueue, 'readLater'>) {
  let reported = 0;
  return async (postId: string, { whose, message }: OverLimit): Promise<void> => {
    const next = tomorrow();
    await db.update(posts).set({ waitsUntil: next }).where(eq(posts.id, postId)); // first, because the job only goes on when it's set
    await queue.readLater(postId, next);
    console.info(`[limit] post ${postId} waits until ${next.toISOString()} (${whose})`);
    if (whose !== 'everyone' || reported === next.getTime()) return;
    reported = next.getTime();
    reportError(new Error(message), { until: next.toISOString() });
  };
}

/** Stops waiting when pg-boss says time is up. Otherwise one call that never answers would block its queue. */
function inTime<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return Promise.race([work, new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Ran out of time')), { once: true });
  })]);
}

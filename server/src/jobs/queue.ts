/** The job queue: pg-boss, stored in our own Postgres. Queue names and rules live here. */
import { inArray, sql, type SQLWrapper } from 'drizzle-orm';
import { fromDrizzle, PgBoss, type ConstructorOptions, type DrizzleTransactionLike, type Queue } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { reportError } from '../lib/errors.ts';

export const PROCESS_WEBHOOK = 'process-webhook';
export const EXTRACT_POST = 'extract-post';
export const SEND_REPLY = 'send-reply';
export const RUN_IMPORT = 'run-import';
export const SWEEP_WEBHOOKS = 'sweep-webhooks';
/** Posts that wait until there is money to spend again. */
export const READ_LATER = 'read-tomorrow'; // it was "read-later" with another policy, which pg-boss can't change
export const CLEAN_UP = 'clean-up';
/** Where pg-boss puts a job that used up its tries, whether it threw, ran out of time or died with the worker. */
export const GAVE_UP = 'gave-up';

export interface ProcessWebhookJob { eventId: string }
export interface ExtractPostJob { postId: string }
/** The message to answer, by Meta's ID. */
export interface SendReplyJob { mid: string }
export interface RunImportJob { importId: string }

/** 12 more tries, first after seconds and at the end an hour apart: 3.4 to 4.4 hours in all. Most outages are over by then. */
export const retries = { deadLetter: GAVE_UP, retryLimit: 12, retryDelay: 5, retryBackoff: true, retryDelayMax: 3600 };
const queues: (Omit<Queue, 'name'> & { name: string })[] = [
  { name: GAVE_UP, policy: 'standard', retryLimit: 5, retryBackoff: true }, // first, because the others point at it
  // One waiting or running job per delivery.
  { name: PROCESS_WEBHOOK, policy: 'exclusive', expireInSeconds: 120, ...retries },
  // One waiting and one running job per post. A post that gains a caption while it's being
  // extracted needs the second one, so this can't be "exclusive".
  // Every step has a limit of its own. This one leaves room for four long videos to wait their turn for speech
  // recognition, which runs one at a time.
  { name: EXTRACT_POST, policy: 'stately', expireInSeconds: 1800, ...retries },
  // One waiting and one running per message. With several posts in it, the last one to be read may come in while
  // the job for the one before is running.
  { name: SEND_REPLY, policy: 'stately', expireInSeconds: 60, ...retries },
  // One waiting and one running per post, because a post can be over the limit again while its last wait is just ending.
  // A queue of its own, so that a waiting post can still be read today when someone else saves it.
  { name: READ_LATER, policy: 'stately', expireInSeconds: 60, ...retries },
  { name: CLEAN_UP, policy: 'exclusive', expireInSeconds: 1800, ...retries },
  { name: RUN_IMPORT, policy: 'exclusive', expireInSeconds: 900, ...retries },
  { name: SWEEP_WEBHOOKS, policy: 'exclusive', expireInSeconds: 60, retryLimit: 0, deadLetter: GAVE_UP },
];

/** What the rest of the server needs from the queue. */
export interface JobQueue {
  processWebhook(eventId: string): Promise<void>;
  /** Pass the open transaction, so the job exists if and only if the save does. */
  extractPost(postId: string, tx: Db): Promise<void>;
  /** Tries the post again at this time. */
  readLater(postId: string, at: Date): Promise<void>;
  /** Adds a job that answers this message if everything it needs is known by then. The same goes for tx. */
  sendReply(mid: string, tx: Db): Promise<void>;
  runImport(importId: string, tx: Db): Promise<void>;
}

export function createBoss(options: ConstructorOptions): PgBoss {
  const boss = new PgBoss(options);
  boss.on('error', (err) => reportError(err, { source: 'pg-boss', queue: (err as { queue?: string }).queue ?? 'none' }));
  boss.on('warning', (w) => console.warn(`[queue] ${w.message}`));
  return boss;
}

/** Safe to run from web and worker at once, and on every start. */
export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const { name, policy, ...options } of queues) {
    await boss.createQueue(name, { policy: policy!, ...options });
    await boss.updateQueue(name, options);
  }
}

export function jobQueue(boss: PgBoss): JobQueue {
  return {
    async processWebhook(eventId) {
      await boss.send(PROCESS_WEBHOOK, { eventId } satisfies ProcessWebhookJob, { singletonKey: eventId });
    },
    async extractPost(postId, tx) {
      const db = fromDrizzle(tx as unknown as DrizzleTransactionLike, sql);
      await boss.send(EXTRACT_POST, { postId } satisfies ExtractPostJob, { singletonKey: postId, db });
    },
    async readLater(postId, at) {
      await boss.send(READ_LATER, { postId } satisfies ExtractPostJob, { singletonKey: postId, startAfter: at });
    },
    async sendReply(mid, tx) {
      const db = fromDrizzle(tx as unknown as DrizzleTransactionLike, sql);
      await boss.send(SEND_REPLY, { mid } satisfies SendReplyJob, { singletonKey: mid, db });
    },
    async runImport(importId, tx) {
      const db = fromDrizzle(tx as unknown as DrizzleTransactionLike, sql);
      await boss.send(RUN_IMPORT, { importId } satisfies RunImportJob, { singletonKey: importId, db });
    },
  };
}

/** Deletes every job about these messages, posts or imports, finished ones too. A message ID belongs to the person who sent it. */
export async function forgetJobs(db: Db, about: 'mid' | 'postId' | 'importId', ids: SQLWrapper | string[]): Promise<void> {
  const [queue] = await db.select({ exists: sql<boolean>`to_regclass('pgboss.job') is not null` }).from(sql`(select 1) one`);
  if (queue!.exists) await db.execute(sql`delete from pgboss.job where ${inArray(sql`data->>${sql.raw(`'${about}'`)}`, ids)}`);
}

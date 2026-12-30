/** What runs in the background for creators. While FOND_CREATORS is off, none of it exists. */
import { sql } from 'drizzle-orm';
import { fromDrizzle, type DrizzleTransactionLike, type PgBoss } from 'pg-boss';
import type { Db } from '../db/client.ts';
import { jobQueue, retries, type JobQueue } from '../jobs/queue.ts';
import { workOn } from '../jobs/workers.ts';
import { lookAfterCreators } from './accounts.ts';
import { syncCreator, type CreatorAccess } from './sync.ts';

export const SYNC_CREATOR = 'sync-creator';
/** Every creator, once a day. */
export const LOOK_AFTER_CREATORS = 'look-after-creators';

interface SyncCreatorJob { creatorId: string }

export interface CreatorQueue extends Pick<JobQueue, 'extractPost'> {
  /** Looks for a creator's posts among those people saved. Pass the open transaction, so the job exists if and only if the creator does. */
  syncCreator(creatorId: string, tx: Db): Promise<void>;
}

export const creatorQueue = (boss: PgBoss): CreatorQueue => ({
  extractPost: jobQueue(boss).extractPost,
  async syncCreator(creatorId, tx) {
    const db = fromDrizzle(tx as unknown as DrizzleTransactionLike, sql);
    await boss.send(SYNC_CREATOR, { creatorId } satisfies SyncCreatorJob, { singletonKey: creatorId, db });
  },
});

/** After ensureQueues(), which makes the queue that failed jobs go to. */
export async function ensureCreatorQueues(boss: PgBoss): Promise<void> {
  const options = { expireInSeconds: 1800, ...retries };
  // One waiting and one running, because a creator can connect again while their posts are being looked at.
  for (const [name, policy] of [[SYNC_CREATOR, 'stately'], [LOOK_AFTER_CREATORS, 'exclusive']] as const) {
    await boss.createQueue(name, { policy, ...options });
    await boss.updateQueue(name, options);
  }
}

/** Null is off, and also ends what an earlier start with creators had planned. */
export async function startCreatorWorkers(boss: PgBoss, db: Db, creators: CreatorAccess | null): Promise<void> {
  if (!creators) return boss.unschedule(LOOK_AFTER_CREATORS);
  await ensureCreatorQueues(boss);
  const [work, queue] = [workOn(boss), creatorQueue(boss)];
  await work<SyncCreatorJob>(SYNC_CREATOR, 1, (d, signal) => syncCreator(db, queue, creators, d.creatorId, signal));
  await work(LOOK_AFTER_CREATORS, 1, () => lookAfterCreators(db, queue, creators));
  await boss.schedule(LOOK_AFTER_CREATORS, '15 4 * * *');
}

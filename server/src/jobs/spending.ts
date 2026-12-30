/** What may be spent in a day, by everyone together and for each person. A day starts at midnight UTC. */
import { and, desc, eq, gte, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { posts, saves, usageEvents } from '../db/schema.ts';
import type { JobQueue } from './queue.ts';

/** In US dollars a day, for Claude and our own server together. */
export interface Limits { everyone: number; person: number }
export const NO_LIMITS: Limits = { everyone: 1e9, person: 1e9 };

/** Today's money is gone. The post is kept and read tomorrow. */
export class OverLimit extends Error {
  readonly whose: keyof Limits;
  constructor(whose: keyof Limits) {
    super(`Over today's spending limit (${whose})`);
    this.whose = whose;
  }
}

/** Nobody has the post saved any more, so its words go nowhere and nothing is paid. */
export class NotSaved extends Error {}

const today = sql`date_trunc('day', now(), 'UTC')`;
const total = sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)::float8`;

export async function spentToday(db: Db): Promise<number> {
  const [row] = await db.select({ total }).from(usageEvents).where(gte(usageEvents.createdAt, today));
  return row!.total;
}

const savedBy = (postId: string) => and(eq(saves.postId, postId), isNull(saves.deletedAt));
export async function isSaved(db: Db, postId: string): Promise<boolean> {
  return (await db.select({ id: saves.id }).from(saves).where(savedBy(postId)).limit(1)).length > 0;
}

/**
 * Whose limit the next paid call about this post counts for: whoever saved it last and has something left today. Throws
 * OverLimit when there is nothing left, and NotSaved when they all deleted it. Calls that run at the same time can go
 * over by what they cost, which is cents.
 */
export async function whoPays(db: Db, postId: string, limits: Limits): Promise<string> {
  if (!(await isSaved(db, postId))) throw new NotSaved();
  if ((await spentToday(db)) >= limits.everyone) throw new OverLimit('everyone');
  const spent = db.select({ total }).from(usageEvents).where(and(eq(usageEvents.userId, saves.userId), gte(usageEvents.createdAt, today)));
  const [payer] = await db.select({ id: saves.userId }).from(saves).where(and(savedBy(postId), lt(sql`(${spent})`, limits.person))).orderBy(desc(saves.savedAt)).limit(1);
  if (!payer) throw new OverLimit('person');
  return payer.id;
}

/** The posts that wait for money, also when that time has passed: their job may have got lost. */
export async function waitingPosts(db: Db): Promise<string[]> {
  return (await db.select({ id: posts.id }).from(posts).where(isNotNull(posts.waitsUntil))).map((post) => post.id);
}

/** Ends the wait and goes on reading. Does nothing when the post was read meanwhile, for someone else's money. */
export async function goOn(db: Db, queue: Pick<JobQueue, 'extractPost'>, postId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const waited = await tx.update(posts).set({ waitsUntil: null }).where(and(eq(posts.id, postId), isNotNull(posts.waitsUntil))).returning({ id: posts.id });
    if (waited.length) await queue.extractPost(postId, tx as unknown as Db);
  });
}

/** A little after midnight, so that a clock that runs behind doesn't count it as today. */
export function tomorrow(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
}

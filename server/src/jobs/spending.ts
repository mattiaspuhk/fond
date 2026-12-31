/** What may be spent in a day, by everyone together and for each person. A day starts at midnight UTC. */
import { and, desc, eq, gt, gte, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { posts, saves, usageEvents } from '../db/schema.ts';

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

const today = sql`date_trunc('day', now(), 'UTC')`;
const total = sql<number>`coalesce(sum(${usageEvents.costUsd}), 0)::float8`;

export async function spentToday(db: Db): Promise<number> {
  const [row] = await db.select({ total }).from(usageEvents).where(gte(usageEvents.createdAt, today));
  return row!.total;
}

/**
 * Whose limit the next paid call about this post counts for: whoever saved it last and has something left today. Null
 * when nobody has it saved any more. Throws OverLimit when there is nothing left. Calls that run at the same time can
 * go over by what they cost, which is cents.
 */
export async function whoPays(db: Db, postId: string, limits: Limits): Promise<string | null> {
  if ((await spentToday(db)) >= limits.everyone) throw new OverLimit('everyone');
  const spent = db.select({ total }).from(usageEvents).where(and(eq(usageEvents.userId, saves.userId), gte(usageEvents.createdAt, today)));
  const saved = and(eq(saves.postId, postId), isNull(saves.deletedAt));
  const [payer] = await db.select({ id: saves.userId }).from(saves).where(and(saved, lt(sql`(${spent})`, limits.person))).orderBy(desc(saves.savedAt)).limit(1);
  if (payer) return payer.id;
  if ((await db.select({ id: saves.id }).from(saves).where(saved).limit(1)).length) throw new OverLimit('person');
  return null;
}

/** The posts that wait for tomorrow, which no longer do. For when the worker starts: the limit may be higher now. */
export async function stopWaiting(db: Db): Promise<string[]> {
  return (await db.update(posts).set({ waitsUntil: null }).where(gt(posts.waitsUntil, sql`now()`)).returning({ id: posts.id })).map((post) => post.id);
}

/** A little after midnight, so that a clock that runs behind doesn't count it as today. */
export function tomorrow(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
}

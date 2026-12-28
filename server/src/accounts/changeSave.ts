/** What someone can do to one of their saves in the app. Each answers false when the save isn't theirs. */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, saves } from '../db/schema.ts';
import { effectiveCategory, type Category } from '../lib/categories.ts';

export interface SaveChange {
  category?: Category | undefined;
  /** Empty takes it away. */
  note?: string | undefined;
  done?: boolean | undefined;
  /** The name of the guessed place they say is right. Empty takes it back. */
  confirmed_place?: string | undefined;
}

export async function changeSave(db: Db, userId: string, saveId: string, change: SaveChange): Promise<boolean> {
  const theirs = and(eq(saves.id, saveId), eq(saves.userId, userId), isNull(saves.deletedAt));
  const { category, note, done, confirmed_place } = change;
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(saves).where(theirs).for('update');
    if (!before) return false;
    await tx.update(saves).set({
      ...(category && { category }),
      ...(note !== undefined && { note: text(note) }),
      ...(done !== undefined && { doneAt: done ? (before.doneAt ?? new Date()) : null }),
      ...(confirmed_place !== undefined && { confirmedPlace: text(confirmed_place) }),
    }).where(theirs);
    if (category) {
      const [found] = await tx.select({ category: extractions.category }).from(extractions).where(and(eq(extractions.postId, before.postId), eq(extractions.isCurrent, true)));
      const from = effectiveCategory(before.category, found?.category);
      // Many people moving the same post would mean that Fond files it wrongly.
      if (from !== category) console.info(`[moved] post ${before.postId} from ${from} to ${category}`);
    }
    return true;
  });
}

/** Deleting twice is fine. The first time counts, because saving again later than that brings it back. */
export async function deleteSave(db: Db, userId: string, saveId: string): Promise<boolean> {
  const gone = await db.update(saves).set({ deletedAt: sql`coalesce(${saves.deletedAt}, now())` }).where(and(eq(saves.id, saveId), eq(saves.userId, userId))).returning({ id: saves.id });
  return gone.length > 0;
}

/** Postgres can't store a zero character. */
const text = (words: string): string | null => words.replaceAll('\0', '').trim() || null;

/** Saves the posts from someone's Instagram export. Every link is only stored: none is opened. */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { recordImported } from '../db/saves.ts';
import { extractions, imports, posts } from '../db/schema.ts';
import type { ExportedSave } from '../imports/instagram.ts';
import { identifyLink } from '../lib/postKeys.ts';
import { needsExtraction, type Extractor } from './extractPost.ts';
import type { JobQueue } from './queue.ts';

const AT_ONCE = 100;

/** In parts, each saved together with how far it got, so that a job that was stopped goes on where it was. */
export async function runImport(db: Db, queue: Pick<JobQueue, 'extractPost'>, importId: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>, signal: AbortSignal): Promise<void> {
  while (!signal.aborted && (await nextPart(db, queue, importId, extractor)));
  signal.throwIfAborted();
}

/** False when it's over. */
async function nextPart(db: Db, queue: Pick<JobQueue, 'extractPost'>, importId: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<boolean> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    // Not locked: linking accounts locks the person first and then this row, and here it goes the same way round.
    const links = sql<ExportedSave[]>`jsonb_path_query_array(${imports.links}, format('$[%s to %s]', ${imports.done}, ${imports.done} + ${AT_ONCE - 1})::jsonpath)`;
    const [row] = await tx.select({ userId: imports.userId, status: imports.status, total: imports.total, done: imports.done, links }).from(imports).where(eq(imports.id, importId));
    if (row?.status !== 'saving') return false;
    const part = row.links ?? [];
    let [added, known] = [0, 0];
    for (const { url, savedAt, author } of part) {
      const { key, ...link } = identifyLink(url)!;
      const post = { ...link, keys: [key], authorHandle: null, caption: null, mediaUrl: null, payload: null };
      const { postId, isNew } = await recordImported(tx, row.userId, post, new Date(savedAt), author);
      if (!isNew) continue;
      added++;
      const [there] = await tx.select({ caption: posts.caption, mediaUrl: posts.mediaUrl, data: extractions.data }).from(posts)
        .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true))).where(eq(posts.id, postId));
      if (there?.data) known++;
      // Without a caption or a video there is nothing to read.
      if ((there?.caption || there?.mediaUrl) && (await needsExtraction(tx, postId, extractor))) await queue.extractPost(postId, tx);
    }
    const isOver = row.done + part.length >= row.total;
    await tx.update(imports).set({
      done: row.done + part.length, added: sql`${imports.added} + ${added}`, known: sql`${imports.known} + ${known}`,
      ...(isOver && { status: 'done' as const, links: null, finishedAt: new Date() }),
    }).where(eq(imports.id, importId));
    return !isOver;
  });
}

/** After the last retry. What was saved stays, and importing the file again adds the rest. */
export async function markImportFailed(db: Db, importId: string): Promise<void> {
  await db.update(imports).set({ status: 'failed', links: null, finishedAt: new Date() }).where(and(eq(imports.id, importId), eq(imports.status, 'saving')));
}

import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, posts } from '../db/schema.ts';
import type { Category } from '../lib/categories.ts';
import { newId } from '../lib/ids.ts';

export interface ExtractionResult {
  category: Category;
  title: string | null;
  summary: string | null;
  tags: string[];
  data: object | null;
}

export interface Extractor {
  /** Change it when the output would change. Posts are extracted again the next time someone saves them. */
  version: string;
  run(post: typeof posts.$inferSelect): Promise<ExtractionResult>;
}

/** Stands in until piece 3: files everything under "other", with the caption's first line as the title. */
export const placeholderExtractor: Extractor = {
  version: 'placeholder-1',
  async run(post) {
    const firstLine = post.caption?.split('\n').map((l) => l.trim()).find(Boolean) ?? null;
    const chars = firstLine ? [...firstLine] : [];
    return { category: 'other', title: chars.length > 120 ? `${chars.slice(0, 119).join('')}…` : firstLine, summary: null, tags: [], data: null };
  },
};

/** True unless the current extraction was made from everything we now know about the post. */
export async function needsExtraction(db: Db, postId: string, extractor: Pick<Extractor, 'version'>): Promise<boolean> {
  const [row] = await db.select({ have: extractions.contentVersion, want: posts.contentVersion, version: extractions.pipelineVersion })
    .from(posts).leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true))).where(eq(posts.id, postId));
  return row !== undefined && (row.have === null || row.have < row.want || row.version !== extractor.version);
}

export async function extractPost(db: Db, postId: string, extractor: Extractor): Promise<void> {
  // The lock waits for any save that is changing this post right now. That save may have skipped adding
  // a job because this one was still queued, so its change has to be seen here.
  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).for('share');
  if (!post) return; // merged into another post, which has its own job
  if (!(await needsExtraction(db, postId, extractor))) return;

  const result = await extractor.run(post);

  await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update');
    if (!still) return;
    await tx.update(extractions).set({ isCurrent: false }).where(and(eq(extractions.postId, postId), eq(extractions.isCurrent, true)));
    await tx.insert(extractions).values({
      id: newId(), postId, status: 'done', isCurrent: true, pipelineVersion: extractor.version,
      contentVersion: post.contentVersion, ...result, completedAt: new Date(),
    });
  });
}

/** After the last retry. The save stays, and shows under "other" or whatever was found before. */
export async function recordFailedExtraction(db: Db, postId: string, error: string, extractor: Extractor): Promise<void> {
  const [post] = await db.select({ contentVersion: posts.contentVersion }).from(posts).where(eq(posts.id, postId));
  if (!post) return;
  await db.insert(extractions).values({
    id: newId(), postId, status: 'failed', pipelineVersion: extractor.version, contentVersion: post.contentVersion, error, completedAt: new Date(),
  });
}

import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, posts, usageEvents } from '../db/schema.ts';
import type { Category } from '../lib/categories.ts';
import { reportError } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import type { Usage } from '../pipeline/claude.ts';

export interface ExtractionResult {
  category: Category;
  title: string | null;
  summary: string | null;
  tags: string[];
  data: object | null;
  /** Set when a step failed in a way that trying again won't fix. The rest of the result still counts. */
  error?: string;
}

/** What an extractor gets from the job it runs in. */
export interface ExtractionJob {
  /** Aborted when the job runs out of time. Pass it to every call that can take long. */
  signal: AbortSignal;
  /** Call after every paid call, also when its answer turns out to be no use. */
  recordUsage(usage: Usage): Promise<void>;
  /** What an earlier try of this job kept before it failed. */
  earlier: ExtractionResult | null;
  /** Saves finished steps, for the next try, and to show if every try fails. */
  keep(partial: ExtractionResult): Promise<void>;
}

export interface Extractor {
  /** Change it when the output would change. Posts are extracted again the next time someone saves them. */
  version: string;
  run(post: typeof posts.$inferSelect, job: ExtractionJob): Promise<ExtractionResult>;
}

/** For tests: files everything under "other", with the caption's first line as the title. */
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

export async function extractPost(db: Db, postId: string, extractor: Extractor, signal: AbortSignal): Promise<void> {
  // The lock waits for any save that is changing this post right now. That save may have skipped adding
  // a job because this one was still queued, so its change has to be seen here.
  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).for('share');
  if (!post) return; // merged into another post, which has its own job
  if (!(await needsExtraction(db, postId, extractor))) return;

  const made = { pipelineVersion: extractor.version, contentVersion: post.contentVersion };
  const [kept] = await db.select().from(extractions).where(keptFor(postId, made));

  const result = await extractor.run(post, {
    signal,
    recordUsage: (usage) => recordUsage(db, postId, usage),
    earlier: kept ? { category: kept.category as Category, title: kept.title, summary: kept.summary, tags: kept.tags, data: kept.data as object | null } : null,
    keep: (partial) => store(db, postId, { status: 'pending', ...made, ...partial }, signal),
  });
  await store(db, postId, { status: result.error ? 'failed' : 'done', isCurrent: true, ...made, ...result, completedAt: new Date() }, signal);
}

const keptFor = (postId: string, made: { pipelineVersion: string; contentVersion: number }) =>
  and(eq(extractions.postId, postId), eq(extractions.status, 'pending'), eq(extractions.pipelineVersion, made.pipelineVersion), eq(extractions.contentVersion, made.contentVersion));

/**
 * Adds a row in place of any kept steps. Does nothing if the post was merged into another meanwhile.
 * A failed row never takes over from one that found something.
 */
async function store(db: Db, postId: string, row: Omit<typeof extractions.$inferInsert, 'id' | 'postId'>, signal?: AbortSignal): Promise<void> {
  await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update');
    if (!still) return;
    signal?.throwIfAborted(); // after waiting for the lock: the job may have been given up on, and be running again
    await tx.delete(extractions).where(and(eq(extractions.postId, postId), eq(extractions.status, 'pending')));
    const isCurrent = and(eq(extractions.postId, postId), eq(extractions.isCurrent, true));
    const [current] = await tx.select({ data: extractions.data }).from(extractions).where(isCurrent);
    const show = row.isCurrent === true && (row.status === 'done' || !current?.data);
    if (show) await tx.update(extractions).set({ isCurrent: false }).where(isCurrent);
    await tx.insert(extractions).values({ id: newId(), postId, ...row, isCurrent: show });
  });
}

/** Losing a cost record must not cost the result, which is already paid for. */
async function recordUsage(db: Db, postId: string, usage: Usage): Promise<void> {
  const row = { id: newId(), ...usage };
  try {
    await db.insert(usageEvents).values({ ...row, postId });
  } catch {
    // Most likely the post was merged into another while Claude was answering.
    await db.insert(usageEvents).values(row).catch((err: unknown) => reportError(err, { postId, step: usage.step }));
  }
}

/**
 * After the last retry. The save stays, and shows what was found before, or the steps that did finish.
 * Those get version 0, so the post is tried again the next time someone saves it.
 */
export async function recordFailedExtraction(db: Db, postId: string, error: string, extractor: Extractor): Promise<void> {
  const [post] = await db.select({ contentVersion: posts.contentVersion }).from(posts).where(eq(posts.id, postId));
  if (!post) return;
  const made = { pipelineVersion: extractor.version, contentVersion: post.contentVersion };
  const [kept] = await db.select().from(extractions).where(keptFor(postId, made));
  const { category, title, summary, tags, data } = kept ?? {};
  await store(db, postId, {
    status: 'failed', ...made, error, completedAt: new Date(),
    ...(kept && { category, title, summary, tags, data, isCurrent: true, contentVersion: 0 }),
  });
}

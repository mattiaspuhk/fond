import { and, desc, eq, getTableColumns, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { wordsOf } from '../creators/sync.ts';
import { joinAddress, worth } from '../db/saves.ts';
import { creatorAccounts, creatorPosts, extractions, posts, saves, usageEvents, users } from '../db/schema.ts';
import type { Category } from '../lib/categories.ts';
import { reportError } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import type { Usage } from '../pipeline/claude.ts';
import { isSaved, NO_LIMITS, NotSaved, whoPays, type Limits } from './spending.ts';

/**
 * What became of the post's video. "not_allowed": nobody whose videos may be read has saved it. "expired": the
 * link no longer worked. "unusable": not a video, or one that is too big or broken.
 */
export type VideoStatus = 'read' | 'not_allowed' | 'expired' | 'unusable';

export interface ExtractionResult {
  category: Category;
  title: string | null;
  summary: string | null;
  tags: string[];
  data: object | null;
  /** Set when a step failed in a way that trying again won't fix. The rest of the result still counts. */
  error?: string;
  /** What became of the video this time. Null when the post came without a video link. */
  video?: VideoStatus | null;
  /** Reading the post again could find more, so do that at the next save. That can also bring a link that works. */
  tryAgain?: boolean;
  /** For a web page: another address of the same page. Whoever saves that one has saved this. */
  sameAs?: string;
}

/** What an extractor gets from the job it runs in. */
export interface ExtractionJob {
  /** Aborted when the job runs out of time. Pass it to every call that can take long. */
  signal: AbortSignal;
  /** Call before every paid call. Throws when today's money is spent. */
  mayPay(): Promise<void>;
  /** Call after every paid call, also when its answer turns out to be no use. */
  recordUsage(usage: Usage): Promise<void>;
  /** What an earlier try of this job kept before it failed. */
  earlier: ExtractionResult | null;
  /** Saves finished steps, for the next try, and to show if every try fails. */
  keep(partial: ExtractionResult): Promise<void>;
  /** True only when someone on the extractor's videoSenders list has saved this post. */
  mayReadVideo: boolean;
  /** The last result that was made from the video, in case it can't be read again. */
  fromVideo: ExtractionResult | null;
}

export interface Extractor {
  /** Change it when the output would change. Posts are extracted again the next time someone saves them. */
  version: string;
  /** Instagram sender IDs. A post's video is read only if one of these people has saved it. */
  videoSenders?: readonly string[];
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

/** True unless the current extraction was made from everything we now know about the post and may read of it. */
export async function needsExtraction(db: Db, postId: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<boolean> {
  const [row] = await db.select({ have: extractions.contentVersion, want: posts.contentVersion, version: extractions.pipelineVersion, video: extractions.video })
    .from(posts).leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true))).where(eq(posts.id, postId));
  if (!row) return false;
  if (row.have === null || row.have < row.want || row.version !== extractor.version) return true;
  return row.video === 'not_allowed' && mayReadVideo(db, postId, extractor);
}

/**
 * Posts are shared by everyone who saves them, so this asks who saved it now, not who sent it first. A
 * deleted save doesn't count.
 */
async function mayReadVideo(db: Db, postId: string, { videoSenders = [] }: Pick<Extractor, 'videoSenders'>): Promise<boolean> {
  if (!videoSenders.length) return false;
  const [save] = await db.select({ id: saves.id }).from(saves).innerJoin(users, eq(users.id, saves.userId))
    .where(and(eq(saves.postId, postId), isNull(saves.deletedAt), inArray(users.igSenderId, [...videoSenders]))).limit(1);
  return save !== undefined;
}

/** Posts whose video was left alone, and may be read now that someone is on the list. Normally that waits for the next save. */
export async function videosNowAllowed(db: Db, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<string[]> {
  const left = await db.select({ postId: extractions.postId }).from(extractions).where(and(eq(extractions.isCurrent, true), eq(extractions.video, 'not_allowed')));
  const allowed: string[] = [];
  for (const { postId } of left) if (await mayReadVideo(db, postId, extractor)) allowed.push(postId);
  return allowed;
}

/** Posts read by an older version that wrote less down: no recipe, or not what's good to know. Normally they too wait for the next save. */
export async function readForLess(db: Db, { version }: Pick<Extractor, 'version'>): Promise<string[]> {
  const left = await db.select({ postId: extractions.postId }).from(extractions).where(and(
    eq(extractions.isCurrent, true), ne(extractions.pipelineVersion, version), sql`${extractions.data} is not null and ${extractions.data}->'details' is null`));
  return left.map(({ postId }) => postId);
}

/** Answers with the post it was in the end, which is another one when this turned out to be the same page. */
export async function extractPost(db: Db, postId: string, extractor: Extractor, signal: AbortSignal, limits: Limits = NO_LIMITS): Promise<string> {
  // The lock waits for any save that is changing this post right now. That save may have skipped adding
  // a job because this one was still queued, so its change has to be seen here.
  const [post] = await db.select().from(posts).where(eq(posts.id, postId)).for('share');
  if (!post) return postId; // merged into another post, which has its own job
  if (!(await needsExtraction(db, postId, extractor))) return postId;
  if (!(await isSaved(db, postId))) return postId; // before a web page is opened, which nobody pays for

  // After the post: if a creator adds something in between, this result counts as older and the post is read again.
  const [creator] = await db.select({ ...getTableColumns(creatorPosts), username: creatorAccounts.username }).from(creatorPosts)
    .innerJoin(creatorAccounts, eq(creatorAccounts.id, creatorPosts.creatorAccountId)).where(eq(creatorPosts.postId, postId));
  const known = { ...post, caption: wordsOf(post, creator), authorHandle: post.authorHandle ?? creator?.username ?? null };

  const made = { pipelineVersion: extractor.version, contentVersion: post.contentVersion, creatorPostId: creator?.id ?? null };
  const [kept] = await db.select().from(extractions).where(keptFor(postId, made));
  const read = await db.select().from(extractions)
    .where(and(eq(extractions.postId, postId), eq(extractions.video, 'read'), ne(extractions.status, 'pending'))).orderBy(desc(extractions.createdAt));
  const fromVideo = read.filter((e) => e.data).sort((a, b) => worth(b) - worth(a))[0];

  let payer: string | null = null;
  const outcome = await extractor.run(known, {
    signal,
    mayPay: async () => { payer = await whoPays(db, postId, limits); },
    recordUsage: (usage) => recordUsage(db, postId, payer, usage),
    earlier: kept ? asResult(kept) : null,
    fromVideo: fromVideo ? asResult(fromVideo) : null,
    mayReadVideo: await mayReadVideo(db, postId, extractor),
    keep: (partial) => store(db, postId, { status: 'pending', ...made, ...partial }, signal),
  }).catch((err: unknown) => {
    if (err instanceof NotSaved) return null; // saving it again adds a new job
    throw err;
  });
  if (!outcome) return postId;
  const { tryAgain, sameAs, ...result } = outcome;
  signal.throwIfAborted();
  const here = sameAs ? await joinAddress(db, postId, sameAs) : postId;
  await store(db, here, { status: result.error ? 'failed' : 'done', isCurrent: true, ...made, ...(tryAgain && { contentVersion: 0 }), ...result, completedAt: new Date() }, signal);
  // Otherwise the job that waits for tomorrow would read it again, when a result is only worth another try at the next save.
  await db.update(posts).set({ waitsUntil: null }).where(eq(posts.id, here));
  return here;
}

const asResult = ({ category, title, summary, tags, data }: typeof extractions.$inferSelect): ExtractionResult =>
  ({ category: category as Category, title, summary, tags, data: data as object | null });

const keptFor = (postId: string, made: { pipelineVersion: string; contentVersion: number }) =>
  and(eq(extractions.postId, postId), eq(extractions.status, 'pending'), eq(extractions.pipelineVersion, made.pipelineVersion), eq(extractions.contentVersion, made.contentVersion));

/**
 * Adds a row in place of any kept steps. Does nothing if the post was merged into another meanwhile.
 * A failed row never takes over from one that found more. Fails when a creator whose words are in it has disconnected
 * meanwhile. The next try reads the post without them.
 */
async function store(db: Db, postId: string, row: Omit<typeof extractions.$inferInsert, 'id' | 'postId'>, signal?: AbortSignal): Promise<void> {
  await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: posts.id }).from(posts).where(eq(posts.id, postId)).for('update');
    if (!still) return;
    signal?.throwIfAborted(); // after waiting for the lock: the job may have been given up on, and be running again
    await tx.delete(extractions).where(and(eq(extractions.postId, postId), eq(extractions.status, 'pending')));
    const isCurrent = and(eq(extractions.postId, postId), eq(extractions.isCurrent, true));
    const [current] = await tx.select().from(extractions).where(isCurrent);
    const show = row.isCurrent === true && (row.status === 'done' || !current?.data || worth(row) > worth(current));
    if (show) await tx.update(extractions).set({ isCurrent: false }).where(isCurrent);
    await tx.insert(extractions).values({ id: newId(), postId, ...row, isCurrent: show });
  });
}

/** Losing a cost record must not cost the result, which is already paid for. */
async function recordUsage(db: Db, postId: string, userId: string | null, usage: Usage): Promise<void> {
  const row = { id: newId(), ...usage };
  try {
    await db.insert(usageEvents).values({ ...row, postId, userId });
  } catch {
    // Most likely the post was merged into another while Claude was answering, or the person was deleted.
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
  const { category, title, summary, tags, data, video } = kept ?? {};
  const [creator] = await db.select({ id: creatorPosts.id }).from(creatorPosts).where(eq(creatorPosts.postId, postId));
  await store(db, postId, {
    status: 'failed', ...made, creatorPostId: creator?.id ?? null, error, completedAt: new Date(),
    ...(kept && { category, title, summary, tags, data, video, isCurrent: true, contentVersion: 0 }),
  });
}

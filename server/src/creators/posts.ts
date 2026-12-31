/** What a creator sees of their posts: how many people saved each one, and how much Fond knows of it. */
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { creatorPosts, extractions, posts } from '../db/schema.ts';
import type { Category } from '../lib/categories.ts';
import type { PostData } from '../pipeline/postExtractor.ts';
import { detailsOf, type Details } from './details.ts';
import { wordsOf } from './sync.ts';

export interface CreatorPost {
  url: string;
  caption: string | null;
  comments: string[];
  postedAt: Date;
  category: Category;
  title: string | null;
  /** A step, never the number itself: see counts.ts. */
  savedBy: number;
  /** waiting: what they said hasn't been read yet, and won't be before pausedUntil if there is one. */
  waiting: boolean;
  pausedUntil: Date | null;
  /** See detailsOf. Undefined when the post hasn't been read at all. */
  now: Details | null | undefined;
  before: Details | null;
}

/** Those that countSaves() put on the page, by when they were posted. Any order that follows the saves would say more than the steps do. */
export async function postsOf(db: Db, creatorAccountId: string): Promise<CreatorPost[]> {
  const wasRead = sql<boolean>`exists (select 1 from ${extractions} e where e.creator_post_id = ${creatorPosts.id} and e.completed_at is not null)`;
  const rows = await db.select({ from: creatorPosts, post: posts, found: extractions, wasRead }).from(creatorPosts)
    .innerJoin(posts, eq(posts.id, creatorPosts.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    .where(and(eq(creatorPosts.creatorAccountId, creatorAccountId), isNotNull(creatorPosts.savedBy))).orderBy(desc(creatorPosts.postedAt), creatorPosts.id);

  // One post can be saved in two ways that nothing had joined yet. It's one post to them.
  return [...Map.groupBy(rows, (row) => row.from.mediaId)].map(([, same]) => {
    const { from, post, found, wasRead: read } = same.toSorted((a, b) => given(b) - given(a))[0]!;
    return {
      url: from.url, caption: from.caption, comments: from.comments, postedAt: from.postedAt,
      category: (found?.category ?? 'other') as Category, title: found?.title ?? null, savedBy: Math.max(...same.map((row) => row.from.savedBy!)),
      waiting: !read && wordsOf(post, from) !== wordsOf(post, undefined), pausedUntil: post.waitsUntil && post.waitsUntil > new Date() ? post.waitsUntil : null,
      now: found ? detailsOf(found.data as PostData | null) : undefined, before: from.before as Details | null,
    };
  });
}

const given = ({ found }: { found: typeof extractions.$inferSelect | null }): number => (found ? (detailsOf(found.data as PostData | null)?.given ?? 0) : -1);

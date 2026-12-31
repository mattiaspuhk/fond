/** Finds a creator's posts among those people saved, and fills them in with the creator's own words. */
import { and, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { creatorAccounts, creatorPosts, extractions, postKeys, posts, saves } from '../db/schema.ts';
import { shortcodeFrom } from '../instagram/dmReport.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { decrypt } from '../lib/encrypt.ts';
import { reportError } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import { instagramCodeKey, instagramIdKey } from '../lib/postKeys.ts';
import type { PostData } from '../pipeline/postExtractor.ts';
import { tokenRefused } from './accounts.ts';
import { countSaves } from './counts.ts';
import { detailsOf } from './details.ts';
import { TokenRefused, type Instagram, type Media } from './instagram.ts';

type Post = typeof posts.$inferSelect;
type FromCreator = Pick<typeof creatorPosts.$inferSelect, 'caption' | 'comments'>;

/** What the creator says about a post: their caption, or else the one it was shared with, and then their comments. */
export const wordsOf = (post: Pick<Post, 'caption'>, creator: FromCreator | undefined): string | null =>
  [creator?.caption ?? post.caption, ...(creator?.comments ?? [])].filter(Boolean).join('\n\n') || null;

export interface CreatorAccess { instagram: Instagram; encryptionKey: Buffer; isStandIn?: boolean }

export async function syncCreator(db: Db, queue: Pick<JobQueue, 'extractPost'>, { instagram, encryptionKey, isStandIn }: CreatorAccess, accountId: string, signal?: AbortSignal): Promise<void> {
  const [creator] = await db.select().from(creatorAccounts).where(eq(creatorAccounts.id, accountId));
  if (!creator || (creator.tokenExpiresAt && creator.tokenExpiresAt <= new Date())) return;
  const token = decrypt(creator.accessToken, encryptionKey);
  try {
    // Asked every time, because people change their name, and it says which comments are theirs.
    const account = (await instagram.accounts(token)).find((a) => a.id === creator.igAccountId);
    if (!account) throw new TokenRefused('The account is no longer shared with Fond');
    await db.update(creatorAccounts).set({ username: account.username }).where(eq(creatorAccounts.id, accountId));

    for await (const page of instagram.media(token, creator.igAccountId)) {
      for (const { media, matches } of await findSaved(db, page)) {
        signal?.throwIfAborted();
        // Without them the caption still counts. They get another chance tomorrow.
        const comments = await instagram.ownComments(token, media.id, account).catch((err: unknown) => {
          if (err instanceof TokenRefused) throw err;
          reportError(err, { source: 'read comments', creator: accountId });
          return null;
        });
        for (const { postId, matchedBy } of matches) await fillIn(db, queue, accountId, postId, { media, comments, matchedBy }, isStandIn);
      }
    }
    await db.update(creatorAccounts).set({ lastSyncedAt: new Date() }).where(eq(creatorAccounts.id, accountId));
  } catch (err) {
    if (!(err instanceof TokenRefused)) throw err;
    await tokenRefused(db, accountId, creator.accessToken);
  }
}

type MatchedBy = 'shortcode' | 'media_id';

/**
 * Which of these posts someone has saved. Only by the address or Instagram's ID, never by the caption: creators open many
 * posts with the same words, and others copy whole captions. A post can be here twice, once by its address and once by its ID.
 */
async function findSaved(db: Db, page: Media[]): Promise<{ media: Media; matches: { postId: string; matchedBy: MatchedBy }[] }[]> {
  const keyed = page.flatMap((media) => {
    const code = shortcodeFrom(media.url);
    return code ? [{ media, code, keys: [instagramCodeKey(code), instagramIdKey(media.id)] }] : [];
  });
  if (!keyed.length) return [];
  const savers = db.select({ id: saves.id }).from(saves).where(and(eq(saves.postId, posts.id), isNull(saves.deletedAt)));
  const known = await db.select({ key: postKeys.key, postId: postKeys.postId, shortcode: posts.shortcode }).from(postKeys)
    .innerJoin(posts, eq(posts.id, postKeys.postId)).where(and(inArray(postKeys.key, keyed.flatMap((k) => k.keys)), eq(posts.platform, 'instagram'), exists(savers)));
  return keyed.flatMap(({ media, code, keys }) => {
    const matches = new Map<string, MatchedBy>();
    for (const [i, key] of keys.entries()) {
      for (const { postId, shortcode } of known.filter((k) => k.key === key)) {
        if (shortcode && shortcode !== code) continue; // the address says it's another post, whatever the ID says
        if (!matches.has(postId)) matches.set(postId, i === 0 ? 'shortcode' : 'media_id');
      }
    }
    return matches.size ? [{ media, matches: [...matches].map(([postId, matchedBy]) => ({ postId, matchedBy })) }] : [];
  });
}

/** Keeps what the creator says about one post, and has it read again when that's news. */
async function fillIn(db: Db, queue: Pick<JobQueue, 'extractPost'>, creatorAccountId: string, postId: string, { media, comments, matchedBy }: { media: Media; comments: string[] | null; matchedBy: MatchedBy }, isStandIn?: boolean): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const [post] = await tx.select().from(posts).where(eq(posts.id, postId)).for('update');
    if (!post) return;
    const [had] = await tx.select().from(creatorPosts).where(eq(creatorPosts.postId, postId));
    if (had && had.creatorAccountId !== creatorAccountId) return;

    const now = { mediaId: media.id, url: media.url, caption: media.caption, comments: comments ?? had?.comments ?? [], postedAt: media.postedAt, matchedBy };
    if (had) {
      await tx.update(creatorPosts).set(now).where(eq(creatorPosts.id, had.id));
    } else {
      const [current] = await tx.select({ data: extractions.data }).from(extractions).where(and(eq(extractions.postId, postId), eq(extractions.isCurrent, true)));
      const id = newId();
      await tx.insert(creatorPosts).values({ id, creatorAccountId, postId, ...now, before: current ? detailsOf(current.data as PostData | null) : null });
      await countSaves(tx, eq(creatorPosts.id, id), { upToNow: isStandIn });
    }
    if (wordsOf(post, now) === wordsOf(post, had)) return;
    await tx.update(posts).set({ contentVersion: sql`${posts.contentVersion} + 1`, updatedAt: new Date() }).where(eq(posts.id, postId));
    await queue.extractPost(postId, tx);
  });
}

/**
 * Records that someone saved a post: one user, one post, one save, however many times and in
 * whatever way it was shared. Call it inside a transaction.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { mergeCorrections } from '../accounts/corrections.ts';
import type { Share, SharedPost } from '../instagram/shares.ts';
import { newId } from '../lib/ids.ts';
import type { Db } from './client.ts';
import { extractions, postKeys, posts, saves, usageEvents, users } from './schema.ts';

type Post = typeof posts.$inferSelect;

export async function recordShare(tx: Db, share: Share, source: 'ig_dm' | 'share_sheet' | 'import'): Promise<{ userId: string; postId: string }> {
  const userId = await upsertUser(tx, share.senderId);
  const postId = await upsertPost(tx, share.post, share.sentAt);

  await tx.insert(saves).values({ id: newId(), userId, postId, source, savedAt: share.sentAt }).onConflictDoUpdate({
    target: [saves.userId, saves.postId],
    set: { deletedAt: null, savedAt: share.sentAt },
    // Saving again after deleting brings it back. Handling an old message again must not.
    setWhere: lt(saves.deletedAt, share.sentAt),
  });
  return { userId, postId };
}

export async function upsertUser(tx: Db, igSenderId: string): Promise<string> {
  await tx.insert(users).values({ id: newId(), igSenderId }).onConflictDoNothing({ target: users.igSenderId });
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.igSenderId, igSenderId));
  return user!.id;
}

/** Finds the post by any of its keys, or creates it, and adds whatever this share knows that it didn't. */
async function upsertPost(tx: Db, shared: SharedPost, sentAt: Date): Promise<string> {
  // Two people can share the same new post at the same moment. The second waits here for the first.
  for (const key of [...shared.keys].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

  const known = await tx.selectDistinct({ id: postKeys.postId }).from(postKeys).where(inArray(postKeys.key, shared.keys));
  // Fewer than are known when one is being deleted, because nobody else had saved it. Then it starts over.
  const matches = known.length ? await tx.select().from(posts).where(inArray(posts.id, known.map((k) => k.id))).orderBy(posts.firstSeenAt, posts.id).for('update') : [];
  let postId: string;
  if (matches.length === 0) {
    postId = newId();
    await tx.insert(posts).values({
      id: postId, platform: shared.platform, platformPostId: shared.platformPostId, shortcode: shared.shortcode, url: shared.url,
      authorHandle: shared.authorHandle, caption: shared.caption, mediaKind: shared.mediaKind, mediaUrl: shared.mediaUrl,
      mediaUrlAt: shared.mediaUrl ? sentAt : null, firstPayload: shared.payload as object | null, firstSeenAt: sentAt,
    });
  } else {
    const [keep, ...duplicates] = matches;
    postId = keep!.id;
    for (const duplicate of duplicates) await mergePost(tx, postId, duplicate.id);
    await fillIn(tx, keep!, [...duplicates, { ...shared, mediaUrlAt: shared.mediaUrl ? sentAt : null }]);
  }
  await tx.insert(postKeys).values(shared.keys.map((key) => ({ key, postId }))).onConflictDoNothing();
  return postId;
}

type Extra = Pick<Post, 'platformPostId' | 'shortcode' | 'url' | 'authorHandle' | 'caption' | 'mediaKind' | 'mediaUrl' | 'mediaUrlAt'>;

/** Fills gaps without overwriting what's there. Only the expiring media link is replaced by a newer one. */
async function fillIn(tx: Db, post: Post, extras: Extra[]): Promise<void> {
  const next = { ...post };
  for (const e of extras) {
    next.platformPostId ??= e.platformPostId;
    next.shortcode ??= e.shortcode;
    next.url ??= e.url;
    next.authorHandle ??= e.authorHandle;
    next.caption ??= e.caption;
    next.mediaKind ??= e.mediaKind;
    if (e.mediaUrl && (!next.mediaUrlAt || (e.mediaUrlAt && e.mediaUrlAt > next.mediaUrlAt))) {
      next.mediaUrl = e.mediaUrl;
      next.mediaUrlAt = e.mediaUrlAt;
    }
  }
  const gained = (!post.caption && next.caption) || (!post.mediaUrl && next.mediaUrl);
  const { platformPostId, shortcode, url, authorHandle, caption, mediaKind, mediaUrl, mediaUrlAt } = next;
  await tx.update(posts).set({
    platformPostId, shortcode, url, authorHandle, caption, mediaKind, mediaUrl, mediaUrlAt,
    contentVersion: post.contentVersion + (gained ? 1 : 0), updatedAt: new Date(),
  }).where(eq(posts.id, post.id));
}

/** How much a result tells someone. Places or a recipe count most, then anything at all, then whether every step worked. */
export function worth(e: Pick<typeof extractions.$inferInsert, 'status' | 'title' | 'data'> | undefined): number {
  if (!e) return 0;
  const { places, recipe } = (e.data ?? {}) as { places?: unknown[] | null; recipe?: { ingredients: unknown[] } };
  return 1 + (e.title ? 1 : 0) + (e.status === 'done' ? 2 : 0) + (e.data ? 4 : 0) + (places?.length || recipe?.ingredients.length ? 8 : 0);
}

/**
 * Two rows turned out to be the same post: say a pasted link knew only the shortcode and a collection
 * save only the media ID, until a DM share carried both. Everything moves to the older row.
 */
async function mergePost(tx: Db, keepId: string, dropId: string): Promise<void> {
  for (const dup of await tx.select().from(saves).where(eq(saves.postId, dropId))) {
    const [kept] = await tx.select().from(saves).where(and(eq(saves.postId, keepId), eq(saves.userId, dup.userId)));
    if (!kept) {
      await tx.update(saves).set({ postId: keepId }).where(eq(saves.id, dup.id));
      continue;
    }
    const [older, newer] = kept.savedAt <= dup.savedAt ? [kept, dup] : [dup, kept];
    const notes = [...new Set([older.note, newer.note].filter(Boolean))];
    await tx.update(saves).set({
      category: newer.category ?? older.category,
      note: notes.length ? notes.join('\n') : null,
      doneAt: kept.doneAt ?? dup.doneAt,
      confirmedPlace: newer.confirmedPlace ?? older.confirmedPlace,
      savedAt: older.savedAt,
      replyTo: newer.replyTo ?? older.replyTo,
      // Still saved if either was. Otherwise the later deletion counts, so an old message can't undo it.
      deletedAt: kept.deletedAt && dup.deletedAt ? new Date(Math.max(+kept.deletedAt, +dup.deletedAt)) : null,
    }).where(eq(saves.id, kept.id));
    await mergeCorrections(tx, kept.id, dup.id, newer === dup);
    await tx.delete(saves).where(eq(saves.id, dup.id));
  }

  // Show the better of the two results until the joined post has been extracted again. Version 0 asks for that.
  const current = (postId: string) => tx.select().from(extractions).where(and(eq(extractions.postId, postId), eq(extractions.isCurrent, true)));
  const [ours] = await current(keepId);
  const [theirs] = await current(dropId);
  const useTheirs = worth(theirs) > worth(ours);
  await tx.update(extractions).set({ isCurrent: false }).where(eq(extractions.postId, useTheirs ? keepId : dropId));
  await tx.update(extractions).set({ postId: keepId, contentVersion: 0 }).where(eq(extractions.postId, dropId));
  await tx.update(usageEvents).set({ postId: keepId }).where(eq(usageEvents.postId, dropId));
  await tx.update(postKeys).set({ postId: keepId }).where(eq(postKeys.postId, dropId));
  await tx.delete(posts).where(eq(posts.id, dropId));
}

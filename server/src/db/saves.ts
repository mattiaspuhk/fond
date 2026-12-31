/**
 * Records that someone saved a post: one user, one post, one save, however many times and in
 * whatever way it was shared. Call it inside a transaction.
 */
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { mergeCorrections } from '../accounts/corrections.ts';
import type { Share, SharedPost } from '../instagram/shares.ts';
import { newId } from '../lib/ids.ts';
import { identifyLink } from '../lib/postKeys.ts';
import type { Db } from './client.ts';
import { creatorPosts, extractions, postKeys, posts, saves, usageEvents, users } from './schema.ts';

type Post = typeof posts.$inferSelect;

export async function recordShare(tx: Db, share: Share, source: Source): Promise<{ userId: string; postId: string }> {
  const userId = await upsertUser(tx, share.senderId);
  return { userId, postId: (await recordSave(tx, userId, share.post, share.sentAt, source)).postId };
}

type Source = (typeof saves.$inferInsert)['source'];

/** isNew: it wasn't among their saves, or no longer. */
export async function recordSave(tx: Db, userId: string, post: SharedPost, savedAt: Date, source: Source): Promise<{ postId: string; isNew: boolean }> {
  const postId = await upsertPost(tx, post, savedAt);
  const changed = await tx.insert(saves).values({ id: newId(), userId, postId, source, savedAt }).onConflictDoUpdate({
    target: [saves.userId, saves.postId],
    set: { deletedAt: null, savedAt },
    // Saving again after deleting brings it back. Handling an old message again must not.
    setWhere: lt(saves.deletedAt, savedAt),
  }).returning({ id: saves.id });
  return { postId, isNew: changed.length > 0 };
}

/** An old save from someone's export. One they have already stays as it is, also when they deleted it. */
export async function recordImported(tx: Db, userId: string, post: SharedPost, savedAt: Date, authorHandle: string | null): Promise<{ postId: string; isNew: boolean }> {
  const postId = await upsertPost(tx, post, new Date());
  const added = await tx.insert(saves).values({ id: newId(), userId, postId, source: 'import', savedAt, authorHandle }).onConflictDoNothing().returning({ id: saves.id });
  return { postId, isNew: added.length > 0 };
}

/**
 * A web page has another address, and the site prefers it. From now on both are the same post, which may already be
 * there. It gets that address, because the one it was saved with can hold something about whoever saved it.
 */
export async function joinAddress(db: Db, postId: string, address: string): Promise<string> {
  const link = identifyLink(address)!;
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const known = await tx.select({ key: postKeys.key }).from(postKeys).where(eq(postKeys.postId, postId));
    if (!known.length) return postId; // joined with another one meanwhile
    const { key, ...rest } = link;
    const here = await upsertPost(tx, { ...rest, keys: [...new Set([...known.map((k) => k.key), key])], caption: null, mediaUrl: null, payload: null }, new Date());
    await tx.update(posts).set({ url: link.url }).where(eq(posts.id, here));
    return here;
  });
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

/** Makes a save someone else's, or about another post. When there is one like that, the two become one and nothing they did is lost. */
export async function moveSave(tx: Db, dup: typeof saves.$inferSelect, to: { userId: string; postId: string }): Promise<void> {
  const [kept] = await tx.select().from(saves).where(and(eq(saves.postId, to.postId), eq(saves.userId, to.userId))).for('update');
  if (!kept) {
    await tx.update(saves).set(to).where(eq(saves.id, dup.id));
    return;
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
    authorHandle: kept.authorHandle ?? dup.authorHandle,
    // Still saved if either was. Otherwise the later deletion counts, so an old message can't undo it.
    deletedAt: kept.deletedAt && dup.deletedAt ? new Date(Math.max(+kept.deletedAt, +dup.deletedAt)) : null,
  }).where(eq(saves.id, kept.id));
  await mergeCorrections(tx, kept.id, dup.id, newer === dup);
  await tx.delete(saves).where(eq(saves.id, dup.id));
}

/**
 * Two rows turned out to be the same post: say a pasted link knew only the shortcode and a collection
 * save only the media ID, until a DM share carried both. Everything moves to the older row.
 */
async function mergePost(tx: Db, keepId: string, dropId: string): Promise<void> {
  for (const dup of await tx.select().from(saves).where(eq(saves.postId, dropId))) await moveSave(tx, dup, { userId: dup.userId, postId: keepId });

  // Show the better of the two results until the joined post has been extracted again. Version 0 asks for that.
  const current = (postId: string) => tx.select().from(extractions).where(and(eq(extractions.postId, postId), eq(extractions.isCurrent, true)));
  const [ours] = await current(keepId);
  const [theirs] = await current(dropId);
  const useTheirs = worth(theirs) > worth(ours);
  await tx.update(extractions).set({ isCurrent: false }).where(eq(extractions.postId, useTheirs ? keepId : dropId));
  await tx.update(extractions).set({ postId: keepId, contentVersion: 0 }).where(eq(extractions.postId, dropId));
  const fromCreator = async (postId: string) => (await tx.select({ id: creatorPosts.id }).from(creatorPosts).where(eq(creatorPosts.postId, postId)))[0];
  const [kept, dropped] = [await fromCreator(keepId), await fromCreator(dropId)];
  if (dropped && !kept) await tx.update(creatorPosts).set({ postId: keepId }).where(eq(creatorPosts.id, dropped.id));
  if (dropped && kept) await tx.update(extractions).set({ creatorPostId: kept.id }).where(eq(extractions.creatorPostId, dropped.id));
  await tx.update(usageEvents).set({ postId: keepId }).where(eq(usageEvents.postId, dropId));
  await tx.update(postKeys).set({ postId: keepId }).where(eq(postKeys.postId, dropId));
  await tx.delete(posts).where(eq(posts.id, dropId));
}

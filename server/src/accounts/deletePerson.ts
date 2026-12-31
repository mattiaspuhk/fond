/**
 * Deletes someone and everything about them: from the app, from Instagram's settings (Meta's callback) and with pnpm
 * delete:user. What stays is what others saved too, and what reading posts has cost, without a name.
 */
import { arrayContains, asc, desc, eq, inArray, notExists, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { deletions, extractions, imports, inboundMessages, posts, saves, users, webhookEvents } from '../db/schema.ts';
import { peopleIn, withoutMessages } from '../instagram/people.ts';
import { forgetJobs } from '../jobs/queue.ts';
import { decrypt } from '../lib/encrypt.ts';
import { reportError } from '../lib/errors.ts';
import { hashToken, newToken } from '../lib/tokens.ts';

/** An Instagram sender may have messages here without being a user yet. */
export type Who = { userId: string } | { senderId: string };

/** Disconnects Fond from someone's Apple Account. The key opens the token we kept for that. */
export interface AppleAccess { disconnect(refreshToken: string): Promise<void>; encryptionKey: Buffer }

export interface Deleted {
  /** Opens the page that says it's done, /data-deletion/<code>. */
  code: string;
  /** False when we had nothing about them. */
  found: boolean;
  /** Fond is still in their Apple Account, because Apple couldn't be asked. Only they can remove it now. */
  leftAtApple: boolean;
}

export async function deletePerson(db: Db, who: Who, apple: AppleAccess | null): Promise<Deleted> {
  const { postIds, sealedToken, ...done } = await db.transaction((tx) => deleteRows(tx as unknown as Db, who));
  // From here on nothing names them. The daily clean-up finishes the posts if this doesn't.
  await letGoOfPosts(db, postIds).catch((err: unknown) => reportError(err, { source: 'delete posts' }));
  return { ...done, leftAtApple: sealedToken !== null && !(await disconnected(apple, sealedToken)) };
}

async function deleteRows(tx: Db, who: Who): Promise<Omit<Deleted, 'leftAtApple'> & { postIds: string[]; sealedToken: string | null }> {
  const deletedAt = new Date();
  const them = 'userId' in who ? eq(users.id, who.userId) : eq(users.igSenderId, who.senderId);
  const [known] = await tx.select({ igSenderId: users.igSenderId }).from(users).where(them);
  const senderId = 'senderId' in who ? who.senderId : (known?.igSenderId ?? null);
  if (senderId) await tx.execute(sql`select pg_advisory_xact_lock(${lockOf(senderId)})`);
  const [user] = await tx.select().from(users).where(them).for('update');
  if ('userId' in who && (!user || user.igSenderId !== senderId)) throw new Error('The account changed while it was being deleted');

  let postIds: string[] = [];
  if (user) {
    postIds = (await tx.select({ id: saves.postId }).from(saves).where(eq(saves.userId, user.id))).map((save) => save.id);
    await forgetJobs(tx, 'mid', tx.select({ mid: inboundMessages.mid }).from(inboundMessages).where(eq(inboundMessages.userId, user.id)));
    await forgetJobs(tx, 'importId', tx.select({ id: sql`${imports.id}::text` }).from(imports).where(eq(imports.userId, user.id)));
    // Takes the saves, imports, notes, corrections, sessions, agents, link code and records of messages with it.
    await tx.delete(users).where(eq(users.id, user.id));
  }
  const deliveries = senderId ? await takeOut(tx, senderId) : 0;
  const code = newToken(16);
  const found = user !== undefined || deliveries > 0;
  await tx.insert(deletions).values({ code, senderHash: senderId && hashOf(senderId), found, deletedAt });
  return { code, found, postIds, sealedToken: user?.appleRefreshToken ?? null };
}

/** Removes someone's messages from every delivery, and the deliveries that held nothing else. Returns how many had any. */
async function takeOut(tx: Db, senderId: string): Promise<number> {
  const theirs = await tx.select().from(webhookEvents).where(arrayContains(webhookEvents.senderIds, [senderId])).orderBy(asc(webhookEvents.id)).for('update');
  for (const event of theirs) await keepOnly(tx, event.id, withoutMessages(event.payload, (person) => person === senderId));
  return theirs.length;
}

/** The body as it was received and its signature go too: they are about the whole delivery. */
async function keepOnly(tx: Db, eventId: string, payload: unknown): Promise<void> {
  const it = eq(webhookEvents.id, eventId);
  if (payload === null) await tx.delete(webhookEvents).where(it);
  else await tx.update(webhookEvents).set({ payload, rawBody: '', headers: {}, senderIds: peopleIn(payload) }).where(it);
}

/**
 * Locks a delivery to handle it, without what people sent before they were deleted. Someone in it may be being deleted
 * right now: this waits for that, or makes the deletion wait until the delivery is handled. Deliveries from the same
 * person wait for each other too, always in the same order. Null when nothing is left.
 */
export async function takeDelivery(tx: Db, eventId: string): Promise<typeof webhookEvents.$inferSelect | null> {
  const it = eq(webhookEvents.id, eventId);
  const [arrived] = await tx.select({ payload: webhookEvents.payload }).from(webhookEvents).where(it);
  const people = peopleIn(arrived?.payload).sort();
  for (const person of people) await tx.execute(sql`select pg_advisory_xact_lock(${lockOf(person)})`);
  const [event] = await tx.select().from(webhookEvents).where(it).for('update');
  if (!event || event.processedAt || !people.length) return event ?? null;

  const gone = await tx.select().from(deletions).where(inArray(deletions.senderHash, people.map(hashOf)));
  if (!gone.length) return event;
  const payload = withoutMessages(event.payload, (person, at) =>
    gone.some((d) => d.senderHash === hashOf(person) && (at ?? event.receivedAt.getTime()) <= d.deletedAt.getTime()));
  if (payload === event.payload) return event;
  await keepOnly(tx, eventId, payload);
  return payload === null ? null : { ...event, payload };
}

/** Someone who brought in old saves can have thousands. */
const AT_ONCE = 500;

/** Deletes those of these posts that nobody has saved, with what was found in them and the jobs about them. */
export async function letGoOfPosts(db: Db, postIds: string[]): Promise<void> {
  for (let at = 0; at < postIds.length; at += AT_ONCE) {
    const some = postIds.slice(at, at + AT_ONCE);
    const free = await letGo(db, (tx) => tx.select({ id: posts.id }).from(posts).where(inArray(posts.id, some)).for('update', { skipLocked: true }));
    // Those that someone is busy with one at a time, so that this never holds one post while it waits for another.
    for (const id of some.filter((id) => !free.has(id))) await letGo(db, (tx) => tx.select({ id: posts.id }).from(posts).where(eq(posts.id, id)).for('update'));
  }
}

/** Locked first, because someone may be saving one right now. The next question then sees their save. */
async function letGo(db: Db, lock: (tx: Db) => PromiseLike<{ id: string }[]>): Promise<Set<string>> {
  const [locked, gone] = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const ids = (await lock(tx)).map((post) => post.id);
    const saved = new Set((await tx.select({ id: saves.postId }).from(saves).where(inArray(saves.postId, ids))).map((save) => save.id));
    // For debugging only, and it may be a copy of what the deleted person sent.
    await tx.update(posts).set({ firstPayload: null }).where(inArray(posts.id, [...saved]));
    const unsaved = ids.filter((id) => !saved.has(id));
    await tx.delete(extractions).where(inArray(extractions.postId, unsaved));
    await tx.delete(posts).where(inArray(posts.id, unsaved));
    return [ids, unsaved];
  });
  if (gone.length) await forgetJobs(db, 'postId', gone);
  return new Set(locked);
}

/** When this sender was deleted, if that's less than about two days ago. After that nobody knows. */
export async function deletedAt(db: Db, senderId: string): Promise<Date | null> {
  const [last] = await db.select({ at: deletions.deletedAt }).from(deletions).where(eq(deletions.senderHash, hashOf(senderId))).orderBy(desc(deletions.deletedAt)).limit(1);
  return last?.at ?? null;
}

/** Lets in again what they sent before they were deleted. Only for the prototype on one Mac, where they ask for it. */
export async function letBackIn(db: Db, senderId: string): Promise<boolean> {
  return (await db.update(deletions).set({ senderHash: null }).where(eq(deletions.senderHash, hashOf(senderId))).returning({ code: deletions.code })).length > 0;
}

/** Posts that a deletion left behind because it was cut short. Every other post has a save. */
export async function unsavedPosts(db: Db): Promise<string[]> {
  const saved = db.select({ one: sql`1` }).from(saves).where(eq(saves.postId, posts.id));
  return (await db.select({ id: posts.id }).from(posts).where(notExists(saved))).map((post) => post.id);
}

async function disconnected(apple: AppleAccess | null, sealedToken: string): Promise<boolean> {
  if (!apple) return false;
  try {
    await apple.disconnect(decrypt(sealedToken, apple.encryptionKey));
    return true;
  } catch (err) {
    reportError(err, { source: 'disconnect Apple' });
    return false;
  }
}

const hashOf = (senderId: string): string => hashToken(`sender:${senderId}`);
const lockOf = (senderId: string) => sql`hashtextextended(${`sender:${senderId}`}, 0)`;

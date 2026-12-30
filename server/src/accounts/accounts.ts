/**
 * App accounts: who is signed in, and how someone's Instagram and Apple account become one Fond user.
 * Instagram saves come in under a sender. Signing in with Apple makes a second user, until a link code
 * sent to that Instagram chat shows that both are the same person.
 */
import { and, count, eq, gt, isNull, notInArray } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { moveSave } from '../db/saves.ts';
import { agentConnections, apiTokens, imports, linkCodes, saves, sessions, usageEvents, users } from '../db/schema.ts';
import { newId } from '../lib/ids.ts';
import type { MapsApp } from '../lib/mapsLink.ts';
import { hashToken, newToken } from '../lib/tokens.ts';

export const LINK_CODE_MINUTES = 15;

type User = typeof users.$inferSelect;

/** Returns a session token. Only its hash is kept, so this is the one time it can be read. */
export async function signIn(db: Db, { appleSub, appleRefreshToken }: { appleSub: string; appleRefreshToken: string }): Promise<string> {
  return db.transaction(async (tx) => {
    const [user] = await tx.insert(users).values({ id: newId(), appleSub, appleRefreshToken }).onConflictDoUpdate({ target: users.appleSub, set: { appleRefreshToken } }).returning({ id: users.id });
    return newSession(tx as unknown as Db, user!.id);
  });
}

/** Only for someone who has just shown who they are. */
export async function newSession(db: Db, userId: string): Promise<string> {
  const token = newToken(32);
  await db.insert(sessions).values({ tokenHash: hashToken(token), userId });
  return token;
}

/** Whoever has signed in to the app with this Apple Account. */
export async function userWithApple(db: Db, appleSub: string): Promise<User | null> {
  const [user] = await db.select().from(users).where(eq(users.appleSub, appleSub));
  return user ?? null;
}

export async function signedInUser(db: Db, token: string): Promise<User | null> {
  const [row] = await db.select({ user: users }).from(sessions).innerJoin(users, eq(users.id, sessions.userId)).where(eq(sessions.tokenHash, hashToken(token)));
  return row?.user ?? null;
}

export async function signOut(db: Db, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
}

export async function setMapsApp(db: Db, userId: string, mapsApp: MapsApp): Promise<User> {
  const [user] = await db.update(users).set({ mapsApp }).where(eq(users.id, userId)).returning();
  return user!;
}

export async function mapsAppOf(db: Db, userId: string): Promise<MapsApp> {
  const [user] = await db.select({ mapsApp: users.mapsApp }).from(users).where(eq(users.id, userId));
  return user!.mapsApp;
}

export async function countSaves(db: Db, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(saves).where(and(eq(saves.userId, userId), isNull(saves.deletedAt)));
  return row!.n;
}

/** A code to send to this person's Instagram chat. It replaces the one before. */
export async function newLinkCode(db: Db, userId: string): Promise<string> {
  const code = newToken(10);
  const made = { codeHash: hashToken(code), expiresAt: new Date(Date.now() + LINK_CODE_MINUTES * 60_000) };
  await db.insert(linkCodes).values({ userId, ...made }).onConflictDoUpdate({ target: linkCodes.userId, set: made });
  return code;
}

export type LinkRefusal =
  /** No such code, or too old. */
  | 'link_expired'
  /** This Fond account has another Instagram account already. */
  | 'already_linked'
  /** This Instagram account belongs to another Fond account. */
  | 'instagram_taken';

/** Whose Instagram a code is for, so the app can ask before linking it. Changes nothing. */
export async function previewLink(db: Db, me: User, code: string): Promise<User | LinkRefusal> {
  const [row] = await db.select({ user: users }).from(linkCodes).innerJoin(users, eq(users.id, linkCodes.userId)).where(and(eq(linkCodes.codeHash, hashToken(code)), gt(linkCodes.expiresAt, new Date())));
  return row ? (refusal(me, row.user) ?? row.user) : 'link_expired';
}

/**
 * Makes the signed-in Apple account and the code's Instagram account one user. The Instagram one stays, and gets what
 * was saved in the app before this: web pages and old saves. What both have saved becomes one save. A code works for one
 * account only, but that account may send it again, in case the answer got lost.
 */
export async function claimLink(db: Db, myId: string, code: string): Promise<User | LinkRefusal> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const lock = async (id: string) => (await tx.select().from(users).where(eq(users.id, id)).for('update'))[0];
    const me = await lock(myId);
    if (!me) throw new Error('The account changed while it was being linked');
    const found = await previewLink(tx, me, code);
    if (typeof found === 'string' || found.id === me.id) return found;

    const theirs = (await lock(found.id))!;
    const refused = refusal(me, theirs); // again, because someone else may have been linking it
    if (refused) return refused;

    // Nearly all of them at once, and then one by one what both have.
    const both = tx.select({ postId: saves.postId }).from(saves).where(eq(saves.userId, theirs.id));
    await tx.update(saves).set({ userId: theirs.id }).where(and(eq(saves.userId, me.id), notInArray(saves.postId, both)));
    for (const save of await tx.select().from(saves).where(eq(saves.userId, me.id))) await moveSave(tx, save, { userId: theirs.id, postId: save.postId });
    await tx.update(imports).set({ userId: theirs.id }).where(eq(imports.userId, me.id));
    await tx.update(usageEvents).set({ userId: theirs.id }).where(eq(usageEvents.userId, me.id)); // or today's limit would start over
    await tx.update(sessions).set({ userId: theirs.id }).where(eq(sessions.userId, me.id));
    await tx.update(apiTokens).set({ userId: theirs.id }).where(eq(apiTokens.userId, me.id));
    await tx.update(agentConnections).set({ userId: theirs.id }).where(eq(agentConnections.userId, me.id));
    await tx.delete(users).where(eq(users.id, me.id));
    const [linked] = await tx.update(users).set({ appleSub: me.appleSub, appleRefreshToken: me.appleRefreshToken, mapsApp: me.mapsApp }).where(eq(users.id, theirs.id)).returning();
    return linked!;
  });
}

function refusal(me: User, theirs: User): LinkRefusal | null {
  if (me.id === theirs.id) return null;
  if (me.igSenderId) return 'already_linked';
  return theirs.appleSub ? 'instagram_taken' : null;
}

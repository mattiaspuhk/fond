/** Creators who connect their Instagram: signing in, staying signed in, and letting go of everything again. */
import { and, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { worth } from '../db/saves.ts';
import { creatorAccounts, creatorPosts, creatorSessions, extractions, posts } from '../db/schema.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { decrypt, encrypt } from '../lib/encrypt.ts';
import { reportError } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import { hashToken, newToken } from '../lib/tokens.ts';
import { TokenRefused, type Account, type SignedIn } from './instagram.ts';
import { countSaves } from './counts.ts';
import type { CreatorQueue } from './jobs.ts';
import type { CreatorAccess } from './sync.ts';

export type Creator = typeof creatorAccounts.$inferSelect;

const DAY = 86_400_000;
export const SIGN_IN_MINUTES = 10;
export const SESSION_DAYS = 30;
/** Renewed this long before it runs out. */
const RENEW_DAYS = 14;
/** When a creator removes Fond at Meta and Meta's callback doesn't reach us, a token that stopped working is the only sign. */
export const FORGET_DAYS = 30;

/** Starts a sign-in. The answer is both Meta's "state" and what this browser's cookie has to hold when it comes back. */
export async function startSignIn(db: Db): Promise<string> {
  const state = newToken(32);
  await db.insert(creatorSessions).values({ tokenHash: hashToken(state), expiresAt: new Date(Date.now() + SIGN_IN_MINUTES * 60_000) });
  return state;
}

/** True once, and only for a sign-in that this server started less than ten minutes ago. */
export async function finishSignIn(db: Db, state: string): Promise<boolean> {
  const used = await db.delete(creatorSessions).where(and(eq(creatorSessions.tokenHash, hashToken(state)), isNull(creatorSessions.creatorAccountId))).returning();
  return used.length > 0 && used[0]!.expiresAt > new Date();
}

/** Keeps the connection, or renews it when they connect again. Returns the token for their browser. */
export async function connectCreator(db: Db, queue: Pick<CreatorQueue, 'syncCreator'>, { token, expiresAt, metaUserId }: SignedIn, account: Account, encryptionKey: Buffer): Promise<string> {
  const session = newToken(32);
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const now = { metaUserId, username: account.username, accessToken: encrypt(token, encryptionKey), tokenExpiresAt: expiresAt };
    const [creator] = await tx.insert(creatorAccounts).values({ id: newId(), igAccountId: account.id, ...now })
      .onConflictDoUpdate({ target: creatorAccounts.igAccountId, set: now }).returning({ id: creatorAccounts.id });
    await tx.insert(creatorSessions).values({ tokenHash: hashToken(session), creatorAccountId: creator!.id, expiresAt: new Date(Date.now() + SESSION_DAYS * DAY) });
    await queue.syncCreator(creator!.id, tx);
  });
  return session;
}

export async function creatorOf(db: Db, session: string): Promise<Creator | null> {
  const [row] = await db.select({ creator: creatorAccounts }).from(creatorSessions).innerJoin(creatorAccounts, eq(creatorAccounts.id, creatorSessions.creatorAccountId))
    .where(and(eq(creatorSessions.tokenHash, hashToken(session)), gt(creatorSessions.expiresAt, new Date())));
  return row?.creator ?? null;
}

export async function signOut(db: Db, session: string): Promise<void> {
  await db.delete(creatorSessions).where(eq(creatorSessions.tokenHash, hashToken(session)));
}

/**
 * Forgets a creator, and takes back what their posts gained. Meta's Platform Terms count what is derived from its data
 * as its data, and want it deleted when someone leaves (12.l and 3.d). A place that only the creator's comment named
 * is that. What Fond had found without them comes back.
 */
export async function disconnectCreator(db: Db, queue: Pick<JobQueue, 'extractPost'>, accountId: string): Promise<void> {
  await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    // No post can be matched to them from here on, so none is missed below.
    await tx.select({ id: creatorAccounts.id }).from(creatorAccounts).where(eq(creatorAccounts.id, accountId)).for('update');
    const theirs = tx.select({ id: creatorPosts.postId }).from(creatorPosts).where(eq(creatorPosts.creatorAccountId, accountId));
    // Locked first, so that a post that is being read right now can't put anything back. See store() in jobs/extractPost.ts.
    const gained = await tx.select({ id: posts.id }).from(posts).where(inArray(posts.id, theirs)).orderBy(posts.id).for('update');
    await tx.delete(creatorAccounts).where(eq(creatorAccounts.id, accountId)); // with the token, sessions, words and results
    for (const { id } of gained) {
      const left = await tx.select().from(extractions).where(and(eq(extractions.postId, id), isNotNull(extractions.completedAt))).orderBy(desc(extractions.completedAt));
      if (left.some((e) => e.isCurrent)) continue;
      const best = left.filter((e) => e.status === 'done' || e.data).sort((a, b) => worth(b) - worth(a))[0];
      if (best) await tx.update(extractions).set({ isCurrent: true }).where(eq(extractions.id, best.id));
      else await queue.extractPost(id, tx);
    }
  });
}

/** For Meta's callbacks, which name someone by an ID. False when that's nobody who connected. */
export async function forgetCreator(db: Db, queue: Pick<JobQueue, 'extractPost'>, metaId: string): Promise<boolean> {
  const theirs = await db.select({ id: creatorAccounts.id }).from(creatorAccounts).where(or(eq(creatorAccounts.igAccountId, metaId), eq(creatorAccounts.metaUserId, metaId)));
  for (const { id } of theirs) await disconnectCreator(db, queue, id);
  return theirs.length > 0;
}

/** Marks a token that Meta refused as run out, unless they have connected again meanwhile. Their page then asks them to. */
export async function tokenRefused(db: Db, accountId: string, accessToken: string): Promise<void> {
  const works = or(isNull(creatorAccounts.tokenExpiresAt), gt(creatorAccounts.tokenExpiresAt, new Date()));
  await db.update(creatorAccounts).set({ tokenExpiresAt: new Date() }).where(and(eq(creatorAccounts.id, accountId), eq(creatorAccounts.accessToken, accessToken), works));
}

/** Once a day: counts saves, renews tokens that run out soon, looks at everyone's posts, and forgets who has been gone for a month. */
export async function lookAfterCreators(db: Db, queue: CreatorQueue, { instagram, encryptionKey, isStandIn }: CreatorAccess, now = new Date()): Promise<void> {
  const inDays = (days: number) => new Date(now.getTime() + days * DAY);
  const { id, accessToken, tokenExpiresAt } = creatorAccounts;
  for (const gone of await db.select({ id }).from(creatorAccounts).where(lt(tokenExpiresAt, inDays(-FORGET_DAYS)))) await disconnectCreator(db, queue, gone.id);
  // Locked like in disconnectCreator, so that the two wait for each other.
  for (const { id: creatorId } of await db.select({ id }).from(creatorAccounts)) await db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    await tx.select({ id }).from(creatorAccounts).where(eq(id, creatorId)).for('update');
    await countSaves(tx, eq(creatorPosts.creatorAccountId, creatorId), { upToNow: isStandIn });
  });

  for (const creator of await db.select().from(creatorAccounts).where(and(gt(tokenExpiresAt, now), lte(tokenExpiresAt, inDays(RENEW_DAYS))))) {
    try {
      const next = await instagram.renew(decrypt(creator.accessToken, encryptionKey));
      await db.update(creatorAccounts).set({ accessToken: encrypt(next.token, encryptionKey), tokenExpiresAt: next.expiresAt })
        .where(and(eq(id, creator.id), eq(accessToken, creator.accessToken)));
    } catch (err) {
      if (err instanceof TokenRefused) await tokenRefused(db, creator.id, creator.accessToken);
      else reportError(err, { source: 'renew a creator token', creator: creator.id }); // there are 13 more days to try
    }
  }
  for (const creator of await db.select({ id }).from(creatorAccounts).where(or(isNull(tokenExpiresAt), gt(tokenExpiresAt, now)))) await queue.syncCreator(creator.id, db);
}

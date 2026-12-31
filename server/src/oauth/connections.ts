/**
 * The agents someone let in by signing in. Allowing one gives it a code, which it swaps for an access token (an hour)
 * and a refresh token (30 days). Each refresh token works once and brings the next. Seeing a code or a refresh token
 * for the second time means that somebody has a copy, and nobody can say who, so it ends the connection for both.
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, exists, gt, isNotNull, isNull, lt, notExists, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { agentConnections as connections, agentConnectionTokens as tokens } from '../db/schema.ts';
import { newId } from '../lib/ids.ts';
import { hashToken, newToken, safeEqual } from '../lib/tokens.ts';

/** Long enough to paste an address back into a terminal. */
const CODE_MINUTES = 5;
export const ACCESS_SECONDS = 3600;
/** The privacy page says so. */
export const REFRESH_DAYS = 30;
/** They say what they are, so that people and secret scanners recognise one that leaked. */
const PREFIX = { code: 'fond_code_', access: 'fond_oat_', refresh: 'fond_ort_' };

export interface AgentConnection { id: string; name: string; clientId: string; connectedAt: Date; lastUsedAt: Date | null }
export interface AgentTokens { access: string; refresh: string }
/** Null: refused. It never says why, because only an attacker would learn from it. */
type Refusable<T> = Promise<T | null>;

const inFuture = (ms: number) => new Date(Date.now() + ms);

/** They said yes. Returns the code for the agent. */
export async function allowAgent(db: Db, who: { userId: string; clientId: string; clientName: string; redirectUri: string; codeChallenge: string; resource: string }): Promise<string> {
  const code = PREFIX.code + newToken(32);
  await db.insert(connections).values({ id: newId(), ...who, codeHash: hashToken(code), codeExpiresAt: inFuture(CODE_MINUTES * 60_000) });
  return code;
}

/** Whether anyone let this agent in, and it came for its tokens. */
export async function isLetIn(db: Db, clientId: string): Promise<boolean> {
  return (await db.select({ id: connections.id }).from(connections).where(and(eq(connections.clientId, clientId), isNotNull(connections.connectedAt))).limit(1)).length > 0;
}

/** The code for the first tokens. redirectUri and resource may be left out, because the code is tied to them already. */
export async function swapCode(db: Db, sent: { code: string; clientId: string; verifier: string; redirectUri?: string | undefined; resource?: string | undefined }): Refusable<AgentTokens> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const [found] = await tx.select().from(connections).where(eq(connections.codeHash, hashToken(sent.code))).for('update');
    if (!found) return null;
    if (found.connectedAt) return end(tx, found.id);
    const fits = found.codeExpiresAt.getTime() > Date.now() && found.clientId === sent.clientId
      && (sent.redirectUri ?? found.redirectUri) === found.redirectUri && (sent.resource ?? found.resource) === found.resource
      && safeEqual(createHash('sha256').update(sent.verifier).digest('base64url'), found.codeChallenge);
    if (!fits) return null;
    await tx.update(connections).set({ connectedAt: new Date() }).where(eq(connections.id, found.id));
    return newTokens(tx, found.id);
  });
}

export async function swapRefreshToken(db: Db, sent: { token: string; clientId: string; resource?: string | undefined }): Refusable<AgentTokens> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    // The connection first, as in every other place, so that two requests can't wait for each other.
    const [found] = await tx.select({ connection: connections, token: tokens }).from(connections).innerJoin(tokens, eq(tokens.connectionId, connections.id))
      .where(and(eq(tokens.tokenHash, hashToken(sent.token)), eq(tokens.kind, 'refresh'))).for('update');
    if (!found) return null;
    const { connection, token } = found;
    if (token.usedAt) return end(tx, connection.id);
    if (token.expiresAt.getTime() <= Date.now() || connection.clientId !== sent.clientId || (sent.resource ?? connection.resource) !== connection.resource) return null;
    await tx.update(tokens).set({ usedAt: new Date() }).where(eq(tokens.tokenHash, token.tokenHash));
    return newTokens(tx, connection.id);
  });
}

async function newTokens(tx: Db, connectionId: string): Promise<AgentTokens> {
  const [access, refresh] = [PREFIX.access + newToken(32), PREFIX.refresh + newToken(32)];
  await tx.insert(tokens).values([
    { tokenHash: hashToken(access), connectionId, kind: 'access', expiresAt: inFuture(ACCESS_SECONDS * 1000) },
    { tokenHash: hashToken(refresh), connectionId, kind: 'refresh', expiresAt: inFuture(REFRESH_DAYS * 86_400_000) },
  ]);
  return { access, refresh };
}

async function end(tx: Db, id: string): Promise<null> {
  console.warn('[agent sign-in] a code or refresh token came twice, so its connection has ended');
  await tx.delete(connections).where(eq(connections.id, id));
  return null;
}

/** Whose saves an access token opens, at this address only. Notes that it was used. */
export async function useAccessToken(db: Db, token: string, resource: string): Refusable<{ id: string; userId: string }> {
  if (!token.startsWith(PREFIX.access)) return null;
  const [row] = await db.update(connections).set({ lastUsedAt: new Date() }).from(tokens)
    .where(and(eq(tokens.tokenHash, hashToken(token)), eq(tokens.kind, 'access'), gt(tokens.expiresAt, new Date()), eq(tokens.connectionId, connections.id), eq(connections.resource, resource)))
    .returning({ id: connections.id, userId: connections.userId });
  return row ?? null;
}

/** Those that can still get in, newest first. */
export async function listConnections(db: Db, userId: string): Promise<AgentConnection[]> {
  const works = db.select({ one: sql`1` }).from(tokens).where(and(eq(tokens.connectionId, connections.id), isNull(tokens.usedAt), gt(tokens.expiresAt, new Date())));
  const rows = await db.select().from(connections).where(and(eq(connections.userId, userId), isNotNull(connections.connectedAt), exists(works))).orderBy(desc(connections.id));
  return rows.map(({ id, clientId, clientName, connectedAt, lastUsedAt }) => ({ id, name: clientName, clientId, connectedAt: connectedAt!, lastUsedAt }));
}

/** Its tokens stop working at once. False when it isn't theirs, or has ended already. */
export async function disconnect(db: Db, userId: string, id: string): Promise<boolean> {
  return (await db.delete(connections).where(and(eq(connections.id, id), eq(connections.userId, userId))).returning({ id: connections.id })).length > 0;
}

/** The agent itself is done, and hands in one of its tokens. */
export async function giveBack(db: Db, token: string): Promise<void> {
  const [found] = await db.select({ id: tokens.connectionId }).from(tokens).where(eq(tokens.tokenHash, hashToken(token)));
  if (found) await db.delete(connections).where(eq(connections.id, found.id));
}

/**
 * Deletes tokens that ran out, and then connections that nobody can use any more. A used refresh token stays until
 * it would have run out, so that using it again is still noticed.
 */
export async function forgetOldConnections(db: Db, now = new Date()): Promise<void> {
  await db.delete(tokens).where(lt(tokens.expiresAt, now));
  const any = db.select({ one: sql`1` }).from(tokens).where(eq(tokens.connectionId, connections.id));
  await db.delete(connections).where(or(and(isNull(connections.connectedAt), lt(connections.codeExpiresAt, now)), and(isNotNull(connections.connectedAt), notExists(any))));
}

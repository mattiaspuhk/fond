/** The tokens someone gives their own AI agents. An agent that has one can read their saves at /mcp and change nothing. */
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { apiTokens } from '../db/schema.ts';
import { newId } from '../lib/ids.ts';
import { hashToken, newToken } from '../lib/tokens.ts';

/** Says what it is, so that people and secret scanners recognise one that leaked. */
const PREFIX = 'fond_pat_';

export interface ApiToken { id: string; name: string; createdAt: Date; lastUsedAt: Date | null }

const shown = { id: apiTokens.id, name: apiTokens.name, createdAt: apiTokens.createdAt, lastUsedAt: apiTokens.lastUsedAt };

/** Only the hash is kept, so this is the one time the token can be read. */
export async function createApiToken(db: Db, userId: string, name: string): Promise<ApiToken & { token: string }> {
  const token = PREFIX + newToken(32);
  const [row] = await db.insert(apiTokens).values({ id: newId(), userId, name, tokenHash: hashToken(token) }).returning(shown);
  return { ...row!, token };
}

/** Those that still work, newest first. */
export const listApiTokens = (db: Db, userId: string): Promise<ApiToken[]> =>
  db.select(shown).from(apiTokens).where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt))).orderBy(desc(apiTokens.id));

/** False when it isn't theirs. Revoking twice is fine. */
export async function revokeApiToken(db: Db, userId: string, id: string): Promise<boolean> {
  const gone = await db.update(apiTokens).set({ revokedAt: sql`coalesce(${apiTokens.revokedAt}, now())` }).where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId))).returning({ id: apiTokens.id });
  return gone.length > 0;
}

/** Whose token this is, or null when it's unknown or revoked. Notes that it was used. */
export async function useApiToken(db: Db, token: string): Promise<{ id: string; userId: string } | null> {
  if (!token.startsWith(PREFIX)) return null;
  const [row] = await db.update(apiTokens).set({ lastUsedAt: sql`now()` }).where(and(eq(apiTokens.tokenHash, hashToken(token)), isNull(apiTokens.revokedAt))).returning({ id: apiTokens.id, userId: apiTokens.userId });
  return row ?? null;
}

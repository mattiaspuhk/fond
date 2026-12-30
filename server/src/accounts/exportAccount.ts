/** Everything someone sees of their own in the app, for the file they can take with them. */
import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { saves } from '../db/schema.ts';
import { listConnections, type AgentConnection } from '../oauth/connections.ts';
import { listApiTokens, type ApiToken } from './apiTokens.ts';
import { listed, saveRows, type ListedSave } from './savesList.ts';

export async function exportAccount(db: Db, userId: string): Promise<{ saves: ListedSave[]; agents: ApiToken[]; connections: AgentConnection[] }> {
  const rows = await saveRows(db, and(eq(saves.userId, userId), isNull(saves.deletedAt)));
  return { saves: rows.map(listed), agents: await listApiTokens(db, userId), connections: await listConnections(db, userId) };
}

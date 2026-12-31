/** Everything someone sees of their own in the app, for the file they can take with them. */
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { imports, saves } from '../db/schema.ts';
import { listConnections, type AgentConnection } from '../oauth/connections.ts';
import { importColumns, type Import } from './addSaves.ts';
import { listApiTokens, type ApiToken } from './apiTokens.ts';
import { listed, saveRows, type ListedSave } from './savesList.ts';

export async function exportAccount(db: Db, userId: string): Promise<{ saves: ListedSave[]; imports: Import[]; agents: ApiToken[]; connections: AgentConnection[] }> {
  const rows = await saveRows(db, and(eq(saves.userId, userId), isNull(saves.deletedAt)));
  const brought = await db.select(importColumns).from(imports).where(eq(imports.userId, userId)).orderBy(desc(imports.createdAt));
  return { saves: rows.map(listed), imports: brought, agents: await listApiTokens(db, userId), connections: await listConnections(db, userId) };
}

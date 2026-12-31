/** Where someone's own AI agent reads their saves: POST /mcp, in MCP over Streamable HTTP. Each request stands alone. */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { useApiToken } from '../accounts/apiTokens.ts';
import { agentServer } from '../agents/tools.ts';
import type { Db } from '../db/client.ts';
import { reportError } from '../lib/errors.ts';
import { bearer } from './headers.ts';

export const REQUESTS_A_MINUTE = 60;

export function mcpRoutes({ db }: { db: Db }) {
  const app = new Hono();
  const limited = limiter();

  app.all('/mcp', async (c) => {
    c.header('cache-control', 'no-store');
    // Only web pages send one of these, and no page has business here. The MCP specification asks for this check.
    if (/^https?:/i.test(c.req.header('origin') ?? '')) return c.json({ error: 'forbidden' }, 403);
    const agent = await agentOf(db, c);
    if (!agent) {
      c.header('www-authenticate', 'Bearer');
      return c.json({ error: 'unauthorized' }, 401);
    }
    const wait = limited(agent.tokenId);
    if (wait) {
      c.header('retry-after', String(wait));
      return c.json({ error: 'too_many_requests' }, 429);
    }
    // No streams to keep open: what the tools are never changes while the server runs.
    const handler = createMcpHandler(() => agentServer(db, agent.userId), { maxSubscriptions: 0 });
    const answer = await handler.fetch(c.req.raw);
    if (answer.status >= 500) reportError(new Error(`The MCP library answered ${answer.status}`), { route: '/mcp' });
    answer.headers.set('cache-control', 'no-store');
    return answer;
  });
  return app;
}

/** Whose saves a request may read. Piece 10 adds OAuth tokens here. */
async function agentOf(db: Db, c: Context): Promise<{ tokenId: string; userId: string } | null> {
  const token = bearer(c);
  const found = token && (await useApiToken(db, token));
  return found ? { tokenId: found.id, userId: found.userId } : null;
}

/** Counts in memory, so a restart starts over. Answers with the seconds to wait, or 0 when there is room. */
function limiter() {
  const minutes = new Map<string, { count: number; ends: number }>();
  return (id: string): number => {
    const now = Date.now();
    for (const [key, { ends }] of minutes) if (ends <= now) minutes.delete(key);
    const minute = minutes.get(id) ?? { count: 0, ends: now + 60_000 };
    minutes.set(id, { ...minute, count: minute.count + 1 });
    return minute.count < REQUESTS_A_MINUTE ? 0 : Math.ceil((minute.ends - now) / 1000);
  };
}

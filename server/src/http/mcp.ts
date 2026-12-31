/** Where someone's own AI agent reads their saves: POST /mcp, in MCP over Streamable HTTP. Each request stands alone. */
import { createMcpHandler } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { useApiToken } from '../accounts/apiTokens.ts';
import { agentServer } from '../agents/tools.ts';
import type { Db } from '../db/client.ts';
import { reportError } from '../lib/errors.ts';
import { limiter } from '../lib/limiter.ts';
import { useAccessToken } from '../oauth/connections.ts';
import { bearer } from './headers.ts';
import { mcpAddress, signInFirst } from './oauth.ts';

export const REQUESTS_A_MINUTE = 60;

/** publicUrl: with it, an agent without a token is told where to sign in (http/oauth.ts). */
export function mcpRoutes({ db, publicUrl }: { db: Db; publicUrl?: string | undefined }) {
  const app = new Hono();
  const limited = limiter(REQUESTS_A_MINUTE);

  app.all('/mcp', async (c) => {
    c.header('cache-control', 'no-store');
    // Only web pages send one of these, and no page has business here. The MCP specification asks for this check.
    if (/^https?:/i.test(c.req.header('origin') ?? '')) return c.json({ error: 'forbidden' }, 403);
    const agent = await agentOf(db, c, publicUrl);
    if (!agent) {
      c.header('www-authenticate', publicUrl ? signInFirst(publicUrl, bearer(c) !== null) : 'Bearer');
      return c.json({ error: 'unauthorized' }, 401);
    }
    const wait = limited(agent.id);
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

/** Whose saves a request may read. id is the token someone made, or the connection they allowed by signing in. */
async function agentOf(db: Db, c: Context, publicUrl: string | undefined): Promise<{ id: string; userId: string } | null> {
  const token = bearer(c);
  if (!token) return null;
  return (await useApiToken(db, token)) ?? (publicUrl ? useAccessToken(db, token, mcpAddress(publicUrl)) : null);
}

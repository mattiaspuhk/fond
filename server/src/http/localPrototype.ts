/**
 * Signing in without Apple, for Fond on one Mac (pnpm prototype). There are two people: whoever owns the real saves
 * that pnpm prototype:pull copied, and a made-up one with the demo saves.
 * Not in openapi.json: that describes the server the app is built for, which never has these routes.
 */
import { inArray } from 'drizzle-orm';
import { Hono } from 'hono';
import { countSaves, newSession } from '../accounts/accounts.ts';
import type { Db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { isOnThisMac } from '../lib/config.ts';

/** Who the demo saves belong to. Not an ID that Instagram could give anyone. */
export const DEMO_SENDER = 'FAKE_DEMO_SENDER';

export interface LocalPrototypeDeps {
  db: Db;
  /** The user's own Instagram sender ID, once they have picked it. */
  yourSender: string | undefined;
}

/** Their own saves first, because that's what opens when the app doesn't ask for anyone. */
export async function localPeople({ db, yourSender }: LocalPrototypeDeps) {
  const senders = { yours: yourSender, demo: DEMO_SENDER };
  const known = await db.select().from(users).where(inArray(users.igSenderId, Object.values(senders).filter((id) => id !== undefined)));
  return (['yours', 'demo'] as const).flatMap((who) => known.filter((user) => user.igSenderId === senders[who]).map((user) => ({ who, user })));
}

export function localPrototypeRoutes(deps: LocalPrototypeDeps) {
  const { db } = deps;
  const app = new Hono();

  app.use('/local/*', async (c, next) => {
    // A web page can point its own address at this Mac and ask from there. The browser then still sends that address.
    if (!isOnThisMac(c.req.url)) return c.json({ error: 'not_found' }, 404);
    c.header('cache-control', 'no-store');
    return next();
  });
  app.get('/local/people', async (c) => c.json({ people: await Promise.all((await localPeople(deps)).map(async ({ who, user }) => ({ who, save_count: await countSaves(db, user.id) }))) }));
  app.post('/local/session', async (c) => {
    const { who } = (await c.req.json().catch(() => ({}))) as { who?: unknown };
    const person = (await localPeople(deps)).find((p) => who === undefined || p.who === who);
    return person ? c.json({ who: person.who, session_token: await newSession(db, person.user.id) }) : c.json({ error: 'not_found' }, 404);
  });
  return app;
}

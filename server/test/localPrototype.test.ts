import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInRefused } from '../src/accounts/apple.ts';
import { createApp, openApiDocument } from '../src/app.ts';
import type { Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { extractions, posts, saves, users } from '../src/db/schema.ts';
import { DEMO_SENDER } from '../src/http/localPrototype.ts';
import { isLocalPrototype } from '../src/lib/config.ts';
import { newId } from '../src/lib/ids.ts';
import { TEST_KEY, testApp } from './helpers.ts';

describe('the mode', () => {
  const local = 'postgres://fond:fond@localhost:5433/fond_prototype';
  beforeEach(() => {
    for (const name of Object.keys(process.env)) if (name.startsWith('RAILWAY_')) vi.stubEnv(name, undefined);
    vi.stubEnv('DATABASE_URL', local);
    vi.stubEnv('FOND_LOCAL_PROTOTYPE', 'on');
  });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('is off unless asked for', () => {
    expect(isLocalPrototype()).toBe(true);
    vi.stubEnv('FOND_LOCAL_PROTOTYPE', '');
    expect(isLocalPrototype()).toBe(false);
  });

  it.each([
    ['RAILWAY_ENVIRONMENT', 'production'], ['RAILWAY_GIT_COMMIT_SHA', ''], ['NODE_ENV', 'production'],
    ['DATABASE_URL', 'postgres://fond:FAKE_PASSWORD@db.example:5432/railway'], ['DATABASE_URL', 'postgres://fond:FAKE_PASSWORD@localhost.example/railway'], ['FOND_LOCAL_PROTOTYPE', 'off'],
  ])('refuses to start with %s=%s', (name, value) => {
    vi.stubEnv(name, value);
    expect(isLocalPrototype).toThrow(/FOND_LOCAL_PROTOTYPE/);
    try { isLocalPrototype(); } catch (err) { expect(String(err)).not.toContain('FAKE_PASSWORD'); }
  });

  it('does not mind any of that when it is off', () => {
    vi.stubEnv('FOND_LOCAL_PROTOTYPE', undefined);
    vi.stubEnv('RAILWAY_ENVIRONMENT', 'production');
    expect(isLocalPrototype()).toBe(false);
  });
});

describe('signing in on this Mac', () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeEach(async () => { t = await testApp(); });
  afterEach(async () => { await t.close(); });

  const server = (yourSender?: string) => {
    const db = t.db as unknown as Db;
    return createApp({
      store: drizzleStore(db), metaAppSecret: 'x', metaVerifyToken: 'x', shareCaptureToken: 'x', gitCommit: 'x', agents: { db },
      iphoneApp: { db, queue: { extractPost: async () => {}, runImport: async () => {} }, checkSignIn: async () => { throw new SignInRefused('No'); }, disconnectApple: async () => {}, encryptionKey: TEST_KEY, teamId: 'local', bundleId: 'local' },
      localPrototype: { db, yourSender },
    });
  };
  const person = async (igSenderId: string, count: number) => {
    const id = newId();
    await t.db.insert(users).values({ id, igSenderId });
    for (let i = 0; i < count; i++) {
      const postId = newId();
      await t.db.insert(posts).values({ id: postId, platform: 'instagram' });
      await t.db.insert(saves).values({ id: newId(), userId: id, postId, source: 'ig_dm' });
      await t.db.insert(extractions).values({ id: newId(), postId, status: 'done', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1, category: 'recipe' });
    }
  };
  const open = async (app: ReturnType<typeof server>, body?: object) => {
    const res = await app.request('/local/session', { method: 'POST', ...(body && { body: JSON.stringify(body) }) });
    const { who, session_token } = (await res.json()) as { who?: string; session_token?: string };
    const me = session_token && ((await (await app.request('/v1/me', { headers: { authorization: `Bearer ${session_token}` } })).json()) as { save_count: number });
    return { status: res.status, who, saves: me ? me.save_count : undefined };
  };

  it("opens the user's own saves, and the demo ones when asked", async () => {
    await person(DEMO_SENDER, 3);
    await person('FAKE_ME', 1);
    await person('FAKE_SOMEONE_ELSE', 5);
    const app = server('FAKE_ME');
    expect(await (await app.request('/local/people')).json()).toEqual({ people: [{ who: 'yours', save_count: 1 }, { who: 'demo', save_count: 3 }] });
    expect(await open(app)).toEqual({ status: 200, who: 'yours', saves: 1 });
    expect(await open(app, { who: 'demo' })).toEqual({ status: 200, who: 'demo', saves: 3 });
    expect(await open(app, { who: 'FAKE_SOMEONE_ELSE' })).toMatchObject({ status: 404 });
  });

  it('opens the demo saves until the user has picked who they are', async () => {
    await person(DEMO_SENDER, 2);
    await person('FAKE_ME', 1);
    expect(await open(server())).toEqual({ status: 200, who: 'demo', saves: 2 });
    expect(await open(server(), { who: 'yours' })).toMatchObject({ status: 404 });
  });

  it('lets an agent read the saves that are open, and nobody else\'s', async () => {
    await person(DEMO_SENDER, 3);
    await person('FAKE_ME', 1);
    const app = server('FAKE_ME');
    const readByAgent = async (who: string) => {
      const { session_token } = (await (await app.request('/local/session', { method: 'POST', body: JSON.stringify({ who }) })).json()) as { session_token: string };
      const post = async (path: string, token: string, body: object) =>
        (await app.request(`http://localhost:8801${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) })).text();
      const { token } = JSON.parse(await post('/v1/agent-tokens', session_token, { name: 'FAKE agent' })) as { token: string };
      const answer = await post('/mcp', token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_saves', arguments: {} } });
      return (JSON.parse(/^data: (.*)$/m.exec(answer)![1]!) as { result: { structuredContent: { results: unknown[] } } }).result.structuredContent.results.length;
    };
    expect([await readByAgent('demo'), await readByAgent('yours')]).toEqual([3, 1]);
  });

  it('says so when there is nobody yet', async () => {
    expect(await open(server('FAKE_ME'))).toMatchObject({ status: 404 });
  });

  it('answers this Mac only', async () => {
    await person(DEMO_SENDER, 1);
    for (const path of ['/local/people', '/local/session']) expect((await server().request(`http://evil.example${path}`, { method: path.endsWith('session') ? 'POST' : 'GET' })).status).toBe(404);
  });

  it('still refuses Apple, and requests without a session', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const body = JSON.stringify({ identity_token: 'x', authorization_code: 'x', nonce: 'FAKE_NONCE_0123456789' });
    expect((await server().request('/v1/auth/apple', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(401);
    expect((await server().request('/v1/me')).status).toBe(401);
  });

  it('is not there without the mode, and never in openapi.json', async () => {
    expect((await t.app.request('/local/people')).status).toBe(404);
    expect((await t.app.request('/local/session', { method: 'POST' })).status).toBe(404);
    expect(JSON.stringify(openApiDocument(server()))).not.toContain('/local/');
  });
});

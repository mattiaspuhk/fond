/** Letting an AI agent in by signing in. No network: every agent, its site and Apple are made up. */
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { inspect } from 'node:util';
import { auth, Client, StreamableHTTPClientTransport, type OAuthClientProvider } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimLink, newLinkCode, newSession, signedInUser, signIn } from '../src/accounts/accounts.ts';
import { createApiToken } from '../src/accounts/apiTokens.ts';
import { SignInRefused, type AppleOnTheWeb } from '../src/accounts/apple.ts';
import type { Db } from '../src/db/client.ts';
import { agentConnections, agentConnectionTokens, extractions, posts, saves, users } from '../src/db/schema.ts';
import { DEMO_SENDER } from '../src/http/localPrototype.ts';
import { cleanUp } from '../src/jobs/cleanUp.ts';
import { CLEAN_UP } from '../src/jobs/queue.ts';
import { newId } from '../src/lib/ids.ts';
import { clientFinder, UnknownClient } from '../src/oauth/clients.ts';
import { isLetIn, swapRefreshToken } from '../src/oauth/connections.ts';
import type { Get } from '../src/web/fetchPage.ts';
import { testApp, testServer } from './helpers.ts';

const LOCAL = 'http://localhost:8806', LIVE = 'https://fond.test';
const TERMINAL = 'https://agent.fakecorp.com/terminal', WEBSITE = 'https://agent.fakecorp.com/website', EVIL = 'https://evil.fakesite.com/client';
const BACK = 'http://localhost:51234/callback', WEB_BACK = 'https://agent.fakecorp.com/callback?from=fond';
const VERIFIER = 'FAKE-verifier-0123456789-0123456789-0123456789', s256 = (text: string) => createHash('sha256').update(text).digest('base64url');

type Reply = { status?: number; headers?: Record<string, string>; body?: unknown };
/** A made-up internet with the agents' documents. */
function internet(more: Record<string, Reply> = {}) {
  const doc = (client_id: string, client_name: string, redirect_uris: string[]) => ({ body: { client_id, client_name, redirect_uris, token_endpoint_auth_method: 'none' } });
  const sites: Record<string, Reply> = {
    [TERMINAL]: doc(TERMINAL, 'Fake Terminal', ['http://localhost/callback', 'http://127.0.0.1/callback']),
    [WEBSITE]: doc(WEBSITE, 'Fake Website', [WEB_BACK]),
    [EVIL]: doc(EVIL, 'Fake Terminal', ['https://evil.fakesite.com/steal', 'http://localhost/callback']),
    ...more,
  };
  const seen: string[] = [];
  const get: Get = async (url) => {
    seen.push(url);
    const { status = 200, headers = {}, body = '' } = sites[url] ?? { status: 404 };
    return { status, headers: { 'content-type': 'application/json', ...headers }, body: Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]) };
  };
  return { sites, seen, find: clientFinder((id) => isLetIn(db, id), get) };
}

let t: Awaited<ReturnType<typeof testApp>>, db: Db, at: string, net: ReturnType<typeof internet>;
const close = async () => { if (t && !t.client.closed) await t.close(); };
const start = async (publicUrl: string, options: Parameters<typeof testApp>[0] = {}) => {
  await close();
  net = internet();
  t = await testApp({ publicUrl, findClient: (id, address) => net.find(id, address), checkSignIn: async () => { throw new SignInRefused('No'); }, ...options });
  [db, at] = [t.db as unknown as Db, publicUrl];
};
beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(async () => { vi.restoreAllMocks(); vi.useRealTimers(); await close(); });

/** Someone with this many saves. */
const person = async (igSenderId: string, count = 0, more: Partial<typeof users.$inferInsert> = {}) => {
  const id = newId();
  await t.db.insert(users).values({ id, igSenderId, ...more });
  for (let i = 0; i < count; i++) {
    const postId = newId();
    await t.db.insert(posts).values({ id: postId, platform: 'instagram' });
    await t.db.insert(saves).values({ id: newId(), userId: id, postId, source: 'ig_dm' });
    await t.db.insert(extractions).values({ id: newId(), postId, status: 'done', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1, category: 'recipe', title: `${igSenderId} ${i}` });
  }
  return id;
};
/** The local prototype, with the demo saves (2) and the user's own (1). */
const onThisMac = async () => {
  await start(LOCAL, { yourSender: 'FAKE_ME' });
  return { demo: await person(DEMO_SENDER, 2), me: await person('FAKE_ME', 1) };
};

type Params = Record<string, string | undefined>;
const query = (over: Params = {}) => new URLSearchParams(Object.entries({
  response_type: 'code', client_id: TERMINAL, redirect_uri: BACK, code_challenge: s256(VERIFIER), code_challenge_method: 'S256', state: 'FAKE state&1', resource: `${at}/mcp`, scope: 'saves:read', ...over,
}).filter((entry): entry is [string, string] => entry[1] !== undefined)).toString();
/** Railway's proxy says where a request is from. */
const from = (address: string) => ({ 'x-real-ip': address });
const madeUp = (i: number) => ({ client_id: `https://agent.fakecorp.com/made-up/${i}` });
const page = (over?: Params, headers = {}) => t.app.request(`${at}/oauth/authorize?${query(over)}`, { headers });
const answer = (body: Params, over?: Params, headers: Params = {}) => t.app.request(`${at}/oauth/authorize?${query(over)}`, {
  method: 'POST', headers: Object.fromEntries(Object.entries({ origin: at, 'content-type': 'application/x-www-form-urlencoded', ...headers }).filter(([, v]) => v !== undefined)) as Record<string, string>, body: new URLSearchParams(body as Record<string, string>),
});
const sentBack = (res: Response) => {
  expect(res.status).toBe(303);
  return new URL(res.headers.get('location')!);
};
const codeFor = async (over?: Params, who = 'demo') => sentBack(await answer({ answer: 'allow', who }, over)).searchParams.get('code')!;

const post = (path: string, body: Params | string) => t.app.request(`${at}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: typeof body === 'string' ? body : new URLSearchParams(Object.entries(body).filter((e): e is [string, string] => e[1] !== undefined)),
});
const swap = (code: string, over: Params = {}) => post('/oauth/token', { grant_type: 'authorization_code', code, client_id: TERMINAL, redirect_uri: BACK, code_verifier: VERIFIER, resource: `${at}/mcp`, ...over });
const refresh = (token: string, over: Params = {}) => post('/oauth/token', { grant_type: 'refresh_token', refresh_token: token, client_id: TERMINAL, resource: `${at}/mcp`, ...over });
type Tokens = { access_token: string; refresh_token: string };
const tokensFrom = async (res: Response) => {
  expect(res.status).toBe(200);
  return (await res.json()) as Tokens;
};
const connect = async (over?: Params, who?: string) => tokensFrom(await swap(await codeFor(over, who), over && { client_id: over.client_id ?? TERMINAL, redirect_uri: over.redirect_uri ?? BACK }));
const refused = async (res: Response) => [res.status, await res.json()];
const NO = [400, { error: 'invalid_grant' }];

const read = (token?: string) => t.app.request(`${at}/mcp`, {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token && { authorization: `Bearer ${token}` }) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_saves', arguments: {} } }),
});
const works = async (token: string) => (await read(token)).status === 200;
const found = async (token: string) => (JSON.parse(/^data: (.*)$/m.exec(await (await read(token)).text())![1]!) as { result: { structuredContent: { results: unknown[] } } }).result.structuredContent;
const howMany = async (token: string) => (await found(token)).results.length;

describe('finding out how to sign in', () => {
  it('starts at the 401 of /mcp', async () => {
    await onThisMac();
    const res = await read();
    expect([res.status, res.headers.get('www-authenticate')]).toEqual([401, `Bearer resource_metadata="${LOCAL}/.well-known/oauth-protected-resource/mcp", scope="saves:read"`]);
    expect((await read('fond_oat_FAKE')).headers.get('www-authenticate')).toContain('error="invalid_token"');

    const get = async (path: string) => (await t.app.request(`${LOCAL}${path}`)).json();
    const about = await get('/.well-known/oauth-protected-resource/mcp');
    expect(about).toMatchObject({ resource: `${LOCAL}/mcp`, authorization_servers: [LOCAL], scopes_supported: ['saves:read'] });
    expect(await get('/.well-known/oauth-protected-resource')).toEqual(about);
    expect(await get('/.well-known/oauth-authorization-server')).toMatchObject({
      issuer: LOCAL, authorization_endpoint: `${LOCAL}/oauth/authorize`, token_endpoint: `${LOCAL}/oauth/token`, code_challenge_methods_supported: ['S256'], response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['none'], client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true,
    });
  });

  it('is off without a public address', async () => {
    await start(LIVE, { publicUrl: undefined });
    expect((await read()).headers.get('www-authenticate')).toBe('Bearer');
    for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource', '/oauth/authorize']) expect((await t.app.request(LIVE + path)).status).toBe(404);
  });

  it('works from start to end for the official MCP client, which knows only the address of /mcp', async () => {
    await onThisMac();
    let kept: Tokens | undefined, known: { client_id: string } | undefined, verifier = '', leaveFor: URL | undefined;
    const provider: OAuthClientProvider = {
      redirectUrl: BACK, clientMetadataUrl: TERMINAL, clientMetadata: { client_name: 'x', redirect_uris: [BACK] },
      state: () => 'FAKE_STATE', clientInformation: () => known, saveClientInformation: (client) => { known = client; },
      tokens: () => kept as never, saveTokens: (tokens) => { kept = tokens as never; },
      redirectToAuthorization: (url) => { leaveFor = url; }, saveCodeVerifier: (v) => { verifier = v; }, codeVerifier: () => verifier,
    };
    const fetchFn = async (url: string | URL, init?: RequestInit) => t.app.request(String(url), init);
    expect(await auth(provider, { serverUrl: `${LOCAL}/mcp`, fetchFn })).toBe('REDIRECT');
    const back = sentBack(await t.app.request(leaveFor!.toString(), { method: 'POST', headers: { origin: LOCAL, 'content-type': 'application/x-www-form-urlencoded' }, body: 'answer=allow&who=demo' }));
    expect([back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual(['FAKE_STATE', LOCAL]);
    expect(await auth(provider, { serverUrl: `${LOCAL}/mcp`, fetchFn, authorizationCode: back.searchParams.get('code')!, iss: LOCAL } as never)).toBe('AUTHORIZED');

    const client = new Client({ name: 'FAKE agent', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${LOCAL}/mcp`), { authProvider: provider, fetch: fetchFn }));
    const { structuredContent } = await client.callTool({ name: 'search_saves', arguments: {} });
    expect((structuredContent as { results: unknown[] }).results).toHaveLength(2);
    await client.close();
  });
});

describe('the consent page', () => {
  beforeEach(async () => { await onThisMac(); });

  it('says who asks, where that comes from, and what it may read', async () => {
    const html = await (await page()).text();
    for (const words of ['Let agent.fakecorp.com read your saves?', 'It calls itself “Fake Terminal”', 'your own notes', 'change or delete anything', 'a program on this computer (localhost)', 'Your saves (1)', 'Demo saves (2)', 'Allow', "Don't allow"]) expect(html).toContain(words);
    expect(html).not.toContain('<script');
    expect(await (await page({ client_id: WEBSITE, redirect_uri: WEB_BACK })).text()).toContain('The answer goes to agent.fakecorp.com.');
  });

  it('shows what an agent calls itself as text, on one line', async () => {
    net.sites[TERMINAL]!.body = { client_id: TERMINAL, client_name: ' <img src=x onerror=alert(1)>\n\u202eedualC\u200b"&', redirect_uris: ['http://localhost/callback', 'https://elsewhere.fakesite.com/x'] };
    const html = await (await page()).text();
    expect(html).not.toContain('<img');
    expect(html).toContain('“&#60;img src=x onerror=alert(1)&#62; edualC &#34;&#38;”');
    expect(await (await page({ redirect_uri: 'https://elsewhere.fakesite.com/x' })).text()).toContain('another site: <strong>elsewhere.fakesite.com</strong>');
  });

  it('can not be put inside another page, runs no scripts and is not kept', async () => {
    for (const res of [await page(), await page({ client_id: 'x' }), await answer({ answer: 'allow' }, {}, { origin: undefined })]) {
      const headers = Object.fromEntries(res.headers);
      expect(headers['content-security-policy']).toMatch(/default-src 'none'.*frame-ancestors 'none'/);
      expect(headers).toMatchObject({ 'x-frame-options': 'DENY', 'cache-control': 'no-store', 'referrer-policy': 'same-origin' });
      // An agent that opened this in a pop-up is told how it went by that pop-up, which "same-origin" would cut off from it.
      expect(headers['cross-origin-opener-policy']).toBe('unsafe-none');
      const style = /<style>([\s\S]*)<\/style>/.exec(await res.text())![1]!;
      expect(headers['content-security-policy']).toContain(`'sha256-${createHash('sha256').update(style).digest('base64')}'`);
    }
  });

  it("takes an answer only from itself, not from another site's form", async () => {
    for (const origin of ['https://evil.fakesite.com', 'null', undefined, 'http://localhost:9999', 'http://127.0.0.1:8806']) {
      for (const say of ['allow', 'deny']) {
        const res = await answer({ answer: say, who: 'demo' }, {}, { origin });
        expect([origin, res.status, res.headers.get('location')]).toEqual([origin, 403, null]);
      }
    }
    expect(await t.db.select().from(agentConnections)).toEqual([]);
  });

  it('on this Mac, answers this Mac only', async () => {
    for (const path of ['authorize', 'token', 'revoke']) expect((await t.app.request(`http://evil.fakesite.com:8806/oauth/${path}?${query()}`, { method: path === 'authorize' ? 'GET' : 'POST' })).status).toBe(404);
  });

  it('"Don\'t allow" tells the agent so, and lets nobody in', async () => {
    const back = sentBack(await answer({ answer: 'deny' }));
    expect(back.origin + back.pathname).toBe('http://localhost:51234/callback');
    expect(Object.fromEntries(back.searchParams)).toEqual({ error: 'access_denied', state: 'FAKE state&1', iss: LOCAL });
    expect(await t.db.select().from(agentConnections)).toEqual([]);
  });

  it('"Allow" sends a code back, next to what was in the address already', async () => {
    const back = sentBack(await answer({ answer: 'allow', who: 'yours' }, { client_id: WEBSITE, redirect_uri: WEB_BACK }));
    expect(Object.fromEntries(back.searchParams)).toEqual({ from: 'fond', code: expect.stringMatching(/^fond_code_[0-9a-f]{64}$/), state: 'FAKE state&1', iss: LOCAL });
    expect(sentBack(await answer({ answer: 'allow', who: 'yours' }, { state: undefined })).searchParams.has('state')).toBe(false);
  });

  it('opens the saves they chose, and only those', async () => {
    expect([await howMany((await connect({}, 'demo')).access_token), await howMany((await connect({}, 'yours')).access_token)]).toEqual([2, 1]);
    for (const who of ['', 'me', 'FAKE_ME', undefined]) {
      const res = await answer({ answer: 'allow', ...(who !== undefined && { who }) });
      expect([res.status, res.headers.get('location')]).toEqual([200, null]); // the page again
    }
  });

  // Never by sending someone to the agent's address: anyone can register one.
  it.each<[string, Params, string]>([
    ['another redirect address', { redirect_uri: 'https://evil.fakesite.com/steal' }, 'redirect_uri is not one from'],
    ['a longer one', { redirect_uri: 'http://localhost:51234/callback/x' }, 'redirect_uri'], ['one with something added', { redirect_uri: 'http://localhost:51234/callback?x=1' }, 'redirect_uri'],
    ['one that only starts like it', { redirect_uri: 'http://localhost:51234@evil.fakesite.com/callback' }, 'redirect_uri'], ['another host', { redirect_uri: 'http://localhost.evil.fakesite.com/callback' }, 'redirect_uri'],
    ['https instead', { redirect_uri: 'https://localhost:51234/callback' }, 'redirect_uri'], ['a script', { redirect_uri: 'javascript:alert(1)' }, 'redirect_uri'], ['a fragment', { redirect_uri: `${BACK}#x` }, 'redirect_uri'],
    ['a port where none may differ', { client_id: WEBSITE, redirect_uri: 'https://agent.fakecorp.com:8443/callback?from=fond' }, 'redirect_uri'],
    ['no redirect address', { redirect_uri: undefined }, 'needed'], ['no client', { client_id: undefined }, 'needed'],
    ['a token for another server', { resource: 'https://other.fakesite.com/mcp' }, 'resource'], ['no server named', { resource: undefined }, 'resource'], ['nearly this server', { resource: `${LOCAL}/mcp/` }, 'resource'],
    ['no PKCE', { code_challenge: undefined, code_challenge_method: undefined }, 'PKCE'], ['plain PKCE', { code_challenge: VERIFIER, code_challenge_method: 'plain' }, 'PKCE'], ['PKCE that says nothing about how', { code_challenge_method: undefined }, 'PKCE'], ['a short challenge', { code_challenge: 'x' }, 'PKCE'],
    ['a token straight away', { response_type: 'token' }, 'response_type'], ['a request that is too long', { state: 'x'.repeat(2000) }, 'too long'],
  ])('refuses %s, on its own page', async (_what, over, why) => {
    for (const res of [await page(over), await answer({ answer: 'allow', who: 'demo' }, over), await answer({ answer: 'deny' }, over)]) {
      expect([res.status, res.headers.get('location')]).toEqual([400, null]);
      expect(await res.text()).toContain(why);
    }
    expect(await t.db.select().from(agentConnections)).toEqual([]);
  });

  it('refuses a request that says something twice', async () => {
    const res = await t.app.request(`${at}/oauth/authorize?${query()}&redirect_uri=${encodeURIComponent('https://evil.fakesite.com/steal')}`);
    expect([res.status, await res.text()]).toEqual([400, expect.stringContaining('repeats something')]);
  });

  it('says so when there are no saves on this Mac yet', async () => {
    await start(LOCAL, { yourSender: 'FAKE_ME' });
    const html = await (await page()).text();
    expect(html).toContain('There are no saves on this Mac yet');
    expect(html).not.toContain('value="allow"');
  });
});

describe('who the agent is', () => {
  const why = (id: string, find = net.find) => find(id, 'unknown').then(() => 'known', (err: unknown) => (err instanceof UnknownClient ? err.message : `not an UnknownClient: ${String(err)}`));
  const nobody = async () => false;
  const about = (over: object) => ({ body: { client_id: TERMINAL, client_name: 'Fake Terminal', redirect_uris: [BACK], ...over } });
  beforeEach(async () => { await start(LIVE); });

  it.each([
    'http://agent.fakecorp.com/terminal', 'https://localhost/client', 'https://127.0.0.1/client', 'https://10.0.0.1/client', 'https://[::1]/client', 'https://169.254.169.254/latest/meta-data', 'https://2130706433/client', 'https://db.railway.internal/client', 'https://printer.local/client',
    'https://agent.fakecorp.com:8443/client', 'https://agent.fakecorp.com', 'https://agent.fakecorp.com/', 'https://a:b@agent.fakecorp.com/client', 'https://agent.fakecorp.com/x/../client', 'https://AGENT.fakecorp.com/client', 'https://agent.fakecorp.com/client#x', 'https://www.instagram.com/client',
    'file:///etc/passwd', 'some-id', '', `https://agent.fakecorp.com/${'x'.repeat(500)}`,
  ])('never asks %s', async (id) => {
    expect(await why(id)).toContain('https address');
    expect(net.seen).toEqual([]);
  });

  it('refuses a public name that leads into a network, when it connects', async () => {
    const { publicOnly } = await import('../src/lib/fetchPolicy.ts');
    const inside: Get = (_url, _headers, _signal) => new Promise((_resolve, reject) => publicOnly(async () => [{ address: '10.0.0.1', family: 4 }])('agent.fakecorp.com', { all: true }, (err) => reject(err)));
    expect(await why(TERMINAL, clientFinder(nobody, inside))).toBe('the client metadata document is not at a public address');
  });

  it.each<[string, Reply, string]>([
    ['a redirect, wherever it leads', { status: 302, headers: { location: 'https://10.0.0.1/client' } }, 'answered 302'], ['nothing there', { status: 404 }, 'answered 404'],
    ['a web page', { headers: { 'content-type': 'text/html' }, body: '<html>' }, 'not JSON'], ['broken JSON', { body: '{"client_id":' }, 'not JSON'], ['something else', { body: [] }, 'needs a client_id'],
    ['more than 64 KB', about({ note: 'x'.repeat(65 * 1024) }), 'too big'], ["another client's document", about({ client_id: WEBSITE }), 'for another client_id'],
    ['no name', about({ client_name: undefined }), 'needs a client_id'], ['no address to go back to', about({ redirect_uris: [] }), 'needs a client_id'], ['only addresses that nobody may use', about({ redirect_uris: ['http://agent.fakecorp.com/x', 'fakeapp://x', 'https://a:b@x.com/', 'x'] }), 'redirect_uris have to be https'],
    ['a secret', about({ client_secret: 'x' }), 'no client_secret'], ['a promise we can not check', about({ token_endpoint_auth_method: 'private_key_jwt' }), 'auth_method none'],
  ])('refuses %s', async (_what, reply, message) => {
    net.sites[TERMINAL] = reply;
    expect(await why(TERMINAL)).toContain(message);
    expect(net.seen).toEqual([TERMINAL]);
    const res = await page();
    expect([res.status, res.headers.get('location')]).toEqual([400, null]);
  });

  it('gives up on a site that says nothing for 5 seconds, or breaks off', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());
    expect(await why(TERMINAL, clientFinder(nobody, async (_url, _headers, signal) => { signal.throwIfAborted(); throw new Error('unreachable'); }))).toContain('took too long');
    expect(timeout).toHaveBeenCalledWith(5000);
    timeout.mockRestore();
    const broken = new Readable({ read() { this.destroy(new Error('reset by agent.fakecorp.com')); } });
    expect(await why(TERMINAL, clientFinder(nobody, async () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: broken })))).toBe('the client metadata document could not be read');
  });

  it('remembers a document as long as it allows, at least a minute and at most a day, and never a failure', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const asked = async (cacheControl: string | undefined, seconds: number) => {
      net = internet();
      net.sites[TERMINAL]!.headers = cacheControl === undefined ? {} : { 'cache-control': cacheControl };
      await net.find(TERMINAL, 'unknown');
      vi.advanceTimersByTime(seconds * 1000);
      await net.find(TERMINAL, 'unknown');
      return net.seen.length;
    };
    expect([await asked('public, max-age=300', 299), await asked('public, max-age=300', 301), await asked(undefined, 3599), await asked(undefined, 3601), await asked('max-age=99999999', 86_401), await asked('no-store', 59), await asked('no-store', 61), await asked('max-age=0', 59)]).toEqual([1, 2, 1, 2, 2, 1, 2, 1]);
    net.sites[EVIL] = { status: 500 };
    expect([await why(EVIL), await why(EVIL), net.seen.filter((url) => url === EVIL).length]).toEqual([expect.stringContaining('500'), expect.stringContaining('500'), 2]);
  });

  it('gives up on new ones for a minute when there are too many from everywhere', async () => {
    const flood = async (i: number) => (await page(madeUp(i), from(`203.0.113.${i % 250}`))).status;
    for (let i = 0; i < 300; i++) expect(await flood(i)).toBe(400);
    const res = await page({}, from('198.51.100.7'));
    expect([res.status, res.headers.get('location'), net.seen.length]).toEqual([429, null, 300]);
    expect(await res.text()).toContain('Wait a minute');
  });
});

describe('a stranger who asks for made-up agents', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  const hour = () => vi.advanceTimersByTime(3_601_000);
  /** Everything one address can ask for in a minute, and more. */
  const flood = async (headers: (i: number) => Record<string, string>, times = 100) => {
    for (let i = 0; i < times; i++) await page(madeUp(i), headers(i));
  };

  it('keeps out nobody at another address', async () => {
    await start(LIVE);
    await flood(() => from('203.0.113.9'));
    expect((await page({}, from('198.51.100.7'))).status).toBe(200);
    expect((await page({ client_id: WEBSITE, redirect_uri: WEB_BACK }, from('203.0.113.9'))).status).toBe(429);
    expect(net.seen).toHaveLength(21);
  });

  it.each<[string, (i: number) => Record<string, string>]>([
    ['headers that anyone can make up', (i) => ({ ...from('203.0.113.9'), 'x-forwarded-for': `198.51.100.${i}`, 'cf-connecting-ip': `198.51.100.${i}`, forwarded: `for=198.51.100.${i}` })],
    ['the many addresses that come with one IPv6 connection', (i) => from(`2001:db8:7:${i.toString(16)}::${i}`)],
    ['the same address written in other ways', (i) => from(['2001:db8:7::1', '2001:0DB8:0007:0:0:0:0:1', '2001:db8:7:0::0001'][i % 3]!)],
    ['IPv4 written as IPv6', (i) => from(i % 2 ? '203.0.113.9' : '::ffff:203.0.113.9')], ['an address that is none', (i) => from(`FAKE ${i}`)], ['no address', () => ({})],
  ])('counts as one with %s', async (_what, headers) => {
    await start(LIVE);
    await flood(headers);
    expect(net.seen).toHaveLength(20);
  });

  it('keeps out no agent that someone has let in, even at the same address', async () => {
    await onThisMac();
    await connect();
    hour();
    await flood((i) => from(`203.0.113.${i % 250}`), 301);
    await flood(() => from('203.0.113.1'));
    expect((await page({}, from('203.0.113.1'))).status).toBe(200);
    expect((await page({ client_id: WEBSITE, redirect_uri: WEB_BACK }, from('203.0.113.1'))).status).toBe(429);
  });

  it('makes Fond forget no agent that someone has let in', async () => {
    await onThisMac();
    await connect();
    hour();
    await page();
    for (let i = 0; i < 250; i++) {
      if (i % 50 === 0) vi.advanceTimersByTime(61_000);
      const { client_id } = madeUp(i);
      net.sites[client_id] = { body: { client_id, client_name: 'x', redirect_uris: [BACK] } };
      expect((await page({ client_id }, from(`203.0.113.${i}`))).status).toBe(200);
    }
    const asked = () => net.seen.filter((url) => url === TERMINAL).length;
    const before = asked();
    expect([(await page()).status, asked()]).toEqual([200, before]);
  });
});

describe('the code', () => {
  beforeEach(async () => { await onThisMac(); });

  it('becomes tokens for reading only, and nothing readable is kept', async () => {
    const code = await codeFor({ scope: 'saves:read saves:write admin' });
    const res = await swap(code);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const tokens = await tokensFrom(res);
    expect(tokens).toEqual({ access_token: expect.stringMatching(/^fond_oat_[0-9a-f]{64}$/), token_type: 'Bearer', expires_in: 3600, refresh_token: expect.stringMatching(/^fond_ort_[0-9a-f]{64}$/), scope: 'saves:read' });
    const rows = inspect([await t.db.select().from(agentConnections), await t.db.select().from(agentConnectionTokens)], { depth: 5 });
    for (const secret of [code, tokens.access_token, tokens.refresh_token]) expect(rows).not.toContain(secret.slice(10));
  });

  it('used twice ends the connection, also for whoever was first', async () => {
    const code = await codeFor();
    const { access_token, refresh_token } = await tokensFrom(await swap(code));
    expect(await works(access_token)).toBe(true);
    expect(await refused(await swap(code))).toEqual(NO);
    expect([await works(access_token), await refused(await refresh(refresh_token))]).toEqual([false, NO]);
  });

  it.each<[string, Params]>([
    ['the wrong verifier', { code_verifier: `${VERIFIER}x` }], ['the challenge as the verifier', { code_verifier: s256(VERIFIER) }], ["another client's hands", { client_id: EVIL }],
    ['a changed redirect address', { redirect_uri: 'http://localhost:51235/callback' }],
  ])('is no use with %s', async (_what, over) => {
    const code = await codeFor();
    expect(await refused(await swap(code, over))).toEqual(NO);
    await tokensFrom(await swap(code)); // the real agent still gets in
  });

  it('is no use after five minutes, or with parts missing', async () => {
    const code = await codeFor();
    for (const missing of ['code', 'client_id', 'code_verifier']) expect(await refused(await swap(code, { [missing]: undefined }))).toEqual([400, { error: 'invalid_request' }]);
    expect(await refused(await swap(code, { resource: 'https://other.fakesite.com/mcp' }))).toEqual([400, { error: 'invalid_target' }]);
    expect(await refused(await swap('fond_code_FAKE'))).toEqual(NO);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(await refused(await swap(code))).toEqual(NO);
  });

  it('works for agents that leave out what it is tied to already', async () => {
    await tokensFrom(await swap(await codeFor(), { redirect_uri: undefined, resource: undefined }));
  });

  it('is asked for in a form, with every part once', async () => {
    const body = `grant_type=authorization_code&code=${await codeFor()}&client_id=${encodeURIComponent(TERMINAL)}&code_verifier=${VERIFIER}`;
    expect(await refused(await post('/oauth/token', `${body}&client_id=x`))).toEqual([400, { error: 'invalid_request' }]);
    expect(await refused(await t.app.request(`${at}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).toEqual([400, { error: 'invalid_request' }]);
    expect(await refused(await post('/oauth/token', { grant_type: 'password', username: 'x' }))).toEqual([400, { error: 'unsupported_grant_type' }]);
    expect(await refused(await post('/oauth/token', {}))).toEqual([400, { error: 'invalid_request' }]);
    for (const path of ['/oauth/token', '/oauth/revoke', '/oauth/authorize', '/webhooks/meta/data-deletion']) expect((await post(path, 'a&'.repeat(200_000))).status, path).toBe(413); // it would take half a second to read
  });
});

describe('the tokens', () => {
  beforeEach(async () => { await onThisMac(); });

  it('an access token works for an hour, and the refresh token brings the next ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = await connect();
    vi.advanceTimersByTime(3_599_000);
    expect(await works(first.access_token)).toBe(true);
    vi.advanceTimersByTime(2000);
    expect((await read(first.access_token)).status).toBe(401);
    const next = await tokensFrom(await refresh(first.refresh_token));
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect(await howMany(next.access_token)).toBe(2);
  });

  it('a refresh token used twice ends the connection, whoever has the newer one', async () => {
    const first = await connect(), other = await connect();
    const second = await tokensFrom(await refresh(first.refresh_token));
    const third = await tokensFrom(await refresh(second.refresh_token));
    expect(await refused(await refresh(first.refresh_token))).toEqual(NO);
    for (const { access_token, refresh_token } of [first, second, third]) expect([await works(access_token), await refused(await refresh(refresh_token))]).toEqual([false, NO]);
    expect(await works(other.access_token)).toBe(true);
  });

  it('a refresh token is for its own client, this server and 30 days', async () => {
    const { access_token, refresh_token } = await connect();
    expect(await refused(await refresh(refresh_token, { client_id: EVIL }))).toEqual(NO);
    expect(await refused(await refresh(refresh_token, { client_id: undefined }))).toEqual([400, { error: 'invalid_request' }]);
    expect(await refused(await refresh(refresh_token, { resource: 'https://other.fakesite.com/mcp' }))).toEqual([400, { error: 'invalid_target' }]);
    expect(await refused(await refresh(access_token))).toEqual(NO);
    expect(await works(access_token)).toBe(true);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(30 * 86_400_000 + 1);
    expect(await refused(await refresh(refresh_token))).toEqual(NO);
  });

  it('/mcp takes only an access token, and only one made for this address', async () => {
    const { access_token, refresh_token } = await connect();
    const code = await codeFor();
    for (const token of [refresh_token, code, access_token.slice(0, -1), `${access_token}0`]) expect(await works(token)).toBe(false);
    await t.db.update(agentConnections).set({ resource: 'https://other.fakesite.com/mcp' });
    expect([await works(access_token), await refused(await refresh(refresh_token))]).toEqual([false, NO]);
  });

  it('open nothing but /mcp', async () => {
    const { access_token } = await connect();
    expect((await t.app.request(`${at}/v1/saves`, { headers: { authorization: `Bearer ${access_token}` } })).status).toBe(401);
  });

  it('60 requests a minute for a connection, also when it takes a new token in between', async () => {
    const { access_token, refresh_token } = await connect();
    for (let i = 0; i < 60; i++) expect((await read(access_token)).status).toBe(200);
    expect((await read((await tokensFrom(await refresh(refresh_token))).access_token)).status).toBe(429);
  });

  it('an agent can hand in either one when it is done', async () => {
    for (const which of ['access_token', 'refresh_token'] as const) {
      const tokens = await connect();
      expect((await post('/oauth/revoke', { token: tokens[which], token_type_hint: which })).status).toBe(200);
      expect([await works(tokens.access_token), await refused(await refresh(tokens.refresh_token))]).toEqual([false, NO]);
    }
    expect((await post('/oauth/revoke', { token: 'fond_oat_FAKE' })).status).toBe(200);
    expect(await refused(await post('/oauth/revoke', {}))).toEqual([400, { error: 'invalid_request' }]);
  });

  it('go when they are of no use, and a used one stays as long as it could have worked', async () => {
    const first = await connect();
    await codeFor(); // allowed, but the agent never came for it
    await refresh(first.refresh_token);
    const left = async (days: number) => {
      await cleanUp(db, new Date(Date.now() + days * 86_400_000));
      return [(await t.db.select().from(agentConnections)).length, (await t.db.select().from(agentConnectionTokens)).length];
    };
    expect([await left(0), await left(1), await left(29), await left(31)]).toEqual([[2, 4], [1, 2], [1, 2], [0, 0]]);
    expect(await swapRefreshToken(db, { token: first.refresh_token, clientId: TERMINAL })).toBeNull();
  });

  it('are cleaned up by the daily job', async () => {
    const worker = await testServer();
    const [userId, past] = [newId(), new Date(Date.now() - 1000)];
    await worker.db.insert(users).values({ id: userId });
    await worker.db.insert(agentConnections).values({ id: newId(), userId, clientId: TERMINAL, clientName: 'x', resource: 'x', codeHash: 'x', codeChallenge: 'x', codeExpiresAt: past, redirectUri: BACK });
    await worker.boss.send(CLEAN_UP);
    await worker.drain();
    expect(await worker.db.select().from(agentConnections)).toEqual([]);
    await worker.close();
  });

  it('go with the person', async () => {
    await connect();
    await t.db.delete(users).where(eq(users.igSenderId, DEMO_SENDER));
    expect([await t.db.select().from(agentConnections), await t.db.select().from(agentConnectionTokens)]).toEqual([[], []]);
  });
});

describe('in the app', () => {
  let session: string, mine: string;
  const ask = (path = '', method = 'GET', token = session) => t.app.request(`${at}/v1/agent-connections${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  const list = async (token?: string) => (await (await ask('', 'GET', token)).json()) as { can_sign_in: boolean; connections: { id: string; last_used_at?: string }[] };
  beforeEach(async () => {
    const { demo, me } = await onThisMac();
    [session, mine] = [await newSession(db, demo), await newSession(db, me)];
  });

  it('shows who is connected, once they really are', async () => {
    const code = await codeFor();
    expect(await list()).toEqual({ can_sign_in: true, connections: [] });
    const { access_token } = await tokensFrom(await swap(code));
    const [connection] = (await list()).connections;
    expect(connection).toEqual({ id: expect.any(String), name: 'Fake Terminal', site: 'agent.fakecorp.com', created_at: expect.any(String) });
    await read(access_token);
    expect((await list()).connections[0]!.last_used_at).toEqual(expect.any(String));
    expect((await list(mine)).connections).toEqual([]);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(31 * 86_400_000);
    expect((await list()).connections).toEqual([]); // it would have to ask again
  });

  it('Disconnect ends it at once, and only their own', async () => {
    const gone = await connect(), stays = await connect();
    const [, { id }] = (await list()).connections as [unknown, { id: string }];
    expect((await ask(`/${id}`, 'DELETE', mine)).status).toBe(404);
    expect(await works(gone.access_token)).toBe(true);
    expect((await ask(`/${id}`, 'DELETE')).status).toBe(204);
    expect([await works(gone.access_token), await refused(await refresh(gone.refresh_token)), await works(stays.access_token)]).toEqual([false, NO, true]);
    expect((await ask(`/${id}`, 'DELETE')).status).toBe(404);
    expect([(await ask('/x', 'DELETE')).status, (await ask('', 'GET', 'x')).status, (await ask(`/${id}`, 'DELETE', 'x')).status]).toEqual([400, 401, 401]);
  });

  it('deleting the account ends it at once, and not those of others', async () => {
    const gone = await connect(), code = await codeFor(), stays = await connect({}, 'yours');
    expect((await t.app.request(`${at}/v1/me`, { method: 'DELETE', headers: { authorization: `Bearer ${session}` } })).status).toBe(200);
    expect([await works(gone.access_token), await refused(await refresh(gone.refresh_token)), await refused(await swap(code)), await works(stays.access_token)]).toEqual([false, NO, NO, true]);
    expect([await (await page()).text(), (await answer({ answer: 'allow', who: 'demo' })).status]).toEqual([expect.not.stringContaining('Demo saves'), 200]); // it asks again
  });

  it('and one with a token see web pages and imported saves the same way', async () => {
    const person = (await signedInUser(db, await signIn(db, { appleSub: 'FAKE_BOTH', appleRefreshToken: 'x' })))!.id;
    const [page, old] = [newId(), newId()];
    await t.db.insert(posts).values([{ id: page, platform: 'web', url: 'https://fakekitchen.com/bao' }, { id: old, platform: 'instagram', url: 'https://www.instagram.com/p/FAKE/' }]);
    await t.db.insert(saves).values([{ id: newId(), userId: person, postId: page, source: 'share_sheet' }, { id: newId(), userId: person, postId: old, source: 'import', authorHandle: 'fake.kitchen' }]);
    await t.db.insert(extractions).values({ id: newId(), postId: page, status: 'done', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1, category: 'other', data: { sources: {}, places: null, possible: [] } });
    const { token } = await createApiToken(db, person, 'FAKE');
    const { access_token } = await connect();
    await t.db.update(agentConnections).set({ userId: person });
    const seen = await Promise.all([token, access_token].map(found));
    expect(seen[0]).toMatchObject({ results: [{ platform: 'web' }], link_only_count: 1 });
    expect(seen[1]).toEqual(seen[0]);
  });

  it('a connection from before Instagram was linked moves along', async () => {
    const early = await signIn(db, { appleSub: 'FAKE_BOB', appleRefreshToken: 'x' });
    const bob = (await signedInUser(db, early))!.id;
    const { access_token } = await connect();
    await t.db.update(agentConnections).set({ userId: bob });
    const instagram = await person('FAKE_BOB_INSTAGRAM', 3);
    await claimLink(db, bob, await newLinkCode(db, instagram));
    expect(await howMany(access_token)).toBe(3);
  });

  it('says when signing in is not possible', async () => {
    await start(LIVE);
    const token = await newSession(db, await person('FAKE_ANN'));
    expect(await list(token)).toEqual({ can_sign_in: false, connections: [] });
  });
});

describe('signing in on the page', () => {
  /** Stands in for Apple. A code is somebody's name, and has to come with the nonce it was made for. */
  const apple: AppleOnTheWeb = {
    start: (state, nonce) => `https://apple.fakesite.com/?${new URLSearchParams({ state, nonce })}`,
    finish: async (code, nonce) => {
      const [sub, theirs] = code.split('|');
      if (theirs !== nonce) throw new SignInRefused('Bad identity token (FAKE)');
      return { sub: sub! };
    },
  };
  const cookies = (res: Response) => res.headers.getSetCookie().filter((c) => !/Max-Age=0/.test(c)).map((c) => c.split(';')[0]).join('; ');
  /** Presses "Sign in with Apple". Returns where that goes, and what the browser remembers. */
  const leave = async () => {
    const res = await answer({ answer: 'apple' });
    return { to: sentBack(res), cookie: cookies(res), raw: res.headers.getSetCookie().join() };
  };
  const comeBack = (search: Params, cookie: string) => t.app.request(`${at}/oauth/apple?${new URLSearchParams(search as Record<string, string>)}`, { headers: { cookie } });
  const signInAs = async (sub: string) => {
    const { to, cookie } = await leave();
    return comeBack({ state: to.searchParams.get('state')!, code: `${sub}|${to.searchParams.get('nonce')}` }, cookie);
  };

  it('says plainly when nobody can sign in', async () => {
    await start(LIVE);
    const html = await (await page()).text();
    expect(html).toContain("Signing in isn't available here yet");
    for (const button of ['value="allow"', 'value="apple"']) expect(html).not.toContain(button);
    for (const say of ['allow', 'apple']) expect((await answer({ answer: say, who: 'me' })).headers.get('location')).toBeNull();
    expect((await t.app.request(`${at}/oauth/apple`)).status).toBe(404);
  });

  it('goes to Apple and back, and then asks', async () => {
    await start(LIVE, { appleOnTheWeb: apple });
    await person('FAKE_ANN', 2, { appleSub: 'FAKE_ANN_SUB', igUsername: 'fake_ann' });
    expect(await (await page()).text()).toContain('Sign in with Apple');
    expect(await (await answer({ answer: 'allow', who: 'me' })).text()).toContain('Sign in with Apple'); // not before

    const { raw } = await leave();
    expect(raw).toMatch(/(?:^|,)__Host-fond_at_apple=[^;]+; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/);
    const res = await signInAs('FAKE_ANN_SUB');
    expect(sentBack(res).toString()).toBe(`${LIVE}/oauth/authorize?${query()}`);
    const cookie = cookies(res);
    const html = await (await page({}, { cookie })).text();
    expect(html).toContain('As @fake_ann on Instagram, with 2 saves.');

    expect((await answer({ answer: 'allow', who: 'me' }, {}, { cookie, origin: 'https://evil.fakesite.com' })).status).toBe(403);
    const allowed = await answer({ answer: 'allow', who: 'me' }, {}, { cookie });
    expect(allowed.headers.getSetCookie().join()).toMatch(/__Host-fond_signed_in=; Max-Age=0/);
    expect(await howMany((await tokensFrom(await swap(sentBack(allowed).searchParams.get('code')!))).access_token)).toBe(2);
  });

  it('ends with "Don\'t allow", with another Apple Account, and is only for the agent they signed in for', async () => {
    await start(LIVE, { appleOnTheWeb: apple });
    await person('FAKE_ANN', 0, { appleSub: 'FAKE_ANN_SUB' });
    const cookie = cookies(await signInAs('FAKE_ANN_SUB'));
    const isSignedIn = async (over: Params = {}) => /You're signed in/.test(await (await page(over, { cookie })).text());
    expect([await isSignedIn(), await isSignedIn({ client_id: WEBSITE, redirect_uri: WEB_BACK }), await isSignedIn({ state: 'FAKE later' })]).toEqual([true, false, false]);
    expect(await (await answer({ answer: 'allow', who: 'me' }, { client_id: WEBSITE, redirect_uri: WEB_BACK }, { cookie })).text()).toContain('Sign in with Apple');
    for (const say of ['deny', 'apple']) expect((await answer({ answer: say }, {}, { cookie })).headers.getSetCookie().join()).toMatch(/__Host-fond_signed_in=; Max-Age=0/);
  });

  it('takes nobody back who did not leave from this browser', async () => {
    await start(LIVE, { appleOnTheWeb: apple });
    await person('FAKE_ANN', 0, { appleSub: 'FAKE_ANN_SUB' });
    const mine = await leave(), other = await leave();
    const state = mine.to.searchParams.get('state')!, nonce = mine.to.searchParams.get('nonce')!, code = `FAKE_ANN_SUB|${nonce}`;
    for (const [search, cookie] of [[{ state, code }, ''], [{ state, code }, other.cookie], [{ code }, mine.cookie], [{ state: 'x', code }, mine.cookie], [{ state, code }, mine.cookie.replace(/.{6}$/, 'AAAAAA')]] as const) {
      const res = await comeBack(search, cookie);
      expect([res.status, cookies(res)]).toEqual([400, '']);
    }
    expect((await comeBack({ state, code: 'FAKE_ANN_SUB|other' }, mine.cookie)).status).toBe(400); // Apple says no
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect((await comeBack({ state, code }, mine.cookie)).status).toBe(400);
  });

  it('a sign-in is over after ten minutes, and one cookie is no use as the other', async () => {
    await start(LIVE, { appleOnTheWeb: apple });
    await person('FAKE_ANN', 0, { appleSub: 'FAKE_ANN_SUB' });
    const { cookie: atApple } = await leave();
    const cookie = cookies(await signInAs('FAKE_ANN_SUB'));
    const offers = async (sent: string) => /value="allow"/.test(await (await page({}, { cookie: sent })).text());
    expect([await offers(cookie), await offers(atApple.replace('at_apple', 'signed_in')), await offers('__Host-fond_signed_in=x')]).toEqual([true, false, false]);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(await offers(cookie)).toBe(false);
  });

  it('makes no account for someone new, and goes back to the page when they cancel', async () => {
    await start(LIVE, { appleOnTheWeb: apple });
    const res = await signInAs('FAKE_NOBODY');
    expect([res.status, await res.text()]).toEqual([403, expect.stringContaining('have a Fond account yet')]);
    expect(await t.db.select().from(users)).toEqual([]);
    const { to, cookie } = await leave();
    expect(sentBack(await comeBack({ state: to.searchParams.get('state')!, error: 'user_cancelled_authorize' }, cookie)).pathname).toBe('/oauth/authorize');
  });
});

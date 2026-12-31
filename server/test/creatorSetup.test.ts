import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { instagramFor } from '../src/creators/chosen.ts';
import { detailsOf } from '../src/creators/details.ts';
import { TokenRefused, type Media } from '../src/creators/instagram.ts';
import { metaInstagram } from '../src/creators/meta.ts';
import { standInCode, standInCreators, standInInstagram } from '../src/creators/standIn.ts';
import { loadCreatorsConfig } from '../src/lib/config.ts';
import type { PostData } from '../src/pipeline/postExtractor.ts';
import { demoDelivery, demoSaves } from '../src/prototype/demoSaves.ts';
import { testApp } from './helpers.ts';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('FOND_CREATORS', () => {
  const set = (values: Record<string, string>) => {
    for (const name of Object.keys(process.env)) if (/^(RAILWAY_|FOND_|META_|TOKEN_|NODE_ENV)/.test(name)) vi.stubEnv(name, undefined);
    for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  };
  const here = { FOND_CREATORS: 'stand-in', FOND_LOCAL_PROTOTYPE: 'on', DATABASE_URL: 'postgres://x@localhost/x' };
  const real = { FOND_CREATORS: 'on', META_APP_ID: 'FAKE', META_LOGIN_CONFIG_ID: 'FAKE', META_APP_SECRET: 'FAKE', TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') };

  it('is off by default', () => { set({}); expect(instagramFor(loadCreatorsConfig())).toBeNull(); });
  it('has a stand-in, on one Mac', () => { set(here); expect(instagramFor(loadCreatorsConfig())).toMatchObject({ isStandIn: true }); });
  it('has the real one', () => { set(real); expect(instagramFor(loadCreatorsConfig())).toMatchObject({ isStandIn: false }); });
  it.each([
    ['the stand-in without the local prototype', { ...here, FOND_LOCAL_PROTOTYPE: '' }],
    ['the stand-in on Railway', { ...here, RAILWAY_SERVICE_NAME: 'x' }],
    ['the stand-in in production', { ...here, NODE_ENV: 'production' }],
    ['the stand-in with a database elsewhere', { ...here, DATABASE_URL: 'postgres://x@db.example/x' }],
    ['another word', { ...real, FOND_CREATORS: 'yes' }],
    ['no login configuration', { ...real, META_LOGIN_CONFIG_ID: '' }],
    ['a key that is too short', { ...real, TOKEN_ENCRYPTION_KEY: 'x' }],
  ])('refuses %s', (_what, values) => { set(values); expect(() => loadCreatorsConfig()).toThrow(); });
});

describe("Meta's API", () => {
  /** Answers in this order, and remembers what was asked. */
  function meta(...answers: [status: number, body: object][]) {
    const asked: { method: string; url: URL; auth: string | null }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push({ method: init.method!, url: new URL(url), auth: new Headers(init.headers).get('authorization') });
      const [status, body] = answers.shift()!;
      return new Response(JSON.stringify(body), { status });
    });
    return { asked, instagram: metaInstagram({ appId: 'FAKE_APP', appSecret: 'FAKE_SECRET', configId: 'FAKE_CONFIG', graphVersion: 'v27.0' }) };
  }
  const ann = { id: '178', username: 'fake.ann' };

  it('sends the creator to the login page with our configuration, and no secret', () => {
    const url = new URL(meta().instagram.signInUrl({ redirectUri: 'https://fond.example/creators/callback', state: 'FAKE_STATE' }));
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth');
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'FAKE_APP', config_id: 'FAKE_CONFIG', redirect_uri: 'https://fond.example/creators/callback', response_type: 'code', state: 'FAKE_STATE' });
  });

  it('trades the code for a token, and asks whose accounts it opens', async () => {
    const { asked, instagram } = meta([200, { access_token: 'FAKE_TOKEN' }], [200, { id: '55' }], [200, { data: [ann] }]);
    expect(await instagram.signIn('FAKE_CODE', 'https://fond.example/cb')).toEqual({ token: 'FAKE_TOKEN', expiresAt: null, metaUserId: '55', accounts: [ann] });
    expect(asked.map(({ url }) => url.origin + url.pathname)).toEqual(['oauth/access_token', 'me', 'me/assigned_instagram_accounts'].map((path) => `https://graph.facebook.com/v27.0/${path}`));
    expect(asked[1]!.auth).toBe('Bearer FAKE_TOKEN');
    expect(asked[1]!.url.searchParams.get('appsecret_proof')).toBe(createHmac('sha256', 'FAKE_SECRET').update('FAKE_TOKEN').digest('hex'));
    expect(asked.slice(1).some(({ url }) => url.href.includes('FAKE_TOKEN'))).toBe(false);
  });

  it('knows when a token runs out, and makes one that lasts another 60 days', async () => {
    const { asked, instagram } = meta([200, { access_token: 'FAKE_TOKEN', expires_in: 3600 }], [200, {}], [200, {}], [200, { client_business_id: '77' }], [200, { access_token: 'FAKE_NEXT' }]);
    const { expiresAt, accounts } = await instagram.signIn('FAKE_CODE', 'https://fond.example/cb');
    expect(accounts).toEqual([]);
    expect(expiresAt!.getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
    const next = await instagram.renew('FAKE_TOKEN');
    expect(next.token).toBe('FAKE_NEXT');
    expect(next.expiresAt!.getTime() - Date.now()).toBeGreaterThan(59 * 86_400_000);
    expect(asked.at(-1)).toMatchObject({ method: 'POST', url: expect.objectContaining({ pathname: '/v27.0/77/system_user_access_tokens' }) });
  });

  it('pages through the posts, and leaves out one without an address', async () => {
    const post = (id: string, more = {}) => ({ id, caption: ' FAKE ', permalink: `https://www.instagram.com/reel/${id}/`, timestamp: '2026-12-01T10:00:00+0000', ...more });
    const { asked, instagram } = meta([200, { data: [post('1'), post('2', { permalink: undefined })], paging: { cursors: { after: 'NEXT' }, next: 'https://evil.example/' } }], [200, { data: [post('3', { caption: undefined })], paging: { cursors: { after: 'END' } } }]);
    const all: Media[][] = [];
    for await (const page of instagram.media('FAKE_TOKEN', '178')) all.push(page);
    expect(all.flat()).toEqual([
      { id: '1', caption: 'FAKE', url: 'https://www.instagram.com/reel/1/', postedAt: new Date('2026-12-01T10:00:00Z') },
      { id: '3', caption: null, url: 'https://www.instagram.com/reel/3/', postedAt: new Date('2026-12-01T10:00:00Z') },
    ]);
    expect(asked.map(({ url }) => [url.host, url.searchParams.get('after')])).toEqual([['graph.facebook.com', null], ['graph.facebook.com', 'NEXT']]);
  });

  it("takes only the creator's own comments and replies", async () => {
    const { instagram } = meta([200, { data: [
      { text: 'FAKE mine', username: 'Fake.Ann' },
      { text: 'FAKE fan', from: { username: 'fake.fan' }, username: 'fake.fan', replies: { data: [{ text: 'FAKE my reply', from: { username: 'fake.ann' } }, { text: 'FAKE other', from: { username: 'fake.annn' } }] } },
      { text: 'FAKE nobody' }, { username: 'fake.ann' },
    ] }]);
    expect(await instagram.ownComments('FAKE_TOKEN', '1', ann)).toEqual(['FAKE mine', 'FAKE my reply']);
  });

  it('tells a token that is over from any other failure, and repeats nothing Meta said', async () => {
    const { instagram } = meta([400, { error: { code: 190, message: 'FAKE_SECRET_WORDS' } }], [500, { error: { code: 2, message: 'FAKE_SECRET_WORDS' } }], [200, { error: { code: 4 } }]);
    await expect(instagram.accounts('FAKE_TOKEN')).rejects.toThrow(TokenRefused);
    await expect(instagram.accounts('FAKE_TOKEN')).rejects.toThrow('Meta answered 500 (error 2)');
    await expect(instagram.accounts('FAKE_TOKEN')).rejects.toThrow('error 4');
  });
});

describe('the stand-in', () => {
  const creators = { instagram: standInInstagram(), encryptionKey: Buffer.alloc(32), isStandIn: true, queue: { extractPost: async () => {}, syncCreator: async () => {} } };

  it('lets someone in as a made-up creator, on this Mac only', async () => {
    const t = await testApp({ creators, publicUrl: 'http://localhost:8808' });
    try {
      const out = await t.app.request('http://localhost:8808/creators/connect', { method: 'POST', headers: { origin: 'http://localhost:8808', 'content-type': 'application/x-www-form-urlencoded' } });
      const [cookie] = out.headers.get('set-cookie')!.split(';');
      const page = await (await t.app.request(`http://localhost:8808${out.headers.get('location')}`)).text();
      expect(page).toContain('This is not Instagram');
      const link = /href="(\/creators\/callback\?code[^"]+)"/.exec(page)![1]!.replaceAll('&#38;', '&');
      expect((await t.app.request(`http://localhost:8808${link}`, { headers: { cookie: cookie! } })).headers.get('location')).toBe('/creators/posts');
      expect((await t.app.request('http://evil.example/creators')).status).toBe(404);
    } finally { await t.close(); }
  });

  it("the real Instagram's pages have no stand-in", async () => {
    const t = await testApp({ creators: { ...creators, isStandIn: false }, publicUrl: 'https://fond.example' });
    try { expect((await t.app.request('https://fond.example/creators/stand-in')).status).toBe(404); } finally { await t.close(); }
  });

  it("leaves out other people's comments", async () => {
    const creator = standInCreators()[0]!;
    const post = creator.posts.find((p) => p.comments?.some((c) => c.by !== creator.username))!;
    const { token, accounts } = await standInInstagram().signIn(standInCode(creator), '');
    expect(await standInInstagram().ownComments(token, post.id, accounts[0]!)).toHaveLength(post.comments!.length - 1);
  });

  it('has posts that the demo saves of pnpm prototype are of, and one that nobody saved', () => {
    const ids = (save: (typeof demoSaves)[number]) => JSON.stringify(demoDelivery(save));
    const savesOf = (post: { id: string; url: string }) => demoSaves.filter((save) => ids(save).includes(`"${post.url}"`) || new RegExp(`["=]${post.id}["&]`).test(ids(save)));
    for (const { posts } of standInCreators()) for (const post of posts) {
      const found = savesOf(post);
      expect(found, post.id).toHaveLength(post.id.startsWith('FAKE_NOBODY_SAVED') ? 0 : 1);
      if (!found[0]) continue;
      expect(post.daysAgo).toBeGreaterThan(found[0].daysAgo); // posted before it was saved
      if (found[0].caption) expect(post.caption).toBe(found[0].caption);
    }
  });
});

describe('how complete a post is', () => {
  const sources = { category: 'estimated', title: 'estimated', summary: 'estimated', tags: 'estimated' } as const;
  const data = (more: Partial<PostData>): PostData => ({ sources, maybe: null, places: null, possible: [], ...more });
  const place = (source: 'creator' | 'estimated', city: 'creator' | 'estimated' | null) => ({ name: 'Bao', source, evidence: null, from: null, city: city && { value: 'London', source: city, from: null }, country: null, area_hint: null });

  it('counts the name and city of a place, without guesses', () => {
    expect(detailsOf(data({ places: [place('creator', 'estimated'), place('creator', 'creator')] }))).toEqual({ given: 3, of: 4, missing: ['the city of Bao'] });
    expect(detailsOf(data({ places: [place('estimated', null)] }))).toMatchObject({ given: 0, of: 2 });
  });
  it('is nothing for a post with nothing in it, and null where Fond looks for no details', () => {
    expect(detailsOf(null)).toEqual({ given: 0, of: 0, missing: [] });
    expect(detailsOf(data({ places: [] }))).toEqual({ given: 0, of: 0, missing: [] });
    expect(detailsOf(data({}))).toBeNull();
  });
});

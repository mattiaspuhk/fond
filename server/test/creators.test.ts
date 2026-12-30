import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { v7 } from 'uuid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveLink } from '../src/accounts/addSaves.ts';
import { deletePerson } from '../src/accounts/deletePerson.ts';
import { listSaves } from '../src/accounts/savesList.ts';
import { FORGET_DAYS, lookAfterCreators } from '../src/creators/accounts.ts';
import { instagramFor } from '../src/creators/chosen.ts';
import { WHAT_CREATORS_SEE } from '../src/creators/counts.ts';
import { TokenRefused, type Instagram } from '../src/creators/instagram.ts';
import { creatorAccounts, creatorPosts, creatorSessions, deletions, extractions, postKeys, posts, saves, users } from '../src/db/schema.ts';
import { recordImported, upsertUser } from '../src/db/saves.ts';
import { cleanUp } from '../src/jobs/cleanUp.ts';
import type { ExtractionResult } from '../src/jobs/extractPost.ts';
import { LOOK_AFTER_CREATORS, startCreatorWorkers, SYNC_CREATOR } from '../src/creators/jobs.ts';
import { READ_LATER } from '../src/jobs/queue.ts';
import { loadCreatorsConfig } from '../src/lib/config.ts';
import { decrypt, encrypt } from '../src/lib/encrypt.ts';
import { newId } from '../src/lib/ids.ts';
import { identifyLink } from '../src/lib/postKeys.ts';
import { askClaude } from '../src/pipeline/claude.ts';
import { postExtractor } from '../src/pipeline/postExtractor.ts';
import { claimedAmount, claimedIngredient, claimedRecipe, everyRow, fakeClaude, TEST_KEY, TEST_SECRET, testServer } from './helpers.ts';

// The time in an ID never goes back, but here a day passes and then it's today again.
vi.mock('../src/lib/ids.ts', () => { let seq = 0; return { newId: () => v7({ msecs: Date.now(), seq: ++seq }) }; });

// FAKE creators, posts and people.
interface FakePost { id: string; code: string; caption: string | null; comments?: { by: string; text: string }[] }
interface FakeCreator { username: string; posts: FakePost[] }
const DAY = 86_400_000;
const soon = (days: number) => new Date(Date.now() + days * DAY);

/** Instagram with these creators. The code and the token of a creator are their ID. */
function fakeInstagram(creators: Record<string, FakeCreator>) {
  const refused = new Set<string>();
  let expiresAt: Date | null = soon(60);
  const get = (token: string) => {
    const id = token.replace(/^TOKEN\d*_/, '');
    if (refused.has(token) || !creators[id]) throw new TokenRefused('FAKE');
    return { id, ...creators[id] };
  };
  const instagram = {
    signInUrl: ({ redirectUri, state }) => `https://www.facebook.com/dialog?${new URLSearchParams({ redirect_uri: redirectUri, state })}`,
    signIn: vi.fn(async (code: string) => ({ token: `TOKEN_${code}`, expiresAt, metaUserId: `META_${code}`, accounts: creators[code] ? [{ id: code, username: creators[code].username }] : [] })),
    renew: vi.fn(async (token: string) => { get(token); return { token: token.replace('TOKEN_', 'TOKEN2_'), expiresAt: soon(60) }; }),
    accounts: vi.fn(async (token: string) => { const { id, username } = get(token); return [{ id, username }]; }),
    async *media(token: string) { yield get(token).posts.map(({ id, code, caption }, i) => ({ id, caption, url: `https://www.instagram.com/reel/${code}/`, postedAt: soon(-i - 1) })); },
    ownComments: vi.fn(async (token: string, mediaId: string) => { const { posts, username } = get(token); return posts.find((p) => p.id === mediaId)!.comments?.filter((c) => c.by === username).map((c) => c.text) ?? []; }),
  } satisfies Instagram;
  return { ...instagram, refused, setExpiry: (at: Date | null) => { expiresAt = at; } };
}

const SHORT = 'Lemon orzo 🍋 200g orzo and lots of oil';
const ann = (): Record<string, FakeCreator> => ({
  ANN: { username: 'fake.ann', posts: [
    { id: '1001', code: 'FAKEa', caption: `${SHORT}. Boil it.`, comments: [{ by: 'fake.ann', text: '3 tbsp oil, serves 2' }, { by: 'fake.fan', text: 'FAKE_FAN: I use 9 tbsp oil' }] },
    { id: '1002', code: 'FAKEunsaved', caption: 'FAKE_UNSAVED' },
  ] },
});

let t: Awaited<ReturnType<typeof testServer>>;
let instagram: ReturnType<typeof fakeInstagram>;
const start = async (creators = ann(), limits?: Parameters<typeof testServer>[0]) => {
  instagram = fakeInstagram(creators);
  t = await testServer(limits, instagram);
};
beforeEach(() => { for (const how of ['info', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation(() => {}); });
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await t.close(); });

/** Brings in an old save from Instagram's file, which has the link, a date from years ago and a name. */
const importOld = (sender: string, day = 0) => onDay(day, async () => {
  const { key, ...link } = identifyLink('https://www.instagram.com/reel/FAKEa/')!;
  await recordImported(t.asDb, await upsertUser(t.asDb, sender), { ...link, keys: [key], caption: null, mediaUrl: null, payload: null }, new Date('2021-05-01'), 'fake.said.the.file');
});

let mid = 0;
/** A save from the shared collection has an ID and nothing else, a reel sent by message has it all. */
const collection = (id: string) => ({ type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${id}&signature=FAKE` } });
const reel = (id: string, code: string | null, title = SHORT) => ({ type: 'ig_reel', payload: { ...(code && { url: `https://www.instagram.com/reel/${code}/` }), title, reel_video_id: id } });
const save = (attachment: object, sender = 'FAKE_SAVER', daysAgo = 2) => onDay(-daysAgo, async () => {
  await t.deliver({ object: 'instagram', entry: [{ id: 'FAKE_FOND', messaging: [{ sender: { id: sender }, timestamp: Date.now(), message: { mid: `FAKE_${++mid}`, attachments: [attachment] } }] }] });
  await t.drain();
});

/** Does this that many days from now, as far as Fond's clock goes. */
async function onDay<T>(days: number, run: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * DAY });
  try { return await run(); } finally { vi.useRealTimers(); }
}
/** The daily job. */
const morning = (days = 0) => onDay(days, async () => { await lookAfterCreators(t.asDb, t.queue, { instagram, encryptionKey: TEST_KEY }); await t.drain(); });
const deleteSave = async (sender: string, at = new Date()) => {
  const [one] = await t.db.select().from(users).where(eq(users.igSenderId, sender));
  await t.db.update(saves).set({ deletedAt: at }).where(eq(saves.userId, one!.id));
};

/** A browser: keeps cookies, and doesn't follow redirects. */
function browser() {
  const jar = new Map<string, string>();
  const go = async (path: string, init: RequestInit = {}) => {
    const res = await t.app.request(`https://fond.example${path}`, { ...init, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '), ...init.headers } });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (value && !/max-age=0/i.test(line)) jar.set(name!, value);
      else jar.delete(name!);
    }
    return res;
  };
  return { jar, go, post: (path: string, origin = 'https://fond.example') => go(path, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } }) };
}
const stateIn = (res: Response) => new URL(res.headers.get('location')!).searchParams.get('state')!;
async function connect(who = 'ANN', b = browser()) {
  const state = stateIn(await b.post('/creators/connect'));
  const res = await b.go(`/creators/callback?${new URLSearchParams({ code: who, state })}`);
  expect(res.headers.get('location')).toBe('/creators/posts');
  await t.drain();
  return b;
}
const pageOf = async (b: ReturnType<typeof browser>) => (await b.go('/creators/posts')).text();
const everything = () => everyRow(async (query) => (await t.client.query<Record<string, unknown>>(query)).rows);
const current = () => t.db.select().from(extractions).where(eq(extractions.isCurrent, true));

/** Reads recipes the way Claude would, from words we chose: an amount or a number of people only when they are there. */
const readRecipe = (caption: string | null): ExtractionResult => {
  if (!caption) return { category: 'other', title: null, summary: null, tags: [], data: null };
  const amount = /(\d+ tbsp) oil/.exec(caption)?.[1];
  const serves = /serves (\d)/.exec(caption)?.[1];
  const said = { source: 'creator', evidence: 'FAKE', from: 'caption' };
  return { category: 'recipe', title: 'Lemon orzo', summary: null, tags: [], data: {
    sources: { category: 'estimated', title: 'creator', summary: 'estimated', tags: 'estimated' }, maybe: null, places: null, possible: [],
    recipe: {
      servings: serves ? { value: Number(serves), value_max: null, makes: null, ...said } : null, total_minutes: null, steps: [], website_url: null,
      ingredients: [{ name: 'orzo', amount: { text: '200g', ...said } }, { name: 'oil', amount: amount ? { text: amount, ...said } : null }],
    },
  } };
};
const withRecipes = () => { const seen: (string | null)[] = []; t.setExtractor(async (post) => { seen.push(post.caption); return readRecipe(post.caption); }, 'FAKE-1'); return seen; };

describe('signing in', () => {
  it('sends them to Meta and back, and keeps the token encrypted', async () => {
    await start();
    const b = browser();
    const out = await b.post('/creators/connect');
    expect(out.status).toBe(303);
    expect(new URL(out.headers.get('location')!).searchParams.get('redirect_uri')).toBe('https://fond.example/creators/callback');
    expect(out.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Lax/i);
    await b.go(`/creators/callback?code=ANN&state=${stateIn(out)}`);
    const [creator] = await t.db.select().from(creatorAccounts);
    expect(creator).toMatchObject({ igAccountId: 'ANN', metaUserId: 'META_ANN', username: 'fake.ann' });
    expect(decrypt(creator!.accessToken, TEST_KEY)).toBe('TOKEN_ANN');
    expect(await everything()).not.toContain('TOKEN_ANN');
    expect(await pageOf(b)).toContain('@fake.ann');
    expect(await everything()).not.toContain(b.jar.get('fond_creator'));
  });

  it('refuses a state from another browser, a made-up one, and none', async () => {
    await start();
    const stolen = stateIn(await browser().post('/creators/connect'));
    const other = browser();
    await other.post('/creators/connect'); // has a sign-in of its own going on
    for (const [b, query] of [[browser(), `code=ANN&state=${stolen}`], [other, `code=ANN&state=${stolen}`], [other, 'code=ANN&state=FAKE'], [other, 'code=ANN']] as const) {
      expect((await b.go(`/creators/callback?${query}`)).headers.get('location')).toBe('/creators?notice=expired');
    }
    expect(instagram.signIn).not.toHaveBeenCalled();
    expect(await t.db.select().from(creatorAccounts)).toEqual([]);
  });

  it('a state works once, even with its cookie put back, and not after ten minutes', async () => {
    await start();
    const b = browser();
    const state = stateIn(await b.post('/creators/connect'));
    await b.go(`/creators/callback?code=ANN&state=${state}`);
    b.jar.set('fond_creator_state', state);
    expect((await b.go(`/creators/callback?code=ANN&state=${state}`)).headers.get('location')).toBe('/creators?notice=expired');

    const late = stateIn(await b.post('/creators/connect'));
    await t.db.update(creatorSessions).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await b.go(`/creators/callback?code=ANN&state=${late}`)).headers.get('location')).toBe('/creators?notice=expired');
    expect(instagram.signIn).toHaveBeenCalledOnce();
  });

  it('a state is not a session, and a session is not a state', async () => {
    await start();
    const b = await connect();
    const session = b.jar.get('fond_creator')!;
    b.jar.set('fond_creator_state', session);
    expect((await b.go(`/creators/callback?code=ANN&state=${session}`)).headers.get('location')).toBe('/creators?notice=expired');
    expect((await b.go('/creators/posts')).status).toBe(200);
    b.jar.set('fond_creator', stateIn(await b.post('/creators/connect')));
    expect((await b.go('/creators/posts')).headers.get('location')).toBe('/creators');
  });

  it.each([['error=access_denied', 'declined', 'You said no'], ['error=server_error', 'failed', 'Nothing was connected'], ['code=NOBODY', 'no-account', 'professional account']])('%s ends on the first page, with the reason', async (answer, notice, text) => {
    await start();
    const b = browser();
    const state = stateIn(await b.post('/creators/connect'));
    const res = await b.go(`/creators/callback?${answer}&state=${state}`);
    expect(res.headers.get('location')).toBe(`/creators?notice=${notice}`);
    expect(await (await b.go(`/creators?notice=${notice}`)).text()).toContain(text);
    expect(await t.db.select().from(creatorAccounts)).toEqual([]);
  });

  it('says so when Meta fails, without its words', async () => {
    await start();
    instagram.signIn.mockRejectedValueOnce(new Error('Meta answered 500'));
    const b = browser();
    const state = stateIn(await b.post('/creators/connect'));
    expect((await b.go(`/creators/callback?code=ANN&state=${state}`)).headers.get('location')).toBe('/creators?notice=failed');
    expect(await (await b.go('/creators?notice=<script>')).text()).not.toContain('<script>');
  });

  it('refuses forms from other sites', async () => {
    await start();
    const b = await connect();
    for (const path of ['/creators/connect', '/creators/disconnect', '/creators/sign-out']) expect((await b.post(path, 'https://evil.example')).status).toBe(403);
    expect(await t.db.select().from(creatorAccounts)).toHaveLength(1);
  });

  it('takes 20 presses of Connect a minute from one address, and those of other sites cost nobody a turn', async () => {
    await start();
    const press = (from: string, origin = 'https://fond.example') => browser().go('/creators/connect', { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'x-real-ip': from } });
    for (let i = 0; i < 25; i++) await press('192.0.2.1', 'https://evil.example');
    for (let i = 0; i < 20; i++) expect((await press('192.0.2.1')).status).toBe(303);
    const refused = await press('192.0.2.1');
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain('Wait a minute');
    expect(await t.db.select().from(creatorSessions)).toHaveLength(20);
    expect((await press('192.0.2.2')).status).toBe(303);
    expect((await onDay(1, () => press('192.0.2.1'))).status).toBe(303);
  });

  it('takes only small forms, and no other window gets hold of the pages', async () => {
    await start();
    const big = { method: 'POST', headers: { origin: 'https://fond.example', 'content-type': 'application/x-www-form-urlencoded' }, body: 'a&'.repeat(20_000) };
    for (const path of ['/creators/connect', '/creators/disconnect', '/webhooks/meta/deauthorize']) expect((await browser().go(path, big)).status).toBe(413);
    expect((await browser().go('/creators')).headers.get('cross-origin-opener-policy')).toBe('same-origin');
  });

  it('connecting twice keeps one connection, with the new token', async () => {
    await start();
    const first = await connect();
    const [before] = await t.db.select().from(creatorAccounts);
    instagram.signIn.mockResolvedValueOnce({ token: 'TOKEN3_ANN', expiresAt: soon(60), metaUserId: 'META_ANN', accounts: [{ id: 'ANN', username: 'fake.ann' }] });
    const second = await connect();
    const all = await t.db.select().from(creatorAccounts);
    expect(all).toHaveLength(1);
    expect(all[0]!.id).toBe(before!.id);
    expect(decrypt(all[0]!.accessToken, TEST_KEY)).toBe('TOKEN3_ANN');
    for (const b of [first, second]) expect((await b.go('/creators/posts')).status).toBe(200);
    await second.post('/creators/sign-out');
    expect((await second.go('/creators/posts')).headers.get('location')).toBe('/creators');
    expect((await first.go('/creators/posts')).status).toBe(200);
  });

  it('is in the privacy notice when it is on', async () => {
    await start();
    expect(await (await t.app.request('/privacy')).text()).toMatch(/On the pages for creators, one lasts ten minutes[^]*creator and connect[^]*fewer than 5/);
  });
});

describe('with the setting off', () => {
  const planned = async () => (await t.boss.getSchedules()).map((s) => s.name);
  const nothing = /creators|a creator and|deauthorize|connect your Instagram/i;

  it('there is no page, no job and no word about creators', async () => {
    vi.stubEnv('FOND_CREATORS', '');
    expect(instagramFor(loadCreatorsConfig())).toBeNull(); // what both services start with
    instagram = fakeInstagram({});
    t = await testServer();
    await save(reel('1001', 'FAKEa'));

    const addresses = t.app.routes.map((r) => r.path);
    expect(addresses).toContain('/webhooks/meta/data-deletion');
    expect(addresses.join('\n')).not.toMatch(nothing);
    for (const path of ['/creators', '/creators/posts', '/creators/callback', '/creators/export', '/creators/stand-in']) expect((await t.app.request(path)).status).toBe(404);
    for (const path of ['/creators/connect', '/creators/disconnect', '/webhooks/meta/deauthorize']) expect((await t.app.request(path, { method: 'POST' })).status).toBe(404);
    for (const path of ['/privacy', '/terms']) expect(await (await t.app.request(path)).text()).not.toMatch(nothing);

    expect((await t.boss.getQueues()).map((q) => q.name).join('\n')).not.toMatch(/creator/);
    expect(await planned()).toEqual(expect.not.arrayContaining([LOOK_AFTER_CREATORS]));
    for (const table of [creatorAccounts, creatorSessions, creatorPosts]) expect(await t.db.select().from(table)).toEqual([]);
    expect(await current()).toMatchObject([{ creatorPostId: null, status: 'done' }]); // saving works as ever
  });

  it('turning it off ends the daily look', async () => {
    await start();
    expect(await planned()).toContain(LOOK_AFTER_CREATORS);
    await startCreatorWorkers(t.boss, t.asDb, null);
    expect(await planned()).not.toContain(LOOK_AFTER_CREATORS);
  });
});

describe('matching', () => {
  const matched = () => t.db.select({ mediaId: creatorPosts.mediaId, by: creatorPosts.matchedBy }).from(creatorPosts);

  it('finds a post by its address, or by its ID after a collection save, and keeps nothing about the others', async () => {
    await start();
    await save(reel('9999', 'FAKEa')); // same address, another ID
    await connect();
    expect(await matched()).toEqual([{ mediaId: '1001', by: 'shortcode' }]);
    expect(instagram.ownComments).toHaveBeenCalledOnce();
    expect(await everything()).not.toContain('FAKE_UNSAVED');
    await t.close();

    await start();
    await save(collection('1001'));
    await connect();
    expect(await matched()).toEqual([{ mediaId: '1001', by: 'media_id' }]);
  });

  it('does not match the same caption, nor the same ID with another address', async () => {
    await start();
    await save(reel('5555', null, `${SHORT}. Boil it.`)); // word for word, and no address to tell
    await save(reel('6666', 'FAKEother', `${SHORT}. Boil it.`));
    await save(reel('1001', 'FAKEanother'));
    await connect();
    expect(await matched()).toEqual([]);
    expect(await pageOf(await connect())).toContain('There is no post here yet.');
  });

  it('shows one post once, when one person saved its address and another its ID', async () => {
    await start();
    await save(collection('1001'), 'FAKE_A');
    await save({ type: 'share', payload: { url: 'https://www.instagram.com/reel/FAKEa/' } }, 'FAKE_B');
    expect(await t.db.select().from(posts)).toHaveLength(2);
    const b = await connect();
    expect(await matched()).toHaveLength(2);
    expect((await pageOf(b)).match(/<li class="post/g)).toHaveLength(1);
  });

  it('an old save without a caption is read with their words, and is only a link again without them', async () => {
    await start();
    const seen = withRecipes();
    await importOld('FAKE_IMPORTER', -2);
    const mine = async () => { const [one] = await t.db.select().from(users).where(eq(users.igSenderId, 'FAKE_IMPORTER')); return { board: await listSaves(t.asDb, one!.id), links: (await listSaves(t.asDb, one!.id, { only: 'links' })).saves }; };
    expect(seen).toEqual([]); // there was nothing to read
    expect(await mine()).toMatchObject({ board: { saves: [], link_count: 1 }, links: [{ state: 'link_only', author: 'fake.said.the.file' }] });
    const b = await connect();
    expect(await matched()).toEqual([{ mediaId: '1001', by: 'shortcode' }]);
    expect(await mine()).toMatchObject({ board: { saves: [{ state: 'read', author: 'fake.ann', recipe: { servings: { value: 2 } } }], link_count: 0 }, links: [] });
    expect(await pageOf(b)).toContain('All 3 details known');
    await b.post('/creators/disconnect');
    await t.drain();
    expect(await mine()).toMatchObject({ board: { saves: [], link_count: 1 }, links: [{ state: 'link_only', author: 'fake.said.the.file' }] });
  });

  it('only ever matches Instagram posts, and only those somebody still has', async () => {
    await start();
    await save(reel('1001', 'FAKEa'), 'FAKE_LEFT');
    await deleteSave('FAKE_LEFT');
    const userId = await upsertUser(t.asDb, 'FAKE_READER');
    for (const link of ['https://fakepages.com/reel/FAKEa/', 'https://fakepages.com/1001']) await saveLink(t.asDb, { extractPost: async () => {} }, userId, link);
    // Not that a page could ever get such a key.
    await t.db.update(postKeys).set({ key: 'ig:code:FAKEunsaved' }).where(eq(postKeys.key, 'url:https://fakepages.com/1001'));
    await connect();
    expect(await matched()).toEqual([]);
    expect(instagram.ownComments).not.toHaveBeenCalled();
  });

  it('keeps two creators apart', async () => {
    await start({ ...ann(), BEN: { username: 'fake.ben', posts: [{ id: '2001', code: 'FAKEb', caption: 'FAKE_BEN_CAPTION' }] } });
    await save(reel('1001', 'FAKEa'));
    await save(reel('2001', 'FAKEb', 'Something'));
    const [a, b] = [await connect('ANN'), await connect('BEN')];
    expect(await pageOf(a)).not.toMatch(/FAKE_BEN|fake\.ben|FAKEb\//);
    expect(await pageOf(b)).not.toMatch(/orzo|fake\.ann|FAKEa\//);
    expect(await (await b.go('/creators/export')).text()).not.toMatch(/orzo|fake\.ann/);
    await a.post('/creators/disconnect');
    expect((await a.go('/creators/posts')).headers.get('location')).toBe('/creators');
    expect((await matched()).map((m) => m.mediaId)).toEqual(['2001']);
    expect(await pageOf(b)).toContain('FAKEb/');
  });

  it('a post in two accounts, as when two people post together, stays with who connected first', async () => {
    await start({ ...ann(), BEN: { username: 'fake.ben', posts: [{ id: '1001', code: 'FAKEa', caption: 'FAKE_BEN_CAPTION' }] } });
    await save(reel('1001', 'FAKEa'));
    const [a, b] = [await connect('ANN'), await connect('BEN')];
    expect(await pageOf(a)).toContain('FAKEa/');
    expect(await pageOf(b)).not.toContain('FAKEa/');
    expect(await everything()).not.toContain('FAKE_BEN_CAPTION');
  });
});

describe('filling in', () => {
  it("reads the post again with the full caption and the creator's own comments, and shows before and after", async () => {
    await start();
    const seen = withRecipes();
    await save(reel('1001', 'FAKEa'));
    const b = await connect();
    expect(seen).toEqual([SHORT, `${SHORT}. Boil it.\n\n3 tbsp oil, serves 2`]);
    expect(await everything()).not.toContain('FAKE_FAN');
    const page = await pageOf(b);
    expect(page).toContain('All 3 details known');
    expect(page).toContain('Before you connected: 1 of 3 details known');
    expect(page).not.toContain('http-equiv');
    expect((await t.db.select().from(posts))[0]!.caption).toBe(SHORT); // the post itself is as it was
    // Looking again changes nothing and costs nothing.
    await lookAfterCreators(t.asDb, t.queue, { instagram, encryptionKey: TEST_KEY });
    await t.drain();
    expect(seen).toHaveLength(2);
  });

  it("the real reader gives an amount from the creator's comment their label, and never one from someone else's", async () => {
    await start();
    const claude = fakeClaude(
      { category: 'recipe', title: 'Lemon orzo', summary: null, tags: [], confidence: 'high' }, claimedRecipe({ ingredients: [claimedIngredient('oil', null)] }),
      { category: 'recipe', title: 'Lemon orzo', summary: null, tags: [], confidence: 'high' },
      claimedRecipe({ ingredients: [claimedIngredient('oil', claimedAmount('3 tbsp', 3, 'tbsp', '3 tbsp oil')), claimedIngredient('orzo', claimedAmount('9 tbsp', 9, 'tbsp', '9 tbsp orzo'))] }),
    );
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
    const { run, version } = postExtractor({ ask, askAboutVideo: ask });
    t.setExtractor(run, version);
    await save(reel('1001', 'FAKEa'));
    await connect();
    expect((await current())[0]!.data).toMatchObject({ recipe: { ingredients: [{ name: 'oil', amount: { source: 'creator' } }, { name: 'orzo', amount: { source: 'estimated' } }] } });
  });

  it('gives a collection save its first words, and a link to the post', async () => {
    await start();
    withRecipes();
    await save(collection('1001'));
    const [saver] = await t.db.select().from(users);
    expect((await listSaves(t.asDb, saver!.id)).saves[0]).toMatchObject({ state: 'unreadable', url: undefined });
    const b = await connect();
    expect((await listSaves(t.asDb, saver!.id)).saves[0]).toMatchObject({ state: 'read', url: 'https://www.instagram.com/reel/FAKEa/', title: { value: 'Lemon orzo' } });
    expect(await pageOf(b)).toContain('Before you connected: nothing');
  });

  it('goes through the spending limit', async () => {
    await start(ann(), { everyone: 0, person: 0 });
    t.setExtractor(async (post, job) => { if (post.caption?.includes('serves')) await job.mayPay(); return readRecipe(post.caption); }, 'FAKE-1');
    await save(reel('1001', 'FAKEa'));
    const b = await connect();
    expect(await t.boss.findJobs(READ_LATER)).toHaveLength(1);
    expect((await current())[0]!.creatorPostId).toBeNull();
    expect(await pageOf(b)).toContain('It reads your words tomorrow');
  });

  it('keeps the caption when the comments fail, and does not lose earlier ones', async () => {
    await start();
    await save(reel('1001', 'FAKEa'));
    await connect();
    instagram.ownComments.mockRejectedValueOnce(new Error('Meta answered 500'));
    await connect();
    expect((await t.db.select().from(creatorPosts))[0]).toMatchObject({ caption: `${SHORT}. Boil it.`, comments: ['3 tbsp oil, serves 2'] });
  });

  it('two rows that turn out to be one post keep what the creator said', async () => {
    await start();
    withRecipes();
    await save(collection('1001'), 'FAKE_A');
    await save({ type: 'share', payload: { url: 'https://www.instagram.com/reel/FAKEa/' } }, 'FAKE_B');
    const b = await connect();
    await save(reel('1001', 'FAKEa'), 'FAKE_C');
    expect(await t.db.select().from(posts)).toHaveLength(1);
    expect(await t.db.select().from(creatorPosts)).toHaveLength(1);
    expect(await pageOf(b)).toContain('All 3 details known');
    await b.post('/creators/disconnect');
    await t.drain();
    expect(await current()).toMatchObject([{ creatorPostId: null }]);
  });
});

describe('how many people saved it', () => {
  const people = async (n: number, daysAgo = 2) => { for (let i = 0; i < n; i++) await save(reel('1001', 'FAKEa'), `FAKE_${daysAgo}_${i}`, daysAgo); };
  /** All that a creator gets: the page with its source, and the file. */
  const source = async (b: ReturnType<typeof browser>) => (await pageOf(b)) + (await (await b.go('/creators/export')).text()).replace(/"(posted_at|last_looked_at)":"[^"]*"/g, '');

  it('says only steps: the page is the same for one to four people, and for five to nine', async () => {
    await start();
    withRecipes();
    await people(1);
    const b = await connect();
    const pages: string[] = [];
    for (let n = 1; n <= 10; n++) { await people(n); await morning(); pages.push(await source(b)); }
    expect(new Set(pages.slice(0, 4)).size).toBe(1);
    expect(new Set(pages.slice(4, 9)).size).toBe(1);
    expect([pages[0], pages[4], pages[9]].map((page) => /Saved by ([^<]*) people/.exec(page!)![1])).toEqual(['fewer than 5', '5 or more', '10 or more']);
    expect(pages[0]).toContain('"saved_by":"fewer than 5"');
  });

  it("says nothing on the day somebody saves a post, also when the creator connects again: it's as if nobody had", async () => {
    await start();
    withRecipes();
    const b = await connect();
    const nobody = await source(b);
    await save(reel('1001', 'FAKEa'), 'FAKE_FRIEND', 0);
    await connect('ANN', b);
    expect(await source(b)).toBe(nobody);
    expect(nobody).toContain('There is no post here yet.');
    await morning(1);
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
  });

  it('a post stays the day its last save is deleted, and is gone the next', async () => {
    await start();
    withRecipes();
    await people(1);
    const b = await connect();
    const before = await source(b);
    await deleteSave('FAKE_2_0');
    await connect('ANN', b);
    await morning();
    expect(await source(b)).toBe(before);
    await morning(1);
    expect(await pageOf(b)).toContain('There is no post here yet.');
    expect(await source(b)).not.toMatch(/FAKEa|orzo/);
  });

  it('falls back a step the next day, not at once', async () => {
    await start();
    await people(5);
    const b = await connect();
    await deleteSave('FAKE_2_0');
    await morning();
    expect(await pageOf(b)).toContain('Saved by 5 or more people');
    await morning(1);
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
  });

  it('does not move when someone saves again, or deletes their account', async () => {
    await start();
    withRecipes();
    await people(5);
    const b = await connect();
    const before = await source(b);
    await deleteSave('FAKE_2_0');
    await save(reel('1001', 'FAKEa'), 'FAKE_2_0', 0);
    const [gone] = await t.db.select().from(users).where(eq(users.igSenderId, 'FAKE_2_1'));
    await deletePerson(t.asDb, { userId: gone!.id }, null);
    expect(await source(b)).toBe(before);
    await morning(1);
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
  });

  it('counts an old save from someone\'s Instagram file from the day Fond got it', async () => {
    await start();
    await people(4);
    const b = await connect();
    await importOld('FAKE_IMPORTER');
    await morning();
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
    await morning(1);
    expect(await pageOf(b)).toContain('Saved by 5 or more people');
  });

  it('counts everyone who has the post, whichever way they saved it, and a person with both ways once', async () => {
    await start();
    for (const who of ['FAKE_A', 'FAKE_B', 'FAKE_C']) await importOld(who, -2);
    await save(collection('1001'), 'FAKE_BOTH_WAYS');
    await importOld('FAKE_BOTH_WAYS', -2);
    const b = await connect();
    expect(await t.db.select().from(creatorPosts)).toHaveLength(2);
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
    await save(collection('1001'), 'FAKE_BY_ID');
    await morning();
    expect(await pageOf(b)).toContain('Saved by 5 or more people');
  });

  it('counts someone who deleted it last week and saves it again from the day after', async () => {
    await start();
    await people(1, 9);
    await deleteSave('FAKE_9_0', soon(-7));
    await save(reel('1001', 'FAKEa'), 'FAKE_9_0', 0);
    const b = await connect();
    expect(await pageOf(b)).toContain('There is no post here yet.');
    await morning(1);
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
  });

  it('the prototype counts up to now, for who tries it on their own Mac', async () => {
    await start();
    await importOld('FAKE_DEMO');
    const b = await connect();
    await morning();
    expect(await pageOf(b)).toContain('There is no post here yet.');
    await lookAfterCreators(t.asDb, t.queue, { instagram, encryptionKey: TEST_KEY, isStandIn: true });
    expect(await pageOf(b)).toContain('Saved by fewer than 5 people');
  });

  it('is explained in the same words on both pages, in the file and in the privacy notice', async () => {
    await start();
    const b = await connect();
    expect(WHAT_CREATORS_SEE).toMatch(/“fewer than 5”.*steps: 5, 10, 25, 50, 100 or more/);
    for (const text of [await (await browser().go('/creators')).text(), await pageOf(b), await (await b.go('/creators/export')).text(), await (await b.go('/privacy')).text()]) expect(text).toContain(WHAT_CREATORS_SEE);
  });

  it('says nothing about who: no names, numbers, notes or times', async () => {
    await start();
    await people(6);
    await t.db.update(users).set({ igUsername: 'fake.saver' });
    await t.db.update(saves).set({ note: 'FAKE_NOTE', category: 'outfit', doneAt: new Date() });
    const b = await connect();
    expect(await source(b)).not.toMatch(/FAKE_2_|fake\.saver|FAKE_NOTE|class="post outfit/);
  });

  it('escapes what the post says', async () => {
    await start({ ANN: { username: 'fake.ann', posts: [{ id: '1001', code: 'FAKEa', caption: '<img src=x onerror=alert(1)>' }] } });
    await save(reel('1001', 'FAKEa', '<script>FAKE</script>'));
    const res = await (await connect()).go('/creators/posts');
    expect(await res.text()).not.toMatch(/<img|<script/);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
  });
});

describe('leaving', () => {
  it('disconnecting deletes everything from their account, and gives back what Fond had found alone', async () => {
    await start();
    const seen = withRecipes();
    await save(reel('1001', 'FAKEa'));
    const b = await connect();
    const traces = [/ANN/, /fake\.ann/, /serves 2/, /Boil it/, /3 tbsp/];
    for (const trace of traces) expect(await everything()).toMatch(trace);
    expect((await b.post('/creators/disconnect')).headers.get('location')).toBe('/creators?notice=disconnected');
    await t.drain();
    const left = await everything();
    for (const trace of traces) expect(left).not.toMatch(trace);
    expect(await current()).toMatchObject([{ category: 'recipe', data: { recipe: { servings: null } } }]);
    expect(await t.db.select().from(saves)).toHaveLength(1);
    expect(seen).toHaveLength(2); // found and kept from before, not read a third time
  });

  it('reads a post again when it had only ever been read with their words', async () => {
    await start();
    const seen = withRecipes();
    await save(reel('1001', 'FAKEa'));
    const b = await connect();
    await t.db.delete(extractions).where(eq(extractions.isCurrent, false));
    await b.post('/creators/disconnect');
    await t.drain();
    expect(seen.at(-1)).toBe(SHORT);
    expect(await current()).toMatchObject([{ creatorPostId: null, status: 'done' }]);
  });

  it('while a post is being read: their words do not come back', async () => {
    await start();
    withRecipes();
    await save(reel('1001', 'FAKEa'));
    let b!: ReturnType<typeof browser>;
    let disconnected = false;
    t.setExtractor(async (post) => {
      if (post.caption?.includes('serves') && !disconnected) { disconnected = true; await b.post('/creators/disconnect'); }
      return readRecipe(post.caption);
    });
    b = browser();
    await connect('ANN', b);
    expect(disconnected).toBe(true);
    await t.client.exec(`update pgboss.job set start_after = now() where state = 'retry'`);
    await t.drain();
    expect(await everything()).not.toMatch(/serves 2|3 tbsp|Boil it/);
    expect(await current()).toMatchObject([{ creatorPostId: null, data: { recipe: { servings: null } } }]);
  });

  const signed = (user_id: string, secret = TEST_SECRET) => {
    const body = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id })).toString('base64url');
    return new URLSearchParams({ signed_request: `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}` });
  };
  const callback = (what: string, body: URLSearchParams) => t.app.request(`https://fond.example/webhooks/meta/${what}`, { method: 'POST', body });

  it.each(['META_ANN', 'ANN'])("Meta's callbacks disconnect them too, by either number (%s)", async (id) => {
    await start();
    await save(reel('1001', 'FAKEa'));
    await connect();
    expect((await callback('deauthorize', signed(id, 'wrong'))).status).toBe(400);
    expect((await callback('deauthorize', signed('SOMEONE_ELSE'))).status).toBe(200);
    expect(await t.db.select().from(creatorAccounts)).toHaveLength(1);
    expect((await callback('deauthorize', signed(id))).status).toBe(200);
    expect(await t.db.select().from(creatorAccounts)).toEqual([]);
    expect(await t.db.select().from(creatorPosts)).toEqual([]);
    instagram.accounts.mockClear();
    await t.queue.syncCreator(newId(), t.asDb);
    await t.drain();
    expect(instagram.accounts).not.toHaveBeenCalled();
  });

  it('a deletion says what was deleted, and mentions creators only to one', async () => {
    await start();
    await save(reel('1001', 'FAKEa'));
    await connect();
    const page = async (id: string) => {
      const { url } = (await (await callback('data-deletion', signed(id))).json()) as { url: string };
      return (await t.app.request(url)).text();
    };
    expect(await page('META_ANN')).toContain('Your Instagram is disconnected from Fond');
    expect(await t.db.select().from(creatorAccounts)).toEqual([]);
    expect(await page('FAKE_SAVER')).not.toMatch(/creator/);
    expect((await t.db.select().from(deletions)).map((d) => d.creator)).toEqual([true, false]);
  });
});

describe('the token', () => {
  const look = async (now?: Date) => { await lookAfterCreators(t.asDb, t.queue, { instagram, encryptionKey: TEST_KEY }, now); await t.drain(); };

  it('is renewed two weeks before it runs out, and not before that', async () => {
    await start();
    await connect();
    await look();
    expect(instagram.renew).not.toHaveBeenCalled();
    await t.db.update(creatorAccounts).set({ tokenExpiresAt: soon(13) });
    await look();
    const [creator] = await t.db.select().from(creatorAccounts);
    expect(decrypt(creator!.accessToken, TEST_KEY)).toBe('TOKEN2_ANN');
    expect(creator!.tokenExpiresAt!.getTime()).toBeGreaterThan(soon(59).getTime());
  });

  it('one that never runs out is left alone', async () => {
    await start();
    instagram.setExpiry(null);
    const b = await connect();
    await look();
    expect(instagram.renew).not.toHaveBeenCalled();
    expect(instagram.accounts).toHaveBeenCalledTimes(2);
    expect(await pageOf(b)).not.toContain('Connect again');
  });

  it('that has run out: Instagram is not asked, the page says so, and connecting again helps', async () => {
    await start();
    const b = await connect();
    await t.db.update(creatorAccounts).set({ tokenExpiresAt: new Date(Date.now() - 1000) });
    instagram.accounts.mockClear();
    const [creator] = await t.db.select().from(creatorAccounts);
    await t.queue.syncCreator(creator!.id, t.asDb);
    await look();
    expect(instagram.accounts).not.toHaveBeenCalled();
    expect(await pageOf(b)).toContain('Connect again');
    expect(await pageOf(await connect('ANN', b))).not.toContain('Connect again');
  });

  it('that Meta refuses counts as run out, and after a month everything goes', async () => {
    await start();
    withRecipes();
    await save(reel('1001', 'FAKEa'));
    const b = await connect();
    instagram.refused.add('TOKEN_ANN');
    await look();
    expect(await pageOf(b)).toContain('Connect again');
    expect(await t.boss.findJobs(SYNC_CREATOR)).not.toContainEqual(expect.objectContaining({ state: 'retry' }));
    await look(soon(FORGET_DAYS - 1));
    expect(await t.db.select().from(creatorAccounts)).toHaveLength(1);
    await look(soon(FORGET_DAYS + 1));
    expect(await t.db.select().from(creatorAccounts)).toEqual([]);
    expect(await current()).toMatchObject([{ creatorPostId: null }]);
  });

  it('a refusal of the old one does not end a new one', async () => {
    await start();
    await connect();
    instagram.accounts.mockImplementationOnce(async () => {
      await t.db.update(creatorAccounts).set({ accessToken: encrypt('TOKEN4_ANN', TEST_KEY) });
      throw new TokenRefused('FAKE');
    });
    await look();
    expect((await t.db.select().from(creatorAccounts))[0]!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());
  });

  it('old sign-ins are cleared away once a day', async () => {
    await start();
    await connect();
    await browser().post('/creators/connect');
    expect(await t.db.select().from(creatorSessions)).toHaveLength(2);
    await cleanUp(t.asDb, soon(1));
    expect(await t.db.select().from(creatorSessions)).toHaveLength(1);
  });
});

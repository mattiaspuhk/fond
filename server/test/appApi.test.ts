import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newLinkCode } from '../src/accounts/accounts.ts';
import { SignInRefused } from '../src/accounts/apple.ts';
import { PAGE_SIZE } from '../src/accounts/savesList.ts';
import { openApiDocument } from '../src/app.ts';
import type { Db } from '../src/db/client.ts';
import { extractions, imports, linkCodes, posts, saves, sessions, users } from '../src/db/schema.ts';
import { loadIphoneAppConfig } from '../src/lib/config.ts';
import { decrypt, encrypt } from '../src/lib/encrypt.ts';
import { newId } from '../src/lib/ids.ts';
import { mapsLink } from '../src/lib/mapsLink.ts';
import { connectAgent, TEST_KEY, testApp } from './helpers.ts';

let t: Awaited<ReturnType<typeof testApp>>;
let db: Db;
/** Apple gives a new refresh token at every sign-in. */
let signIns: number;
/** What Apple was asked to disconnect. */
let disconnected: string[];
// The identity token stands for the person. Checking real ones is in appleSignIn.test.ts.
beforeEach(async () => {
  signIns = 0;
  disconnected = [];
  t = await testApp({ disconnectApple: async (token) => { disconnected.push(token); }, checkSignIn: async ({ identityToken }) => {
    if (identityToken === 'FAKE_REFUSED') throw new SignInRefused('No');
    if (identityToken === 'FAKE_OUTAGE') throw new Error('Apple answered 500');
    return { sub: identityToken, refreshToken: `FAKE_REFRESH_${++signIns}` };
  } });
  db = t.db as unknown as Db;
});
afterEach(async () => { vi.restoreAllMocks(); await t.close(); });

const call = async (method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}) => {
  const res = await t.app.request(path, { method, headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { 'content-type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text && JSON.parse(text)) as any };
};
const askToSignIn = (person: string) => call('POST', '/v1/auth/apple', { body: { identity_token: person, authorization_code: 'FAKE_CODE', nonce: 'FAKE_NONCE_0123456789' } });
const signIn = async (person: string): Promise<string> => (await askToSignIn(person)).body.session_token;
const instagram = async (sender: string, more: Partial<typeof users.$inferInsert> = {}) => (await t.db.insert(users).values({ id: newId(), igSenderId: sender, igUsername: sender.toLowerCase(), ...more }).returning())[0]!;
const savePost = async (userId: string, more: Partial<typeof saves.$inferInsert> = {}, post: Partial<typeof posts.$inferInsert> = {}) => {
  const postId = newId();
  await t.db.insert(posts).values({ id: postId, platform: 'instagram', ...post });
  await t.db.insert(saves).values({ id: newId(), userId, postId, source: 'ig_dm', ...more });
  return postId;
};
const read = (postId: string, more: Partial<typeof extractions.$inferInsert> = {}) => t.db.insert(extractions).values({ id: newId(), postId, status: 'done', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1, ...more });

describe('signing in', () => {
  it('makes an account, and the same one the next time', async () => {
    const first = await askToSignIn('FAKE_ANN');
    expect(first).toMatchObject({ status: 200, body: { me: { save_count: 0 } } });
    expect(await signIn('FAKE_ANN')).not.toBe(first.body.session_token);
    expect(await t.db.select().from(users)).toHaveLength(1);
    expect(await t.db.select().from(sessions)).toHaveLength(2);
  });

  it("keeps Apple's latest token, and neither that nor the session token readable", async () => {
    await signIn('FAKE_ANN');
    const token = await signIn('FAKE_ANN');
    const [[user], kept] = [await t.db.select().from(users), await t.db.select().from(sessions)];
    expect(JSON.stringify(kept)).not.toContain(token);
    expect(user!.appleRefreshToken).not.toContain('FAKE_REFRESH');
    expect(decrypt(user!.appleRefreshToken!, TEST_KEY)).toBe('FAKE_REFRESH_2');
  });

  it('says no when Apple does, and that something broke when it did', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await askToSignIn('FAKE_REFUSED')).toMatchObject({ status: 401, body: { error: 'sign_in_refused' } });
    const res = await t.app.request('/v1/auth/apple', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity_token: 'FAKE_OUTAGE', authorization_code: 'x', nonce: 'FAKE_NONCE_0123456789' }) });
    expect(res.status).toBe(500);
    expect(await t.db.select().from(users)).toEqual([]);
  });

  it('does not repeat a bad request back', async () => {
    expect(await call('POST', '/v1/auth/apple', { body: { identity_token: 'FAKE_SECRET' } })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });
});

describe('without a session', () => {
  it.each([['GET', '/v1/me'], ['PATCH', '/v1/me'], ['DELETE', '/v1/me'], ['GET', '/v1/me/export'], ['GET', '/v1/saves'], ['POST', '/v1/saves'], ['GET', '/v1/saves/x'], ['POST', '/v1/imports'], ['GET', '/v1/imports/x'], ['DELETE', '/v1/session'], ['POST', '/v1/search'], ['GET', '/v1/overview'], ['PATCH', '/v1/saves/x'], ['DELETE', '/v1/saves/x'], ['GET', '/v1/agent-tokens'], ['POST', '/v1/agent-tokens'], ['DELETE', '/v1/agent-tokens/x'], ['POST', '/v1/link/preview'], ['POST', '/v1/link/claim'], ['GET', '/v1/anything']])('%s %s is refused', async (method, path) => {
    for (const token of [undefined, 'FAKE_WRONG']) expect(await call(method, path, { token, ...(method === 'POST' && { body: { code: 'x' } }) })).toMatchObject({ status: 401, body: { error: 'signed_out' } });
  });

  it('signing out ends this one only', async () => {
    const [phone, tablet] = [await signIn('FAKE_ANN'), await signIn('FAKE_ANN')];
    expect(await call('DELETE', '/v1/session', { token: phone })).toMatchObject({ status: 204 });
    expect((await call('GET', '/v1/me', { token: phone })).status).toBe(401);
    expect((await call('GET', '/v1/me', { token: tablet })).status).toBe(200);
  });

  it('nothing under /v1 is kept in a cache', async () => {
    expect((await call('GET', '/v1/me', { token: await signIn('FAKE_ANN') })).headers.get('cache-control')).toBe('no-store');
  });
});

describe('which maps app places open in', () => {
  it('is Apple Maps until they choose, for this person only', async () => {
    const [ann, bob] = [await signIn('FAKE_ANN'), await signIn('FAKE_BOB')];
    const app = async (token: string) => (await call('GET', '/v1/me', { token })).body.maps_app;
    expect(await app(ann)).toBe('apple');
    expect(await call('PATCH', '/v1/me', { token: ann, body: { maps_app: 'google' } })).toMatchObject({ status: 200, body: { save_count: 0, maps_app: 'google' } });
    expect([await app(ann), await app(bob)]).toEqual(['google', 'apple']);
  });

  it.each([{}, { maps_app: 'waze' }, { maps_app: null }])('refuses %j', async (body) => {
    expect(await call('PATCH', '/v1/me', { token: await signIn('FAKE_ANN'), body })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });

  // The app checks its own links against the same file.
  it.each(JSON.parse(readFileSync(new URL('../fixtures/fake/maps-links.json', import.meta.url), 'utf8')) as any[])('$about', ({ place, apple, google }) => {
    expect([mapsLink(place, 'apple'), mapsLink(place, 'google')]).toEqual([apple, google]);
  });
});

describe('linking Instagram', () => {
  const link = (token: string, code: string, step = 'claim') => call('POST', `/v1/link/${step}`, { token, body: { code } });

  it('first shows whose it is, and changes nothing', async () => {
    const bao = await instagram('FAKE_BAO');
    await savePost(bao.id);
    const [token, code] = [await signIn('FAKE_ANN'), await newLinkCode(db, bao.id)];
    expect(await link(token, code, 'preview')).toMatchObject({ status: 200, body: { username: 'fake_bao', save_count: 1 } });
    expect((await call('GET', '/v1/me', { token })).body).toEqual({ save_count: 0, maps_app: 'apple' });
  });

  it('then makes both one person, on every phone they are signed in on', async () => {
    const bao = await instagram('FAKE_BAO', { welcomedAt: new Date() });
    await savePost(bao.id);
    const [phone, tablet] = [await signIn('FAKE_ANN'), await signIn('FAKE_ANN')];
    expect((await call('PATCH', '/v1/me', { token: phone, body: { maps_app: 'google' } })).status).toBe(200);
    const linked = { instagram: { username: 'fake_bao' }, save_count: 1, maps_app: 'google' };
    expect(await link(phone, await newLinkCode(db, bao.id))).toMatchObject({ status: 200, body: linked });
    expect(decrypt((await t.db.select().from(users))[0]!.appleRefreshToken!, TEST_KEY)).toBe('FAKE_REFRESH_2');
    for (const token of [phone, tablet, await signIn('FAKE_ANN')]) expect((await call('GET', '/v1/me', { token })).body).toEqual(linked);
    const [user, ...others] = await t.db.select().from(users);
    expect(others).toEqual([]);
    expect(user).toMatchObject({ id: bao.id, igSenderId: 'FAKE_BAO', appleSub: 'FAKE_ANN', welcomedAt: bao.welcomedAt });
  });

  it('may be asked again by the same person, and by nobody else', async () => {
    const bao = await instagram('FAKE_BAO');
    const code = await newLinkCode(db, bao.id);
    const [ann, bob] = [await signIn('FAKE_ANN'), await signIn('FAKE_BOB')];
    for (let i = 0; i < 2; i++) expect((await link(ann, code)).status).toBe(200);
    for (const step of ['preview', 'claim']) expect(await link(bob, code, step)).toMatchObject({ status: 409, body: { error: 'instagram_taken' } });
    expect((await call('GET', '/v1/me', { token: bob })).body).toEqual({ save_count: 0, maps_app: 'apple' });
  });

  it('refuses a second Instagram account, and leaves both as they were', async () => {
    const [bao, soho] = [await instagram('FAKE_BAO'), await instagram('FAKE_SOHO')];
    const ann = await signIn('FAKE_ANN');
    await link(ann, await newLinkCode(db, bao.id));
    const code = await newLinkCode(db, soho.id);
    for (const step of ['preview', 'claim']) expect(await link(ann, code, step)).toMatchObject({ status: 409, body: { error: 'already_linked' } });
    expect((await t.db.select().from(users).where(eq(users.igSenderId, 'FAKE_SOHO')))[0]!.appleSub).toBeNull();
  });

  it.each(['preview', 'claim'])('%s refuses a code that is unknown, replaced or too old', async (step) => {
    const bao = await instagram('FAKE_BAO');
    const token = await signIn('FAKE_ANN');
    const gone = { status: 410, body: { error: 'link_expired' } };
    expect(await link(token, 'f'.repeat(20), step)).toMatchObject(gone);
    const [old, code] = [await newLinkCode(db, bao.id), await newLinkCode(db, bao.id)];
    expect(await link(token, old, step)).toMatchObject(gone);
    await t.db.update(linkCodes).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await link(token, code, step)).toMatchObject(gone);
    expect(await t.db.select().from(users)).toHaveLength(2);
  });
});

describe('the saves', () => {
  let token: string, me: string;
  beforeEach(async () => {
    token = await signIn('FAKE_ANN');
    me = (await t.db.select().from(users))[0]!.id;
  });
  const list = async (after?: string) => (await call('GET', `/v1/saves${after ? `?after=${after}` : ''}`, { token })).body as { saves: any[]; next?: string };

  it('say what was found and who said it, and nothing we are not sure of', async () => {
    const from = { from: 'caption' };
    const postId = await savePost(me, { savedAt: new Date('2026-12-17T12:00:00Z') }, { url: 'https://www.instagram.com/reel/FAKE/', caption: 'FAKE caption', mediaUrl: 'https://lookaside.fbsbx.com/?signature=FAKE' });
    const bao = { name: 'Bao', source: 'creator', evidence: 'FAKE words', ...from, city: { value: 'London', source: 'estimated', from: null }, country: null, area_hint: { value: 'Soho', source: 'creator', ...from } };
    await read(postId, { category: 'food_place', title: 'Bao', data: { sources: { category: 'estimated', title: 'creator', summary: 'estimated', tags: 'estimated' }, maybe: null, places: [bao], possible: [{ ...bao, name: 'FAKE maybe' }] } });
    expect(await list()).toEqual({ saves: [{
      id: expect.any(String), saved_at: '2026-12-17T12:00:00.000Z', category: 'food_place', state: 'read', done: false, url: 'https://www.instagram.com/reel/FAKE/', title: { value: 'Bao', source: 'creator' },
      places: [{ name: 'Bao', source: 'creator', area: { value: 'Soho', source: 'creator' }, city: { value: 'London', source: 'estimated' } }], tips: [],
    }], link_count: 0 });
  });

  it("come with what's good to know, in our words and without the quotes", async () => {
    const tip = { kind: 'get', text: 'The pork bun', place: 'Bao', source: 'creator', from: 'speech' };
    const details = { line: 'Pork buns by the station', about: 'Buns to eat on the go.', tips: [tip, { ...tip, kind: 'when', text: 'Before noon', place: null }] };
    await read(await savePost(me), { title: 'Bao', data: { sources: {}, places: null, possible: [], details } });
    expect((await list()).saves[0]).toMatchObject({ line: details.line, about: details.about, tips: [{ kind: 'get', text: 'The pork bun', place: 'Bao', source: 'creator' }, { kind: 'when', text: 'Before noon', source: 'creator' }] });
    expect(JSON.stringify(await list())).not.toContain('speech');
    for (const words of ['station', 'eat on the go', 'pork', 'noon']) expect((await call('POST', '/v1/search', { token, body: { words } })).body.saves).toHaveLength(1);
  });

  it('say the summary where the post gave no more, or was read before Fond wrote more down', async () => {
    const tips = [{ kind: 'when', text: 'Before noon', place: null, source: 'creator', from: 'caption' }];
    const shown = async (details?: object) => {
      await t.db.delete(extractions); await t.db.delete(saves);
      await read(await savePost(me), { summary: 'A bun place', data: { sources: {}, places: null, possible: [], details } });
      const [{ line, about }] = (await list()).saves;
      return [line, about];
    };
    expect(await shown()).toEqual(['A bun place', 'A bun place']);
    expect(await shown({ line: null, about: null, tips: [] })).toEqual(['A bun place', 'A bun place']);
    expect(await shown({ line: null, about: null, tips })).toEqual(['Before noon', 'A bun place']);
  });

  it('a title is a guess unless we know better', async () => {
    await read(await savePost(me), { title: 'Bao', data: null });
    expect((await list()).saves[0]).toMatchObject({ title: { value: 'Bao', source: 'estimated' }, state: 'unreadable' });
  });

  it('say how far along they are', async () => {
    const data = { sources: {}, places: null, possible: [] };
    const state = async (rows: Partial<typeof extractions.$inferInsert>[]) => {
      await t.db.delete(extractions); await t.db.delete(saves);
      const postId = await savePost(me);
      for (const row of rows) await read(postId, row);
      return (await list()).saves[0].state;
    };
    expect(await state([])).toBe('reading');
    expect(await state([{ status: 'pending', data }])).toBe('reading');
    expect(await state([{ data }])).toBe('read');
    expect(await state([{ status: 'failed', data }])).toBe('read'); // a later step failed
    expect(await state([{ data: null }])).toBe('unreadable');
    expect(await state([{ status: 'failed', isCurrent: false }])).toBe('unreadable');
  });

  it('say until when reading is paused, only while they wait', async () => {
    const paused = async (waitsUntil: Date, rows: Partial<typeof extractions.$inferInsert>[] = []) => {
      await t.db.delete(extractions); await t.db.delete(saves);
      const postId = await savePost(me, {}, { waitsUntil });
      for (const row of rows) await read(postId, row);
      return (await list()).saves[0].paused_until;
    };
    const [later, before] = [new Date(Date.now() + 3_600_000), new Date(Date.now() - 1000)];
    expect(await paused(later)).toBe(later.toISOString());
    expect(await paused(later, [{ status: 'pending', isCurrent: false }])).toBe(later.toISOString());
    expect(await paused(before)).toBeUndefined();
    expect(await paused(later, [{ data: { sources: {}, places: null, possible: [] } }])).toBeUndefined(); // someone else's money read it
  });

  it('are being read, not unreadable, when an earlier try found nothing and the next one is paused', async () => {
    const waitsUntil = new Date(Date.now() + 3_600_000);
    for (const row of [{ status: 'failed', isCurrent: false }, { status: 'failed', data: null }, { data: null }] as const) {
      await t.db.delete(extractions); await t.db.delete(saves);
      await read(await savePost(me, {}, { waitsUntil }), row);
      expect((await list()).saves[0]).toMatchObject({ state: 'reading', paused_until: waitsUntil.toISOString() });
    }
  });

  it('come with their recipe, whose every value is, and without the quotes', async () => {
    const given = { source: 'creator', from: 'caption' };
    const recipe = {
      servings: { value: 4, value_max: 6, makes: null, ...given }, total_minutes: { value: 20, source: 'estimated', from: null },
      ingredients: [
        { name: 'miso', ...given, part: 'glaze', preparation: null, optional: false, amount: { text: '2 tbsp', quantity: 2, quantity_max: null, unit: 'tbsp', evidence: 'FAKE quote', source: 'website', from: 'website' } },
        { name: 'sesame', ...given, part: null, preparation: 'toasted', optional: true, amount: null },
      ],
      steps: [{ text: 'Stir.', ...given }], website_url: 'https://fakekitchen.com/miso',
    };
    await read(await savePost(me), { category: 'recipe', title: 'Miso aubergine', data: { sources: {}, places: null, possible: [], recipe } });
    const [save] = (await list()).saves;
    expect(save.recipe).toEqual({
      servings: { value: 4, up_to: 6, source: 'creator' }, minutes: { value: 20, source: 'estimated' },
      ingredients: [
        { name: 'miso', source: 'creator', part: 'glaze', amount: { value: '2 tbsp', source: 'website' }, optional: false },
        { name: 'sesame', source: 'creator', preparation: 'toasted', optional: true },
      ],
      steps: [{ value: 'Stir.', source: 'creator' }], website_url: 'https://fakekitchen.com/miso',
    });
    expect((await call('POST', '/v1/search', { token, body: { words: 'sesame' } })).body.saves).toHaveLength(1);
    const theirs = await savePost((await instagram('FAKE_BAO')).id);
    await read(theirs, { category: 'recipe', data: { sources: {}, places: null, possible: [], recipe } });
    expect((await list()).saves).toHaveLength(1);
  });

  it("use the person's own category, and leave out deleted saves and other people's", async () => {
    await read(await savePost(me, { category: 'recipe' }), { category: 'food_place' });
    await savePost(me, { deletedAt: new Date() });
    await savePost((await instagram('FAKE_BAO')).id);
    expect((await list()).saves.map((s) => s.category)).toEqual(['recipe']);
    expect((await call('GET', '/v1/me', { token })).body.save_count).toBe(1);
  });

  it('come in pages, newest first, each once, also when saved at the same moment', async () => {
    const at = new Date('2026-12-17T12:00:00Z');
    for (let i = 0; i < PAGE_SIZE + 3; i++) await savePost(me, { savedAt: i === 0 ? new Date(+at - 1000) : at }); // so the first page ends between two of the same moment
    const first = await list();
    const second = await list(first.next!);
    expect([first.saves.length, second.saves.length, second.next]).toEqual([PAGE_SIZE, 3, undefined]);
    const all = [...first.saves, ...second.saves];
    expect(new Set(all.map((s) => s.id)).size).toBe(PAGE_SIZE + 3);
    expect(all.map((s) => s.saved_at)).toEqual(all.map((s) => s.saved_at).sort().reverse());
  });

  it("cannot be paged from someone else's save", async () => {
    await savePost(me, { savedAt: new Date(0) });
    await savePost((await instagram('FAKE_BAO')).id);
    const [theirs] = (await t.db.select().from(saves)).filter((s) => s.userId !== me);
    expect(await list(theirs!.id)).toEqual({ saves: [] });
    expect((await call('GET', '/v1/saves?after=nonsense', { token })).status).toBe(400);
  });
});

describe('finding saves again', () => {
  let token: string, me: string, minutes: number;
  beforeEach(async () => {
    token = await signIn('FAKE_ANN');
    me = (await t.db.select().from(users))[0]!.id;
    minutes = 0;
  });
  const place = (name: string, city?: string, more: object = {}) => ({ name, source: 'creator', area_hint: null, country: null, city: city ? { value: city, source: 'creator' } : null, ...more });
  /** Each one is older than the one before. */
  const add = async (title: string | null, { places = [], save = {}, ...found }: { places?: object[]; save?: Partial<typeof saves.$inferInsert> } & Partial<typeof extractions.$inferInsert> = {}, user = me) => {
    const postId = await savePost(user, { savedAt: new Date(Date.UTC(2026, 11, 17) - ++minutes * 60_000), ...save });
    await read(postId, { title, category: 'food_place', data: { sources: {}, places, possible: [place('FAKE maybe', 'Oslo')] }, ...found });
  };
  const search = async (body: object) => (await call('POST', '/v1/search', { token, body })).body as { saves: any[]; next?: string };
  const found = async (body: object) => (await search(body)).saves.map((s) => s.title?.value);

  it('looks in everything the save says, at the start of words, whatever the accents', async () => {
    await add('Noodles', { places: [place('Café Ñandú', 'Málaga', { country: { value: 'Spain', source: 'estimated' }, area_hint: { value: 'Soho', source: 'creator' } })], summary: 'Worth the queue', tags: ['late night'], save: { note: "Anna's birthday" } });
    await add('Something else', { category: 'recipe' });
    for (const words of ['nood', 'cafe nandu', 'MALAGA', 'spain noodles', 'soho', 'queue', 'late', 'annas', "anna's", 'food', '  Noodle, café! ']) expect([words, await found({ words })]).toEqual([words, ['Noodles']]);
    for (const words of ['oodles', 'noodles paris', 'maybe', 'oslo', '🍜']) expect([words, await found({ words })]).toEqual([words, []]);
    expect(await found({ words: 'recipes' })).toEqual(['Something else']);
  });

  it('finds one more, and words inside languages without spaces', async () => {
    await add('A viewpoint', { places: [place('渋谷の喫茶店')] });
    expect([await found({ words: 'viewpoints' }), await found({ words: '喫茶' })]).toEqual([['A viewpoint'], ['A viewpoint']]);
  });

  it('puts those with the words in their name first, then the newest', async () => {
    await add('Dinner', { summary: 'ramen' });
    await add('Ramen one');
    await add('Ramen two');
    expect(await found({ words: 'ramen' })).toEqual(['Ramen one', 'Ramen two', 'Dinner']);
  });

  it("by category, which is the person's own, and by city, together with words", async () => {
    await add('A', { places: [place('Bao', 'London')] });
    await add('B', { places: [place('Bar', 'london'), place('Baz', 'Porto')], save: { category: 'recipe' } });
    await add('C', { places: [place('Bao', 'Londonderry')] });
    expect(await found({ category: 'recipe' })).toEqual(['B']);
    expect(await found({ city: 'London' })).toEqual(['A', 'B']);
    expect(await found({ city: 'London', category: 'food_place', words: 'bao' })).toEqual(['A']);
  });

  it("leaves out deleted ones, ones still being read and other people's", async () => {
    await add('Ramen', { save: { deletedAt: new Date() } });
    await add('Ramen', { status: 'pending' });
    await add('Ramen', {}, (await instagram('FAKE_BAO')).id);
    expect(await search({ words: 'ramen' })).toEqual({ saves: [] });
    expect((await call('GET', '/v1/overview', { token })).body).toEqual({ categories: [], cities: [] });
  });

  it('comes in pages that go on after the last save was deleted', async () => {
    for (let i = 0; i < PAGE_SIZE + 2; i++) await add(i % 2 ? `Ramen ${i}` : `Dinner ${i}`, { summary: 'ramen' });
    const first = await search({ words: 'ramen' });
    await t.db.update(saves).set({ deletedAt: new Date() }).where(eq(saves.id, first.next!));
    const second = await search({ words: 'ramen', after: first.next });
    expect([first.saves.length, second.saves.length, second.next]).toEqual([PAGE_SIZE, 2, undefined]);
    expect(new Set([...first.saves, ...second.saves].map((s) => s.id)).size).toBe(PAGE_SIZE + 2);
    expect(await search({ words: 'ramen', after: newId() })).toEqual({ saves: [] });
  });

  it('counts categories and cities, each save once, and says how many cities are guesses', async () => {
    const guessed = { city: { value: 'London', source: 'estimated' } };
    await add('A', { places: [place('Bao', undefined, guessed), place('Bar', 'london')] }); // the creator said it for one
    await add('B', { places: [place('Bao', undefined, guessed)] });
    await add('C', { places: [place('Casa', undefined, { source: 'estimated', city: { value: 'Porto', source: 'estimated' } })], save: { confirmedPlace: 'Casa', category: 'travel_spot' } });
    expect((await call('GET', '/v1/overview', { token })).body).toEqual({
      categories: [{ category: 'food_place', count: 2 }, { category: 'travel_spot', count: 1 }],
      cities: [{ name: 'London', count: 2, probably: 1 }, { name: 'Porto', count: 1, probably: 0 }],
    });
  });

  it('finds a city by its other names and by its parts, and shows the name it was given', async () => {
    const inside = (city: string, country: string) => place('Bao', city, { country: { value: country, source: 'estimated' } });
    await add('The City', { places: [inside('City of London', 'United Kingdom')] });
    await add('Westminster', { places: [inside('City of Westminster', 'England'), inside('London', 'UK')] });
    await add('Greater', { places: [inside('Greater London', 'United Kingdom')] });
    await add('Baixa', { places: [inside('Lisboa', 'Portugal')] });
    await add('Florida', { places: [inside('Naples', 'United States')] });
    const london = ['The City', 'Westminster', 'Greater'];
    expect([await found({ city: 'London' }), await found({ words: 'london' }), await found({ city: 'City of London' })]).toEqual([london, expect.arrayContaining(london), ['The City']]);
    expect([await found({ city: 'Lisbon' }), await found({ words: 'lisbon' }), await found({ city: 'Napoli' })]).toEqual([['Baixa'], ['Baixa'], []]);
    expect((await search({ city: 'London' })).saves.map((s) => s.places.map((p: any) => [p.city.value, p.usual_city]))).toEqual([[['City of London', 'London']], [['City of Westminster', 'London'], ['London', undefined]], [['Greater London', 'London']]]);
    expect((await call('GET', '/v1/overview', { token })).body.cities.map((c: any) => [c.name, c.count])).toEqual([['London', 3], ['Lisboa', 1], ['Naples', 1]]);
  });

  it.each([{}, { words: ' ' }, { words: 'x'.repeat(201) }, { category: 'nonsense' }, { words: 'x', after: 'x' }])('refuses %j', async (body) => {
    expect(await call('POST', '/v1/search', { token, body })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });
});

describe('changing a save', () => {
  let token: string, me: string, id: string, postId: string;
  beforeEach(async () => {
    token = await signIn('FAKE_ANN');
    me = (await t.db.select().from(users))[0]!.id;
    postId = await savePost(me);
    await read(postId, { category: 'food_place', data: { sources: {}, places: [{ name: 'Casa Lume', source: 'estimated' }] } });
    id = (await t.db.select().from(saves))[0]!.id;
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  const change = (body: unknown, save = id) => call('PATCH', `/v1/saves/${save}`, { token, body });
  const remove = (save = id) => call('DELETE', `/v1/saves/${save}`, { token });
  const shown = async () => (await call('GET', '/v1/saves', { token })).body.saves as any[];

  it('moves it for this person only, also when the post is read again, and logs that', async () => {
    const bao = await instagram('FAKE_BAO');
    await t.db.insert(saves).values({ id: newId(), userId: bao.id, postId, source: 'ig_dm' });
    expect((await change({ category: 'recipe' })).status).toBe(204);
    await t.db.update(extractions).set({ category: 'outfit' });
    expect((await shown())[0].category).toBe('recipe');
    expect((await t.db.select().from(saves).where(eq(saves.userId, bao.id)))[0]!.category).toBeNull();
    await change({ category: 'recipe' });
    expect(vi.mocked(console.info).mock.calls).toEqual([[`[moved] post ${postId} from food_place to recipe`]]);
  });

  it('keeps a note and "been there" until they are taken away, each without touching the other', async () => {
    await change({ note: '  Book for\u0000 Anna ' });
    await change({ done: true });
    const [first] = await t.db.select().from(saves);
    await change({ done: true });
    expect((await t.db.select().from(saves))[0]!.doneAt).toEqual(first!.doneAt);
    expect((await shown())[0]).toMatchObject({ note: 'Book for Anna', done: true, category: 'food_place' });
    await change({ note: ' ', done: false });
    const [after] = await shown();
    expect([after.note, after.done]).toEqual([undefined, false]);
  });

  it('a confirmed guess is still not something the creator said, and counts for that place only', async () => {
    const place = async () => (await shown())[0].places[0];
    await change({ confirmed_place: 'Casa Lume' });
    expect(await place()).toEqual({ name: 'Casa Lume', source: 'estimated', confirmed: true });
    await t.db.update(extractions).set({ data: { sources: {}, places: [{ name: 'Casa Nova', source: 'estimated' }] } });
    expect(await place()).toEqual({ name: 'Casa Nova', source: 'estimated' });
    await t.db.update(extractions).set({ data: { sources: {}, places: [{ name: 'Casa Lume', source: 'estimated' }] } });
    await change({ confirmed_place: '' });
    expect(await place()).toEqual({ name: 'Casa Lume', source: 'estimated' });
  });

  describe('putting a place right', () => {
    const place = async () => (await shown())[0].places[0];
    const found = (...places: object[]) => t.db.update(extractions).set({ data: { sources: {}, places } });
    const guessed = (value: string) => ({ value, source: 'estimated' }), stated = (value: string) => ({ value, source: 'creator' });
    const casa = { name: 'Casa Lume', source: 'estimated', area_hint: guessed('Ribeira'), city: guessed('Porto'), country: guessed('Portugal') };
    const right = { found_name: 'Casa Lume', name: ' Bao\u0000 ', city: 'London', apple_place_id: 'IFAKE1' };

    it('shows what they said as theirs, without the guesses about the wrong place, and can go back', async () => {
      await found(casa);
      const before = await place();
      expect((await change({ place: right })).status).toBe(204);
      expect(await place()).toEqual({ name: 'Bao', source: 'user', city: { value: 'London', source: 'user' }, found_name: 'Casa Lume', apple_place_id: 'IFAKE1' });
      await change({ place: { found_name: 'Casa Lume', name: 'Bao', city: 'Porto' } }); // same city, so the country still fits
      expect(await place()).toEqual({ name: 'Bao', source: 'user', city: { value: 'Porto', source: 'user' }, country: guessed('Portugal'), found_name: 'Casa Lume' });
      await change({ place: { found_name: 'Casa Lume' } });
      expect(await place()).toEqual(before);
    });

    it("keeps the creator's words the creator's, and never adds that label", async () => {
      await found({ name: 'Bao', source: 'creator', area_hint: stated('Soho'), city: guessed('Leeds') });
      await change({ place: { found_name: 'Bao', name: 'bao', city: 'London', apple_place_id: 'IFAKE1' } });
      expect(await place()).toMatchObject({ name: 'Bao', source: 'creator', area: stated('Soho'), city: { value: 'London', source: 'user' }, apple_place_id: 'IFAKE1' });
      await change({ place: { found_name: 'Bao', name: 'Buns' } });
      expect(await place()).toEqual({ name: 'Buns', source: 'user', area: stated('Soho'), found_name: 'Bao' });
    });

    it('saying that it is this one keeps the country when there was no city', async () => {
      await found({ name: 'Cadini', source: 'estimated', country: guessed('Italy') });
      await change({ place: { found_name: 'Cadini', name: 'Cadini', apple_place_id: 'IFAKE1' } });
      expect(await place()).toEqual({ name: 'Cadini', source: 'user', country: guessed('Italy'), found_name: 'Cadini', apple_place_id: 'IFAKE1' });
      await change({ place: { found_name: 'Cadini', name: 'Bao', apple_place_id: 'IFAKE1' } });
      expect((await place()).country).toBeUndefined();
    });

    it('fixing only the city leaves the name a guess', async () => {
      await found(casa);
      await change({ place: { found_name: 'Casa Lume', city: 'Lisbon' } });
      expect(await place()).toEqual({ name: 'Casa Lume', source: 'estimated', city: { value: 'Lisbon', source: 'user' }, found_name: 'Casa Lume' });
    });

    it('stays when the post is read again and something else is found', async () => {
      await change({ place: right });
      await found({ name: 'Casa Nova', source: 'estimated' });
      expect((await shown())[0].places.map((p: any) => p.name)).toEqual(['Bao']);
      await found({ name: 'Casa Nova', source: 'estimated' }, { name: 'Tasca', source: 'creator' });
      expect((await shown())[0].places.map((p: any) => p.name)).toEqual(['Casa Nova', 'Tasca', 'Bao']);
      await found();
      expect((await shown())[0].places.map((p: any) => p.name)).toEqual(['Bao']);
    });

    it('changes one place of several, and can go back', async () => {
      await found({ name: 'Tasca', source: 'creator', city: stated('Porto') }, casa);
      const [tasca, before] = (await shown())[0].places;
      await change({ place: right });
      expect((await shown())[0].places).toEqual([tasca, expect.objectContaining({ name: 'Bao', apple_place_id: 'IFAKE1' })]);
      await change({ place: { found_name: 'Tasca', name: 'Tasca', city: 'Porto', apple_place_id: 'IFAKE2' } });
      expect((await shown())[0].places).toMatchObject([{ name: 'Tasca', source: 'creator', city: stated('Porto'), apple_place_id: 'IFAKE2' }, { name: 'Bao' }]);
      for (const found_name of ['Tasca', 'Casa Lume']) await change({ place: { found_name } });
      expect((await shown())[0].places).toEqual([tasca, before]);
    });

    it('tells two places of the same name apart', async () => {
      const branch = (city?: string) => ({ name: 'Lumo', source: 'creator', ...(city && { city: stated(city) }) });
      await found(branch('Hamburg'), branch('Berlin'), branch('Berlin'), branch());
      const before = (await shown())[0].places;
      expect(before.map((p: any) => p.found_name)).toEqual(['Lumo, Hamburg', 'Lumo, Berlin', 'Lumo, Berlin 2', 'Lumo']);
      await change({ place: { found_name: 'Lumo, Berlin', name: 'Lumo', city: 'Berlin', apple_place_id: 'IFAKE1' } });
      expect((await shown())[0].places.map((p: any) => p.apple_place_id)).toEqual([undefined, 'IFAKE1', undefined, undefined]);
      await change({ place: { found_name: 'Lumo, Berlin' } });
      expect((await shown())[0].places).toEqual(before);
    });

    it('finds its place when the post is read again and has two of that name', async () => {
      const [london, leeds] = ['London', 'Leeds'].map((city) => ({ name: 'Casa Lume', source: 'creator', city: stated(city) }));
      await found(casa);
      await change({ place: { ...right, city: 'Leeds' } });
      const names = async () => (await shown())[0].places.map((p: any) => [p.name, p.city.value, p.found_name]);
      await found(london!, leeds!);
      expect(await names()).toEqual([['Casa Lume', 'London', 'Casa Lume, London'], ['Bao', 'Leeds', 'Casa Lume']]);
      await change({ place: right }); // no longer in either city, so it's the first
      expect(await names()).toEqual([['Bao', 'London', 'Casa Lume'], ['Casa Lume', 'Leeds', 'Casa Lume, Leeds']]);
      await change({ place: { found_name: 'Casa Lume, Leeds', name: 'Buns', city: 'Leeds' } });
      expect(await names()).toEqual([['Bao', 'London', 'Casa Lume'], ['Buns', 'Leeds', 'Casa Lume, Leeds']]);
      for (const found_name of ['Casa Lume', 'Casa Lume, Leeds']) await change({ place: { found_name } });
      expect(await names()).toEqual([['Casa Lume', 'London', 'Casa Lume, London'], ['Casa Lume', 'Leeds', 'Casa Lume, Leeds']]);
    });

    it('finds its place when only one of two of that name is left', async () => {
      const [london, leeds] = ['London', 'Leeds'].map((city) => ({ name: 'Lumo', source: 'creator', city: stated(city) }));
      await found(london!, leeds!);
      await change({ place: { found_name: 'Lumo, Leeds', name: 'Bao', city: 'Leeds' } });
      const names = async () => (await shown())[0].places.map((p: any) => p.name);
      await found(leeds!, { name: 'Tasca', source: 'creator' });
      expect(await names()).toEqual(['Bao', 'Tasca']);
      await found(london!, { name: 'Tasca', source: 'creator' }); // not the one that was put right
      expect(await names()).toEqual(['Lumo', 'Tasca', 'Bao']);
    });

    it('fixing only the city is not forgotten either', async () => {
      await found(casa);
      await change({ place: { found_name: 'Casa Lume', city: 'Lisbon' } });
      await found({ ...casa, city: guessed('Porto') }, { ...casa, city: guessed('Lisbon') });
      expect((await shown())[0].places.map((p: any) => p.city)).toEqual([guessed('Porto'), { value: 'Lisbon', source: 'user' }]);
    });

    it('"yes, it is" about a name counts for no place when there turn out to be two', async () => {
      await found(casa);
      await change({ confirmed_place: 'Casa Lume' });
      expect((await place()).confirmed).toBe(true);
      await found(casa, { ...casa, city: guessed('Lisbon') });
      expect((await shown())[0].places.map((p: any) => p.confirmed)).toEqual([undefined, undefined]);
    });

    it('is only in their own save', async () => {
      const other = await signIn('FAKE_BAO');
      const them = (await t.db.select().from(users)).find((u) => u.id !== me)!;
      await t.db.insert(saves).values({ id: newId(), userId: them.id, postId, source: 'ig_dm' });
      await change({ place: right });
      expect((await call('GET', '/v1/saves', { token: other })).body.saves[0].places).toEqual([{ name: 'Casa Lume', source: 'estimated' }]);
      expect(await call('PATCH', `/v1/saves/${id}`, { token: other, body: { place: right } })).toMatchObject({ status: 404 });
    });

    it('is what search and the city counts go by', async () => {
      await found(casa);
      await change({ place: right });
      const search = async (words: string) => (await call('POST', '/v1/search', { token, body: { words } })).body.saves.length;
      expect([await search('bao london'), await search('lume'), await search('porto')]).toEqual([1, 0, 0]);
      expect((await call('GET', '/v1/overview', { token })).body.cities).toEqual([{ name: 'London', count: 1, probably: 0 }]);
    });
  });

  it('deletes it, and deleting again changes nothing', async () => {
    expect((await remove()).status).toBe(204);
    const [first] = await t.db.select().from(saves);
    expect((await remove()).status).toBe(204);
    expect((await t.db.select().from(saves))[0]!.deletedAt).toEqual(first!.deletedAt);
    expect(await shown()).toEqual([]);
    expect(await change({ done: true })).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });

  it("never touches someone else's, and doesn't say that it exists", async () => {
    const theirPost = await savePost((await instagram('FAKE_BAO')).id);
    const [theirs] = await t.db.select().from(saves).where(eq(saves.postId, theirPost));
    for (const save of [theirs!.id, newId()]) for (const answer of [await change({ note: 'FAKE' }, save), await remove(save)]) expect(answer).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect((await t.db.select().from(saves).where(eq(saves.postId, theirPost)))[0]).toEqual(theirs);
  });

  it.each([{}, { category: 'nonsense' }, { note: 'x'.repeat(2001) }, { done: 'yes' }, { user_id: 'x' }, { place: { name: 'Bao' } }, { place: { found_name: 'x', apple_place_id: 'IFAKE1' } }])('refuses %j', async (body) => {
    expect(await change(body)).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });
});

describe('tokens for agents', () => {
  let token: string;
  beforeEach(async () => { token = await signIn('FAKE_ANN'); });
  const make = (name: unknown) => call('POST', '/v1/agent-tokens', { token, body: { name } });
  const list = async (as = token) => (await call('GET', '/v1/agent-tokens', { token: as })).body.tokens;

  it('shows a new one once, and after that only its name', async () => {
    const { status, body } = await make(' Claude Code ');
    expect([status, body]).toEqual([200, { token: expect.stringMatching(/^fond_pat_/), saved: { id: expect.any(String), name: 'Claude Code', created_at: expect.any(String) } }]);
    await make('Second');
    expect(await list()).toEqual([expect.objectContaining({ name: 'Second' }), body.saved]);
    await t.app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${body.token}` } });
    expect((await list())[1].last_used_at).toEqual(expect.any(String));
  });

  it('a revoked one is gone, and stops working', async () => {
    const { body } = await make('Claude Code');
    const mcp = async () => (await t.app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${body.token}` } })).status;
    expect(await mcp()).not.toBe(401);
    for (let i = 0; i < 2; i++) expect((await call('DELETE', `/v1/agent-tokens/${body.saved.id}`, { token })).status).toBe(204);
    expect([await mcp(), await list()]).toEqual([401, []]);
  });

  it("are their own: nobody else sees or revokes them, and they don't open the app's API", async () => {
    const { body } = await make('Claude Code');
    const bob = await signIn('FAKE_BOB');
    expect(await list(bob)).toEqual([]);
    for (const id of [body.saved.id, newId()]) expect(await call('DELETE', `/v1/agent-tokens/${id}`, { token: bob })).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await list()).toHaveLength(1);
    expect((await call('GET', '/v1/me', { token: body.token })).status).toBe(401);
  });

  it.each(['', '  ', 'x'.repeat(101), 'a\u0000', undefined])('refuses the name %j', async (name) => {
    expect(await make(name)).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });
});

describe('links that open the app', () => {
  it('Apple can read which app they belong to', async () => {
    const res = await t.app.request('/.well-known/apple-app-site-association');
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.json()).toEqual({ applinks: { details: [{ appIDs: ['FAKETEAM01.example.fake.fond'], components: [{ '/': '/l/*' }] }] } });
  });

  it('without the app there is a page that does not repeat the code', async () => {
    const res = await t.app.request('/l/FAKE_CODE');
    expect([res.status, res.headers.get('referrer-policy')]).toEqual([200, 'no-referrer']);
    expect(await res.text()).not.toContain('FAKE_CODE');
  });
});

it('is off until there is an app', async () => {
  const off = await testApp();
  for (const path of ['/v1/me', '/l/x', '/.well-known/apple-app-site-association']) expect((await off.app.request(path)).status).toBe(404);
  await off.close();
});

it('openapi.json never lets a field be null, because a null is lost next to a named schema', () => {
  expect(JSON.stringify(openApiDocument(t.app))).not.toContain('null');
});

it.each(['../openapi.json', '../../ios/FondKit/Sources/FondKit/openapi.json'])('%s is up to date. If not: pnpm openapi', (file) => {
  expect(JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))).toEqual(JSON.parse(JSON.stringify(openApiDocument(t.app))));
});

it('an encrypted token reads back only with the right key and untouched', () => {
  const sealed = encrypt('FAKE_REFRESH', TEST_KEY);
  expect(decrypt(sealed, TEST_KEY)).toBe('FAKE_REFRESH');
  expect(encrypt('FAKE_REFRESH', TEST_KEY)).not.toBe(sealed);
  expect(() => decrypt(sealed, Buffer.alloc(32, 8))).toThrow();
  const changed = Buffer.from(sealed, 'base64');
  changed[changed.length - 1]! ^= 1;
  expect(() => decrypt(changed.toString('base64'), TEST_KEY)).toThrow();
});

describe('settings', () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const set = (more: Record<string, string> = {}) => {
    for (const [name, value] of Object.entries({ APPLE_BUNDLE_ID: 'example.fake.fond', APPLE_TEAM_ID: 'FAKETEAM01', APPLE_SIWA_KEY_ID: 'FAKEKEY001', APPLE_SIWA_PRIVATE_KEY: 'line 1\\nline 2', TOKEN_ENCRYPTION_KEY: TEST_KEY.toString('base64'), ...more })) vi.stubEnv(name, value);
    return loadIphoneAppConfig();
  };
  it('are all needed once the app has a bundle ID', () => {
    expect(set({ APPLE_BUNDLE_ID: '' })).toBeNull();
    expect(set()).toEqual({ bundleId: 'example.fake.fond', teamId: 'FAKETEAM01', keyId: 'FAKEKEY001', privateKey: 'line 1\nline 2', encryptionKey: TEST_KEY });
    expect(() => set({ APPLE_TEAM_ID: '' })).toThrow('APPLE_TEAM_ID');
    expect(() => set({ TOKEN_ENCRYPTION_KEY: 'c2hvcnQ=' })).toThrow('32 bytes');
  });
});

describe('leaving', () => {
  it("the export holds what the app shows of their own, their agents, and nothing of anyone else's", async () => {
    const [ann, bob] = [await signIn('FAKE_ANN'), await signIn('FAKE_BOB')];
    const everyone = await t.db.select().from(users);
    const [annId, bobId] = ['FAKE_ANN', 'FAKE_BOB'].map((sub) => everyone.find((u) => u.appleSub === sub)!.id);
    await t.db.update(users).set({ igSenderId: 'FAKE_SENDER_ANN', igUsername: 'fake.ann', mapsApp: 'google' }).where(eq(users.id, annId!));
    const shared = await savePost(annId!, { note: 'FAKE_NOTE_ANN' }, { caption: 'FAKE caption' });
    const from = { source: 'creator', from: 'caption' };
    await read(shared, { title: 'Bao', data: { sources: {}, places: null, possible: [], recipe: { servings: null, total_minutes: null, ingredients: [{ name: 'flour', ...from, part: null, preparation: null, optional: false, amount: { text: '500 g', ...from } }], steps: [], website_url: null } } });
    await savePost(annId!, { note: 'FAKE_NOTE_DELETED', deletedAt: new Date() });
    await t.db.insert(saves).values({ id: newId(), userId: bobId!, postId: shared, source: 'ig_dm', note: 'FAKE_NOTE_BOB' });
    const page = await savePost(annId!, { source: 'share_sheet', savedAt: new Date('2026-12-02') }, { platform: 'web', url: 'https://fakekitchen.com/bao' });
    await read(page, { data: { sources: {}, places: [{ name: 'Bao Example', source: 'website', city: null, country: null, area_hint: null, address: { value: '1 Fake Street', source: 'website' } }], possible: [], page: { url: 'https://fakekitchen.com/bao', image: null } } });
    await savePost(annId!, { source: 'import', authorHandle: 'fake.kitchen', savedAt: new Date('2023-07-22') }, { url: 'https://www.instagram.com/p/FAKE/' });
    const count = { total: 2, skipped: 0 };
    const [brought, going] = [newId(), newId()];
    await t.db.insert(imports).values([
      { id: brought, userId: annId!, status: 'done', ...count, done: 2, added: 1, createdAt: new Date('2026-12-01'), finishedAt: new Date('2026-12-01') },
      { id: going, userId: annId!, status: 'saving', ...count, links: [{ url: 'https://www.instagram.com/p/FAKE_WAITING/' }], createdAt: new Date('2026-12-02') }, { id: newId(), userId: bobId!, status: 'done', ...count },
    ]);
    const { body: agent } = await call('POST', '/v1/agent-tokens', { token: ann, body: { name: 'FAKE agent' } });
    const { access, refresh } = await connectAgent(db, annId!, 'FAKE signed in');
    await connectAgent(db, bobId!, 'FAKE agent of BOB');

    const { status, headers, body } = await call('GET', '/v1/me/export', { token: ann });
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('no-store');
    const lists = await Promise.all(['', '?only=links'].map(async (which) => (await call('GET', `/v1/saves${which}`, { token: ann })).body.saves));
    expect(body).toEqual({
      exported_at: expect.any(String), account_made_at: expect.any(String), instagram: { username: 'fake.ann' }, maps_app: 'google',
      saves: lists.flat(), agents: [{ id: agent.saved.id, name: 'FAKE agent', created_at: expect.any(String) }],
      imports: [
        { id: going, status: 'saving', total: 2, done: 0, added: 0, known: 0, skipped: 0, started_at: '2026-12-02T00:00:00.000Z' },
        { id: brought, status: 'done', total: 2, done: 2, added: 1, known: 0, skipped: 0, started_at: '2026-12-01T00:00:00.000Z', finished_at: '2026-12-01T00:00:00.000Z' },
      ],
      agent_connections: [{ id: expect.any(String), name: 'FAKE signed in', site: 'agent.fakecorp.com', created_at: expect.any(String) }],
    });
    expect(body.saves).toMatchObject([{ note: 'FAKE_NOTE_ANN', title: { value: 'Bao' }, recipe: { ingredients: [{ name: 'flour', amount: { value: '500 g', source: 'creator' } }] } },
      { url: 'https://fakekitchen.com/bao', website: { site: 'fakekitchen.com' }, places: [{ name: 'Bao Example', address: { value: '1 Fake Street', source: 'website' } }] }, { url: 'https://www.instagram.com/p/FAKE/', author: 'fake.kitchen', state: 'link_only' }]);
    expect(JSON.stringify(body)).not.toMatch(new RegExp(`BOB|DELETED|WAITING|FAKE_SENDER|${agent.token}|${access}|${refresh}`));
    expect((await call('GET', '/v1/me/export', { token: bob })).body.saves).toMatchObject([{ note: 'FAKE_NOTE_BOB' }]);
  });

  it('the export is not cut into pages', async () => {
    const token = await signIn('FAKE_ANN');
    const [user] = await t.db.select().from(users);
    for (let i = 0; i <= PAGE_SIZE; i++) await savePost(user!.id);
    expect((await call('GET', '/v1/me/export', { token })).body.saves).toHaveLength(PAGE_SIZE + 1);
  });

  it('deleting the account signs out every phone and agent, disconnects Apple, and leaves the others alone', async () => {
    const [phone, tablet, bob] = [await signIn('FAKE_ANN'), await signIn('FAKE_ANN'), await signIn('FAKE_BOB')];
    const { body: agent } = await call('POST', '/v1/agent-tokens', { token: phone, body: { name: 'FAKE agent' } });
    expect(await call('DELETE', '/v1/me', { token: phone })).toMatchObject({ status: 200, body: { left_at_apple: false } });
    expect(disconnected).toEqual(['FAKE_REFRESH_2']);
    for (const token of [phone, tablet]) expect((await call('GET', '/v1/me', { token })).status).toBe(401);
    expect((await t.app.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${agent.token}` } })).status).toBe(401);
    expect((await call('GET', '/v1/me', { token: bob })).status).toBe(200);
    expect((await t.db.select().from(users)).map((u) => u.appleSub)).toEqual(['FAKE_BOB']);
  });
});

describe('adding saves in the app', () => {
  let token: string, me: string;
  beforeEach(async () => {
    token = await signIn('FAKE_ANN');
    me = (await t.db.select().from(users))[0]!.id;
  });
  const upload = async (file: string, headers: Record<string, string> = { authorization: `Bearer ${token}` }) => {
    const res = await t.app.request('/v1/imports', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'content-length': String(Buffer.byteLength(file)), ...headers }, body: file });
    return { status: res.status, body: await res.json() as any };
  };

  it('a link is saved, and asking for it says how far it is', async () => {
    const added = await call('POST', '/v1/saves', { token, body: { link: 'https://fakekitchen.com/orzo' } });
    expect(added).toMatchObject({ status: 200, body: { is_new: true, save: { state: 'reading', url: 'https://fakekitchen.com/orzo', website: { site: 'fakekitchen.com' }, saved_at: expect.any(String) } } });
    const { save } = added.body;
    expect((await call('GET', `/v1/saves/${save.id}`, { token })).body).toEqual(save);
    expect((await call('POST', '/v1/saves', { token, body: { link: 'https://fakekitchen.com/orzo' } })).body).toEqual({ is_new: false, save });
    expect((await call('GET', '/v1/me', { token })).body.save_count).toBe(1);
  });

  it('one from Instagram or TikTok, or no link at all, is refused with the reason', async () => {
    for (const [link, error] of [['https://www.instagram.com/p/FAKE/', 'from_instagram'], ['https://vm.tiktok.com/FAKE/', 'from_tiktok'], ['orzo', 'not_a_link']]) expect(await call('POST', '/v1/saves', { token, body: { link } })).toMatchObject({ status: 422, body: { error } });
    for (const body of [{}, { link: 'x'.repeat(5001) }]) expect(await call('POST', '/v1/saves', { token, body })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });

  it("nobody else's save or import is there", async () => {
    const { body: { save } } = await call('POST', '/v1/saves', { token, body: { link: 'https://fakekitchen.com/orzo' } });
    const { body: { id } } = await upload('{"saved_saved_media":[]}');
    const bob = await signIn('FAKE_BOB');
    for (const path of [`/v1/saves/${save.id}`, `/v1/imports/${id}`, `/v1/saves/${newId()}`, `/v1/imports/${newId()}`]) expect(await call('GET', path, { token: bob }), path).toMatchObject({ status: 404, body: { error: 'not_found' } });
    await call('DELETE', `/v1/saves/${save.id}`, { token });
    expect((await call('GET', `/v1/saves/${save.id}`, { token })).status).toBe(404);
  });

  it('a file is taken and its progress can be asked for', async () => {
    const started = await upload(readFileSync(new URL('../fixtures/fake/instagram-export/current.json', import.meta.url), 'utf8'));
    expect(started).toEqual({ status: 202, body: { id: expect.any(String), status: 'saving', total: 3, done: 0, added: 0, known: 0, skipped: 0 } });
    expect(await call('GET', `/v1/imports/${started.body.id}`, { token })).toMatchObject({ status: 200, body: started.body });
    expect((await t.db.select().from(imports))[0]).toMatchObject({ userId: me });
    expect(JSON.stringify(await t.db.select().from(imports))).not.toContain('caption');
  });

  it('a file that is wrong or too big is refused, and more than 1 MB is fine', async () => {
    expect(await upload('{"likes_media_likes":[]}')).toEqual({ status: 422, body: { error: 'unknown_file' } });
    expect(await upload(JSON.stringify(Array(50_001).fill({})))).toEqual({ status: 422, body: { error: 'too_many_posts' } });
    expect(await upload('{"saved_saved_collections":[]}')).toEqual({ status: 422, body: { error: 'collections_file' } });
    expect((await upload(`{"saved_saved_media":[]}${' '.repeat(2 * 1024 * 1024)}`)).status).toBe(202);
    expect(await upload(' '.repeat(20 * 1024 * 1024 + 1))).toEqual({ status: 413, body: { error: 'too_big' } });
    expect((await upload(' '.repeat(2 * 1024 * 1024), {})).status).toBe(401); // before any of it is read
  });

  it('searching has a limit as well', async () => {
    const search = async () => (await call('POST', '/v1/search', { token, body: { words: 'x' } })).status;
    const all = await Promise.all(Array.from({ length: 121 }, search));
    expect(all.filter((status) => status === 429)).toHaveLength(1);
    expect((await call('GET', '/v1/overview', { token })).status).toBe(200);
  });

  it('so many a minute for each person, and then it says how long to wait', async () => {
    const link = () => call('POST', '/v1/saves', { token, body: { link: 'orzo' } });
    const file = () => t.app.request('/v1/imports', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: 'x' });
    expect((await Promise.all(Array.from({ length: 30 }, link))).every((r) => r.status === 422)).toBe(true);
    expect((await Promise.all(Array.from({ length: 5 }, file))).every((r) => r.status === 422)).toBe(true);
    for (const res of [await link(), await file()]) {
      expect(res.status).toBe(429);
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    expect((await link()).body).toEqual({ error: 'too_many_requests' });
    expect((await call('GET', '/v1/saves', { token })).status).toBe(200);
    expect((await call('POST', '/v1/saves', { token: await signIn('FAKE_BOB'), body: { link: 'orzo' } })).status).toBe(422);
  });
});

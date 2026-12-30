/** Old saves from Instagram's export: reading the file, and saving what is in it. Every file here is FAKE. */
import { readFileSync } from 'node:fs';
import { and, eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimLink, newLinkCode, signIn } from '../src/accounts/accounts.ts';
import { startImport, type Import } from '../src/accounts/addSaves.ts';
import { changeSave } from '../src/accounts/changeSave.ts';
import { listSaves, PAGE_SIZE } from '../src/accounts/savesList.ts';
import { overview, searchSaves } from '../src/accounts/searchSaves.ts';
import { recordShare } from '../src/db/saves.ts';
import { extractions, imports, posts, saves, users } from '../src/db/schema.ts';
import { readExport } from '../src/imports/instagram.ts';
import { GAVE_UP } from '../src/jobs/queue.ts';
import { runImport } from '../src/jobs/runImport.ts';
import { newId } from '../src/lib/ids.ts';
import { testServer } from './helpers.ts';

const file = (name: string) => readFileSync(new URL(`../fixtures/fake/instagram-export/${name}.json`, import.meta.url), 'utf8');
const older = (entries: { code: string; at?: number; by?: string }[]) =>
  JSON.stringify({ saved_saved_media: entries.map(({ code, at = 1_690_000_000, by = 'fake.kitchen' }) => ({ title: by, string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/${code}/`, timestamp: at } } })) });

describe('reading the file', () => {
  it('the older layout, whatever the language of its labels, each post once', () => {
    expect(readExport(file('older'))).toEqual({ skipped: 1, saves: [
      { url: 'https://www.instagram.com/reel/FAKEold01/', savedAt: '2023-07-22T04:26:40.000Z', author: 'fake.kitchen' },
      { url: 'https://www.instagram.com/p/FAKEold02/', savedAt: '2023-03-28T10:40:00.000Z', author: 'fake_soho_eats' },
      { url: 'https://www.instagram.com/p/FAKEold03/', savedAt: '2022-12-02T16:53:20.000Z', author: null },
      { url: 'https://www.instagram.com/reel/FAKEold04/', savedAt: '2022-08-08T23:06:40.000Z', author: null }, // its name was broken text
    ] });
  });

  it('the current layout, and nothing of its captions', () => {
    const read = readExport(file('current'));
    expect(read).toEqual({ skipped: 0, saves: [
      { url: 'https://www.instagram.com/reel/FAKEnew01/', savedAt: '2025-10-09T08:53:20.000Z', author: 'fake.kitchen' },
      { url: 'https://www.instagram.com/p/FAKEnew02/', savedAt: '2025-06-15T15:06:40.000Z', author: 'fake_soho_eats' },
      { url: 'https://www.instagram.com/p/FAKEnew03/', savedAt: '2025-02-19T21:20:00.000Z', author: 'fake_paris' },
    ] });
  });

  it.each([['older-collections'], ['current-collections']])('%s is another file of the export', (name) => expect(readExport(file(name))).toBe('collections_file'));

  it.each([
    ['not JSON', '<html>saved_posts</html>'], ['nothing', ''], ['a number', '1'], ['another object', '{"likes_media_likes":[]}'],
    ['a list of something else', '[{"name":"FAKE"},{"name":"FAKE"}]'], ['entries without a date', '{"saved_saved_media":[{"title":"x","string_map_data":{"Saved on":{"href":"https://www.instagram.com/p/FAKE/"}}}]}'],
    ['a date before Instagram', older([{ code: 'FAKE', at: 1000 }])],
  ])('%s is refused', (_what, text) => expect(readExport(text)).toBe('unknown_file'));

  it('one odd entry is skipped, and an export without saves is an export', () => {
    const { saved_saved_media: entries } = JSON.parse(older([{ code: 'A' }, { code: 'B' }])) as { saved_saved_media: object[] };
    expect(readExport(JSON.stringify({ saved_saved_media: [...entries, { odd: true }] }))).toMatchObject({ saves: [{}, {}], skipped: 1 });
    expect(readExport('\uFEFF{"saved_saved_media":[]}')).toEqual({ saves: [], skipped: 0 });
    expect(readExport('[]')).toEqual({ saves: [], skipped: 0 });
  });

  it('more posts than anyone saves is refused', () => expect(readExport(JSON.stringify(Array(50_001).fill({})))).toBe('too_many_posts'));

  it('a link to another site is never taken', () => {
    const link = (href: string) => JSON.stringify({ saved_saved_media: [{ title: 'x', string_map_data: { a: { href, timestamp: 1_690_000_000 } } }] });
    for (const href of ['https://example.com/p/FAKE/', 'https://instagram.com.example.com/p/FAKE/', 'https://www.instagram.com/fake.kitchen/']) expect(readExport(link(href)), href).toEqual({ saves: [], skipped: 1 });
  });
});

describe('importing', () => {
  let t: Awaited<ReturnType<typeof testServer>>;
  let me: string;
  beforeEach(async () => {
    t = await testServer();
    me = await person('FAKE_ANN');
  });
  afterEach(async () => { vi.restoreAllMocks(); await t.close(); });

  const person = async (igSenderId: string) => (await t.db.insert(users).values({ id: newId(), igSenderId }).returning())[0]!.id;
  const bring = async (text: string, user = me) => {
    const { id } = await startImport(t.asDb, t.queue, user, text) as Import;
    await t.drain();
    return (await t.db.select().from(imports).where(eq(imports.id, id)))[0]!;
  };
  const theirs = (user = me) => t.db.select().from(saves).where(eq(saves.userId, user)).orderBy(saves.savedAt);
  /** What a DM share of this post does. */
  const shared = (code: string, sentAt: Date, senderId = 'FAKE_ANN') => recordShare(t.asDb, { senderId, sentAt, post: {
    platform: 'instagram', shortcode: code, platformPostId: null, url: `https://www.instagram.com/p/${code}/`, keys: [`ig:code:${code}`], mediaKind: null, authorHandle: null, caption: 'FAKE caption: Bao', mediaUrl: null, payload: null,
  } }, 'ig_dm');

  it('saves each post with its own date and creator, and keeps nothing of the file', async () => {
    expect(await bring(file('current'))).toMatchObject({ status: 'done', total: 3, done: 3, added: 3, known: 0, skipped: 0, links: null, finishedAt: expect.any(Date) });
    expect(await theirs()).toMatchObject([
      { source: 'import', savedAt: new Date('2025-02-19T21:20:00Z'), authorHandle: 'fake_paris' },
      { source: 'import', savedAt: new Date('2025-06-15T15:06:40Z'), authorHandle: 'fake_soho_eats' },
      { source: 'import', savedAt: new Date('2025-10-09T08:53:20Z'), authorHandle: 'fake.kitchen' },
    ]);
    const kept = await t.db.select().from(posts);
    expect(kept.every((p) => p.authorHandle === null && p.caption === null && Date.now() - +p.firstSeenAt < 60_000)).toBe(true); // anyone can write a file like this
    expect(JSON.stringify(kept)).not.toMatch(/caption: |Ignore/);
    expect(await t.db.select().from(extractions)).toEqual([]); // nothing to read, and no link is opened
  });

  it('a second time adds nothing, also from the other kind of link', async () => {
    await bring(older([{ code: 'A' }, { code: 'B' }]));
    expect(await bring(older([{ code: 'A', at: 1_600_000_000 }, { code: 'B' }, { code: 'C' }]))).toMatchObject({ total: 3, added: 1 });
    expect((await theirs()).map((s) => +s.savedAt / 1000)).toEqual([1_690_000_000, 1_690_000_000, 1_690_000_000]);
  });

  it('never brings back or changes what they have', async () => {
    const [kept, gone] = [await shared('KEPT', new Date('2026-12-01')), await shared('GONE', new Date('2026-12-02'))];
    await t.db.update(saves).set({ category: 'recipe', note: 'FAKE note' }).where(eq(saves.postId, kept.postId));
    await t.db.update(saves).set({ deletedAt: new Date('2026-12-03') }).where(eq(saves.postId, gone.postId));
    const before = await theirs();
    expect(await bring(older([{ code: 'KEPT' }, { code: 'GONE' }]))).toMatchObject({ done: 2, added: 0 });
    expect(await theirs()).toEqual(before);
  });

  it('a post Fond has read already has its details at once, and one it has not read yet is read', async () => {
    await person('FAKE_BOB');
    t.setExtractor(async (post) => ({ category: 'food_place', title: post.caption, summary: null, tags: [], data: { sources: {}, places: [] } }));
    const { postId } = await shared('READ', new Date(), 'FAKE_BOB');
    await t.queue.extractPost(postId, t.asDb);
    await t.drain();
    await shared('WAITS', new Date(), 'FAKE_BOB'); // its job got lost
    expect(await bring(older([{ code: 'READ' }, { code: 'WAITS' }, { code: 'UNKNOWN' }]))).toMatchObject({ added: 3, known: 1 });
    expect((await t.db.select().from(extractions)).map((e) => e.title)).toEqual(['FAKE caption: Bao', 'FAKE caption: Bao']);
  });

  it('one that says the City of London is found in London', async () => {
    await person('FAKE_BOB');
    const said = (value: string) => ({ value, source: 'creator' as const });
    t.setExtractor(async () => ({ category: 'food_place', title: 'Bao', summary: null, tags: [], data: { sources: {}, places: [{ name: 'Bao', source: 'creator', city: said('City of London'), country: said('United Kingdom'), area_hint: null }] } }));
    const { postId } = await shared('READ', new Date(), 'FAKE_BOB');
    await t.queue.extractPost(postId, t.asDb);
    await t.drain();
    await bring(older([{ code: 'READ' }, { code: 'UNKNOWN' }]));
    for (const search of [{ city: 'London' }, { words: 'london' }]) expect((await searchSaves(t.asDb, me, search)).saves).toMatchObject([{ places: [{ city: { value: 'City of London' } }] }]);
    expect(await overview(t.asDb, me)).toMatchObject({ cities: [{ name: 'City of London', count: 1 }] });
  });

  it('sharing an imported post later fills it in, and it is still one save', async () => {
    await bring(older([{ code: 'A' }]));
    await shared('A', new Date());
    const [save, ...others] = await theirs();
    expect(others).toEqual([]);
    expect(save).toMatchObject({ source: 'import', savedAt: new Date(1_690_000_000_000) });
    expect((await t.db.select().from(posts))[0]!.caption).toBe('FAKE caption: Bao');
  });

  it('goes on where it was stopped', async () => {
    const many = older(Array.from({ length: 250 }, (_, i) => ({ code: `FAKE${i}`, at: 1_690_000_000 - i })));
    const { id } = await startImport(t.asDb, t.queue, me, many) as Import;
    const stopped = new AbortController();
    // The worker goes away after the first part.
    const stopping = { ...t.asDb, transaction: async (...args: Parameters<typeof t.asDb.transaction>) => { const over = await t.asDb.transaction(...args); stopped.abort(new Error('stopped')); return over; } } as typeof t.asDb;
    await expect(runImport(stopping, t.queue, id, { version: 'FAKE' }, stopped.signal)).rejects.toThrow('stopped');
    expect((await t.db.select().from(imports))[0]).toMatchObject({ status: 'saving', done: 100, added: 100 });
    await t.drain();
    expect((await t.db.select().from(imports))[0]).toMatchObject({ status: 'done', done: 250, added: 250, links: null });
    expect(new Set((await theirs()).map((s) => s.postId)).size).toBe(250);
  });

  it('one at a time for each person, also when two arrive together', async () => {
    const start = (code: string, user = me) => startImport(t.asDb, t.queue, user, older([{ code }]));
    const both = await Promise.all([start('A'), start('B')]);
    expect(both.filter((one) => one === 'still_importing')).toHaveLength(1);
    expect(await start('C')).toBe('still_importing');
    expect(await start('C', await person('FAKE_BOB'))).toMatchObject({ status: 'saving' });
    await t.drain();
    expect(await start('C')).toMatchObject({ status: 'saving' });
    await t.db.update(imports).set({ createdAt: new Date(Date.now() - 90_000_000) }); // its job got lost
    expect(await start('D')).toMatchObject({ status: 'saving' });
  });

  it('someone with 100,000 old saves cannot bring in more, also when they deleted them', async () => {
    const add = (from: number, to: number) => t.db.execute(sql`with p as (insert into posts (id, platform, url) select gen_random_uuid(), 'instagram', 'https://www.instagram.com/p/FAKE' || i || '/' from generate_series(${sql.raw(`${from}, ${to}`)}) i returning id)
      insert into saves (id, user_id, post_id, source, saved_at, deleted_at) select gen_random_uuid(), ${me}, id, 'import', now(), now() from p`);
    await add(1, 99_999);
    expect(await bring(older([{ code: 'A' }]))).toMatchObject({ added: 1 });
    expect(await startImport(t.asDb, t.queue, me, older([{ code: 'B' }]))).toBe('too_many_old_saves');
    expect(await bring(older([{ code: 'B' }]), await person('FAKE_BOB'))).toMatchObject({ added: 1 });
  }, 60_000);

  it('that keeps failing says so, and what was saved stays', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { id } = await startImport(t.asDb, { runImport: async () => {} }, me, older([{ code: 'A' }])) as Import;
    await t.boss.send(GAVE_UP, { importId: id });
    await t.drain();
    expect((await t.db.select().from(imports))[0]).toMatchObject({ status: 'failed', links: null, finishedAt: expect.any(Date) });
  });

  describe('and then linking Instagram', () => {
    let app: string;
    beforeEach(async () => {
      await signIn(t.asDb, { appleSub: 'FAKE_APPLE', appleRefreshToken: 'FAKE' });
      app = (await t.db.select().from(users).where(eq(users.appleSub, 'FAKE_APPLE')))[0]!.id;
    });

    it('keeps every save and import, and makes one of what both have', async () => {
      const { postId } = await shared('BOTH', new Date('2026-12-01'));
      await t.db.update(saves).set({ note: 'FAKE from the chat' });
      await bring(older([{ code: 'BOTH' }, { code: 'APP' }]), app);
      await t.db.update(saves).set({ note: 'FAKE from the app', category: 'recipe' }).where(and(eq(saves.userId, app), eq(saves.postId, postId)));
      expect(await claimLink(t.asDb, app, await newLinkCode(t.asDb, me))).toMatchObject({ id: me, appleSub: 'FAKE_APPLE' });
      const all = await theirs();
      expect(all).toHaveLength(2);
      // Both are as old as the older of the two.
      expect(all.find((s) => s.postId === postId)).toMatchObject({ savedAt: new Date(1_690_000_000_000), note: 'FAKE from the app\nFAKE from the chat', category: 'recipe', authorHandle: 'fake.kitchen', deletedAt: null });
      expect(await t.db.select().from(imports)).toMatchObject([{ userId: me }]);
      expect(await t.db.select().from(users)).toHaveLength(1);
    });

    it('while the import is still going saves the rest to the joined account', async () => {
      await startImport(t.asDb, t.queue, app, older([{ code: 'A' }, { code: 'B' }]));
      await claimLink(t.asDb, app, await newLinkCode(t.asDb, me));
      await t.drain();
      expect(await theirs()).toHaveLength(2);
    });

    it('a deleted save stays deleted when only one of them had it', async () => {
      await bring(older([{ code: 'A' }]), app);
      await t.db.update(saves).set({ deletedAt: new Date() });
      await claimLink(t.asDb, app, await newLinkCode(t.asDb, me));
      expect(await theirs()).toMatchObject([{ deletedAt: expect.any(Date) }]);
    });
  });

  describe('and looking at them', () => {
    const older120 = older(Array.from({ length: 120 }, (_, i) => ({ code: `FAKE${i}`, at: 1_690_000_000 - i, by: i ? 'fake.kitchen' : 'fake_soho_eats' })));

    it('leaves the board as it was, says how many there are, and lists them apart', async () => {
      await shared('DM', new Date());
      await bring(older120);
      const board = await listSaves(t.asDb, me);
      expect(board).toMatchObject({ saves: [{ state: 'reading' }], link_count: 120 });
      const first = await listSaves(t.asDb, me, { only: 'links' });
      expect(first.saves[0]).toMatchObject({ state: 'link_only', category: 'other', url: 'https://www.instagram.com/p/FAKE0/', author: 'fake_soho_eats', places: [] });
      expect(first.saves[0]).not.toHaveProperty('title', expect.anything());
      const second = await listSaves(t.asDb, me, { only: 'links', after: first.next });
      expect(second).not.toHaveProperty('link_count');
      const third = await listSaves(t.asDb, me, { only: 'links', after: second.next });
      expect([first, second, third].map((p) => p.saves.length)).toEqual([PAGE_SIZE, PAGE_SIZE, 120 - 2 * PAGE_SIZE]);
      expect(third.next).toBeUndefined();
      expect(await overview(t.asDb, me)).toMatchObject({ categories: {} });
    });

    it('finds them by who posted it or a note, never by a category, and one that was moved is on the board', async () => {
      await bring(older120);
      const found = async (search: object) => (await searchSaves(t.asDb, me, search)).saves.length;
      expect(await found({ words: 'fake_soho' })).toBe(1);
      expect(await found({ words: 'other' })).toBe(0);
      expect(await found({ category: 'other' })).toBe(0);
      const [one] = (await searchSaves(t.asDb, me, { words: 'fake_soho' })).saves;
      await changeSave(t.asDb, me, one!.id, { category: 'recipe', note: 'FAKE noodles' });
      expect(await found({ words: 'noodles' })).toBe(1);
      expect(await found({ category: 'recipe' })).toBe(1);
      expect(await listSaves(t.asDb, me)).toMatchObject({ saves: [{ id: one!.id, state: 'link_only' }], link_count: 119 });
    });

    it('finds the same as when each one was compared here: plurals, accents, other letters and pages', async () => {
      await bring(older120);
      const found = async (search: object) => (await searchSaves(t.asDb, me, search)).saves;
      const [one, two] = await found({ words: 'kitchen' });
      await changeSave(t.asDb, me, one!.id, { note: "Zoë's crème, 寿司 100%" });
      await changeSave(t.asDb, me, two!.id, { note: 'a viewpoint\nand more' });
      for (const words of ['zoes', 'CREME', '寿司', '100', 'Zoë fake']) expect((await found({ words })).map((s) => s.id), words).toEqual([one!.id]);
      for (const words of ['viewpoints', 'more viewpoint']) expect((await found({ words })).map((s) => s.id), words).toEqual([two!.id]);
      expect(await found({ words: 'itchen' })).toEqual([]);
      for (const search of [{ words: 'kitchen' }, { links: true }, { words: 'fake', links: true }]) {
        const ids: string[] = [];
        for (let after: string | undefined; ;) {
          const page = await searchSaves(t.asDb, me, { ...search, after });
          ids.push(...page.saves.map((s) => s.id));
          if (!(after = page.next)) break;
          await changeSave(t.asDb, me, after, { note: 'FAKE changed' }); // while they are looking
        }
        expect(new Set(ids).size, JSON.stringify(search)).toBe(ids.length);
        expect(ids).toHaveLength(search.words === 'kitchen' ? 119 : 120);
      }
    });

    it('is only for the one who brought them in', async () => {
      await bring(older([{ code: 'A' }]));
      const bob = await person('FAKE_BOB');
      expect(await listSaves(t.asDb, bob, { only: 'links' })).toEqual({ saves: [], next: undefined, link_count: 0 });
    });

    it('one that is paused is on the board and says so, also when an earlier try found nothing', async () => {
      await bring(older([{ code: 'A' }]));
      const { postId } = await shared('A', new Date());
      const until = new Date(Date.now() + 3_600_000);
      await t.db.update(posts).set({ waitsUntil: until }).where(eq(posts.id, postId));
      const paused = { saves: [{ state: 'reading', pausedUntil: until }], link_count: 0 };
      expect(await listSaves(t.asDb, me)).toMatchObject(paused);
      await t.db.insert(extractions).values({ id: newId(), postId, status: 'failed', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1 });
      expect(await listSaves(t.asDb, me)).toMatchObject(paused);
      await t.db.update(posts).set({ waitsUntil: null }).where(eq(posts.id, postId));
      expect(await listSaves(t.asDb, me, { only: 'links' })).toMatchObject({ saves: [{ state: 'link_only' }], link_count: 1 });
    });

    it('one that Fond could read is on the board', async () => {
      await bring(older([{ code: 'A' }]));
      const { postId } = await shared('A', new Date());
      expect(await listSaves(t.asDb, me)).toMatchObject({ saves: [{ state: 'reading' }], link_count: 0 });
      await t.db.insert(extractions).values({ id: newId(), postId, status: 'done', isCurrent: true, pipelineVersion: 'FAKE', contentVersion: 1, category: 'other', title: 'Bao', data: { sources: {}, places: null } });
      expect(await listSaves(t.asDb, me)).toMatchObject({ saves: [{ state: 'read', title: { value: 'Bao' } }], link_count: 0 });
    });
  });
});

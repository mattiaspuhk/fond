/** Reading a post inside the real job: queue, database and a stand-in for Claude. */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extractions, posts, saves, usageEvents } from '../src/db/schema.ts';
import { EXTRACT_POST } from '../src/jobs/queue.ts';
import { effectiveCategory } from '../src/lib/categories.ts';
import { askClaude } from '../src/pipeline/claude.ts';
import { postExtractor, type PostData } from '../src/pipeline/postExtractor.ts';
import { fakeClaude, foodPlace, placeClaim, testServer } from './helpers.ts';

let t: Awaited<ReturnType<typeof testServer>>;
let logs: string;
beforeEach(async () => {
  logs = '';
  for (const level of ['warn', 'error', 'log'] as const) vi.spyOn(console, level).mockImplementation((...a) => { logs += `${a.map((x) => (x instanceof Error ? x.stack : JSON.stringify(x))).join(' ')}\n`; });
  t = await testServer();
});
afterEach(async () => { vi.restoreAllMocks(); await t.close(); });

const ID = '10000000000000001';
const CAPTION = 'FAKE quokka caption. Best bao at Bao, Soho';
let mid = 0;
const share = (sender: string, attachment: object) => t.deliver({
  object: 'instagram',
  entry: [{ id: 'FAKE_ACCOUNT', messaging: [{ sender: { id: sender }, recipient: { id: 'FAKE_ACCOUNT' }, timestamp: 1765886400000 + ++mid, message: { mid: `FAKE_${mid}`, attachments: [attachment] } }] }],
});
const dmShare = (sender: string, caption = CAPTION) => share(sender, { type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/FAKEcode1/', title: caption, reel_video_id: ID } });
const collectionSave = (sender: string) => share(sender, { type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${ID}&signature=FAKE` } });
const pastedLink = (sender: string) => t.deliver({
  object: 'instagram',
  entry: [{ id: 'FAKE_ACCOUNT', messaging: [{ sender: { id: sender }, recipient: { id: 'FAKE_ACCOUNT' }, timestamp: 1765886400000 + ++mid, message: { mid: `FAKE_${mid}`, text: 'https://www.instagram.com/reel/FAKEcode1/' } }] }],
});

function use(claude: ReturnType<typeof fakeClaude>, version = 'caption-1') {
  const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
  t.setExtractor(postExtractor({ ask, askAboutVideo: ask }).run, version);
  return claude;
}
const rows = () => t.db.select().from(extractions).orderBy(extractions.createdAt);
const current = async () => (await rows()).find((e) => e.isCurrent);
const spend = () => t.db.select().from(usageEvents).orderBy(usageEvents.createdAt);
const noRetries = () => t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0 });
const down = { status: 529, message: `overloaded: ${CAPTION}` };

describe('reading a saved post', () => {
  it('stores the category, the places and what each call cost', async () => {
    use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await dmShare('FAKE_A');
    await t.drain();
    const all = await rows();
    expect(all).toHaveLength(1); // the kept first step is gone
    expect(all[0]).toMatchObject({ status: 'done', isCurrent: true, pipelineVersion: 'caption-1', category: 'food_place', title: 'Bao', error: null });
    expect((all[0]!.data as PostData).places).toMatchObject([{ name: 'Bao', source: 'creator', evidence: 'Bao, Soho' }]);
    expect(await spend()).toMatchObject(['categorise', 'places', 'details'].map((step) => ({ postId: all[0]!.postId, provider: 'anthropic', step, model: 'claude-haiku-5-5', inputTokens: 1000, outputTokens: 200, requests: 1, costUsd: 0.0002 })));
  });

  it('a cost that cannot be recorded does not lose the result', async () => {
    use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await t.client.exec('alter table usage_events add constraint nothing_fits check (cost_usd < 0)');
    await dmShare('FAKE_A');
    await t.drain();
    expect(await current()).toMatchObject({ status: 'done', category: 'food_place' });
    expect(logs).toContain('usage_events');
  });

  it('nothing is spent while nobody can tell how much was spent today', async () => {
    const claude = use(fakeClaude());
    await t.client.exec('alter table usage_events rename to gone');
    await dmShare('FAKE_A');
    await t.drain();
    expect(claude.requests).toHaveLength(0);
    expect(await t.db.select().from(saves)).toHaveLength(1);
  });

  it('a collection save costs nothing while videos are off, and is read once its caption arrives', async () => {
    const claude = use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await collectionSave('FAKE_A');
    await t.drain();
    expect(claude.requests).toHaveLength(0);
    expect(await current()).toMatchObject({ status: 'done', category: 'other', title: null, data: null });
    expect(await t.db.select().from(saves)).toHaveLength(1);

    await dmShare('FAKE_A');
    await t.drain();
    expect(claude.requests).toHaveLength(2);
    expect(await current()).toMatchObject({ category: 'food_place', contentVersion: 2 });
  });
});

describe('when Claude is down', () => {
  it('keeps the category if only the places failed, and tries again at the next save', async () => {
    await noRetries();
    use(fakeClaude(foodPlace, down));
    await dmShare('FAKE_A');
    await t.drain();
    expect(await rows()).toMatchObject([{ status: 'failed', isCurrent: true, category: 'food_place', title: 'Bao', error: 'Claude call failed in places: 529 invalid_request_error req_FAKE' }]);
    expect(((await current())!.data as PostData).places).toBeNull();
    expect(await spend()).toHaveLength(1); // the call that worked was paid for

    use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await dmShare('FAKE_B');
    await t.drain();
    expect(await current()).toMatchObject({ status: 'done' });
    expect(((await current())!.data as PostData).places).toHaveLength(1);
  });

  it('a retry does not pay for the first step again', async () => {
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 1, retryDelay: 0, retryBackoff: false });
    const claude = use(fakeClaude(foodPlace, down, { places: [placeClaim()] }));
    await dmShare('FAKE_A');
    await t.drain();
    expect(claude.requests).toHaveLength(3);
    expect((await rows()).map((e) => [e.status, e.category])).toEqual([['done', 'food_place']]);
  });

  it.each([['an outage', down], ['a refusal', { stop: 'refusal', text: '' }]])('%s never hides places found before', async (_what, reply) => {
    use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await dmShare('FAKE_A');
    await t.drain();
    await noRetries();
    use(fakeClaude(foodPlace, reply), 'caption-2');
    await dmShare('FAKE_B');
    await t.drain();
    expect((await rows()).map((e) => [e.pipelineVersion, e.status, e.isCurrent])).toEqual([['caption-1', 'done', true], ['caption-2', 'failed', false]]);
  });

  it('the save stays under other if nothing worked', async () => {
    await noRetries();
    use(fakeClaude(down));
    await dmShare('FAKE_A');
    await t.drain();
    expect(await t.db.select().from(saves)).toHaveLength(1);
    expect(await rows()).toMatchObject([{ status: 'failed', isCurrent: false }]);
    expect(effectiveCategory(null, (await current())?.category)).toBe('other');
  });

  it("no part of a caption reaches the logs, the error column or the queue's own tables", async () => {
    await noRetries();
    use(fakeClaude(foodPlace, down, { stop: 'end_turn', text: CAPTION }));
    await dmShare('FAKE_A');
    await t.drain();
    await dmShare('FAKE_B');
    await t.drain();
    const { rows: jobs } = await t.client.query('select data, output from pgboss.job');
    expect(logs).toContain('Claude call failed in places');
    expect(logs + JSON.stringify(jobs) + (await rows()).map((e) => e.error).join()).not.toMatch(/quokka|bao at/);
  });
});

describe('time running out', () => {
  it('cancels the call to Claude', async () => {
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0, expireInSeconds: 1 });
    const claude = use(fakeClaude('hang'));
    await dmShare('FAKE_A');
    await t.drain();
    expect(claude.signals.map((s) => s.aborted)).toEqual([true]);
    expect(await rows()).toMatchObject([{ status: 'failed', isCurrent: false }]);
    expect(await spend()).toMatchObject([{ step: 'categorise (no answer)', userId: expect.any(String), postId: expect.any(String) }]); // Anthropic charges for it
  });

  it('throws away an answer that comes too late', async () => {
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0, expireInSeconds: 1 });
    let finish = () => {};
    t.setExtractor(() => new Promise((resolve) => { finish = () => resolve({ category: 'recipe', title: 'Late', summary: null, tags: [], data: null }); }));
    await dmShare('FAKE_A');
    await t.drain();
    finish();
    await new Promise((r) => setTimeout(r, 100));
    expect((await rows()).map((e) => [e.status, e.title])).toEqual([['failed', null]]);
  });
});

describe('a post that is joined with another', () => {
  it('keeps what both cost', async () => {
    use(fakeClaude(foodPlace, { places: [] }));
    await collectionSave('FAKE_A');
    await pastedLink('FAKE_A');
    await t.drain();
    const [video] = await t.db.select().from(posts).where(eq(posts.platformPostId, ID));
    const [pasted] = await t.db.select().from(posts).where(eq(posts.shortcode, 'FAKEcode1'));
    const cost = { provider: 'anthropic', step: 'categorise', costUsd: 0.0001 };
    await t.db.insert(usageEvents).values([{ id: '00000000-0000-7000-8000-000000000001', postId: video!.id, ...cost }, { id: '00000000-0000-7000-8000-000000000002', postId: pasted!.id, ...cost }]);
    await dmShare('FAKE_A'); // shows the two are one post
    await t.drain();
    const [left] = await t.db.select().from(posts);
    expect((await spend()).map((u) => u.postId)).toEqual(Array.from({ length: 5 }, () => left!.id));
  });

  it('shows the one with places, not the one where looking for them failed', async () => {
    const asPost = (type: string, payload: object) => share('FAKE_A', { type, payload: { title: CAPTION, ...payload } });
    use(fakeClaude(foodPlace, { stop: 'refusal', text: '' }));
    await asPost('ig_post', { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${ID}&signature=FAKE`, ig_post_media_id: ID });
    await t.drain();
    use(fakeClaude(foodPlace, { places: [placeClaim()] }));
    await asPost('share', { url: 'https://www.instagram.com/reel/FAKEcode1/' });
    await t.drain();
    expect(await t.db.select().from(posts)).toHaveLength(2);

    await noRetries();
    use(fakeClaude(down));
    await dmShare('FAKE_A'); // shows the two are one post
    await t.drain();
    expect(await t.db.select().from(posts)).toHaveLength(1);
    expect(((await current())!.data as PostData).places).toHaveLength(1);
  });

  it('shows what was read from the caption, not the empty result from a save without one', async () => {
    await collectionSave('FAKE_A');
    await t.drain();
    await noRetries();
    use(fakeClaude(foodPlace, down));
    await share('FAKE_A', { type: 'share', payload: { url: 'https://www.instagram.com/reel/FAKEcode1/', title: CAPTION } });
    await t.drain();
    expect((await rows()).map((e) => e.status).sort()).toEqual(['done', 'failed']);

    use(fakeClaude(down));
    await dmShare('FAKE_A'); // shows the two are one post
    await t.drain();
    expect(await t.db.select().from(posts)).toHaveLength(1);
    expect(await current()).toMatchObject({ category: 'food_place', title: 'Bao' });
  });

  it('records the cost even if the post was joined away while Claude was answering', async () => {
    const claude = fakeClaude({ ...foodPlace, category: 'home_tech' });
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: async (...a) => { await t.db.delete(extractions); await t.client.exec('delete from saves; delete from posts'); return claude.fetch(...a); } });
    t.setExtractor(postExtractor({ ask, askAboutVideo: ask }).run);
    await dmShare('FAKE_A');
    await t.drain();
    expect(await spend()).toMatchObject([{ postId: null, step: 'categorise' }]);
    expect(await rows()).toHaveLength(0);
  });
});

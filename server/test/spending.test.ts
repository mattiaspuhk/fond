import { eq } from 'drizzle-orm';
import { fromPglite } from 'pg-boss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimLink, newLinkCode } from '../src/accounts/accounts.ts';
import { saveLink } from '../src/accounts/addSaves.ts';
import { listSaves } from '../src/accounts/savesList.ts';
import { costsByWeek, extractions, posts, saves, usageEvents, users, webhookEvents } from '../src/db/schema.ts';
import type { ExtractionJob } from '../src/jobs/extractPost.ts';
import { processWebhook } from '../src/jobs/processWebhook.ts';
import { createBoss, EXTRACT_POST, READ_LATER } from '../src/jobs/queue.ts';
import { tomorrow, type Limits } from '../src/jobs/spending.ts';
import { noReplies } from '../src/jobs/sendReply.ts';
import { startWorkers } from '../src/jobs/workers.ts';
import { loadLimits } from '../src/lib/config.ts';
import { newId } from '../src/lib/ids.ts';
import { askClaude } from '../src/pipeline/claude.ts';
import { postExtractor } from '../src/pipeline/postExtractor.ts';
import { NoPage } from '../src/web/fetchPage.ts';
import { factsIn } from '../src/web/pageFacts.ts';
import { claimedAmount, claimedIngredient, claimedRecipe, fakeClaude, foodPlace, placeClaim, testServer } from './helpers.ts';

let t: Awaited<ReturnType<typeof testServer>>;
let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await t?.close(); t = undefined!; });

let mid = 0;
const share = (sender: string, reel = 1) => ({
  object: 'instagram', entry: [{ id: 'FAKE_FOND', messaging: [{ sender: { id: sender }, timestamp: Date.now(), message: { mid: `FAKE_${++mid}`, attachments: [{ type: 'ig_reel', payload: { url: `https://www.instagram.com/reel/FAKE${reel}/`, title: 'Best bao at Bao, Soho', reel_video_id: `1000000000000000${reel}` } }] } }] }],
});
/** A call to the fake Claude costs $0.0002. */
const CALL = 0.0002;

async function server(limits: Limits, ...replies: Parameters<typeof fakeClaude>) {
  t = await testServer(limits);
  const claude = fakeClaude(...replies);
  const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
  const { run } = postExtractor({ ask, askAboutVideo: ask });
  t.setExtractor(run, 'FAKE-1');
  return claude;
}
const waiting = () => t.boss.findJobs<{ postId: string }>(READ_LATER);
/** Moves everything that was paid to yesterday, and lets the posts that wait go on. */
async function nextDay() {
  await t.client.exec(`update usage_events set created_at = created_at - interval '1 day'; update pgboss.job set start_after = now() where name = '${READ_LATER}'`);
  await t.drain();
}
const shown = async () => (await listSaves(t.asDb, (await t.db.select().from(users))[0]!.id)).saves;
const current = () => t.db.select().from(extractions).where(eq(extractions.isCurrent, true));

describe('the limit for everyone together', () => {
  it('reached halfway through a post: keeps the save and the step that was paid for, and reads the rest the next day', async () => {
    const claude = await server({ everyone: CALL, person: 1 }, foodPlace, { places: [placeClaim()] });
    await t.deliver(share('FAKE_A'));
    await t.drain();
    expect(claude.requests).toHaveLength(1);
    expect(await t.db.select().from(saves)).toHaveLength(1);
    expect(await t.db.select().from(extractions)).toMatchObject([{ status: 'pending', isCurrent: false, category: 'food_place' }]);
    const [job] = await waiting();
    expect(job!.startAfter).toEqual(tomorrow());
    expect(await shown()).toMatchObject([{ state: 'reading', pausedUntil: tomorrow() }]);

    await nextDay();
    expect(claude.requests).toHaveLength(2); // only the places
    expect((await shown())[0]).toMatchObject({ state: 'reading', pausedUntil: tomorrow() });

    await nextDay();
    expect([claude.requests.length, claude.details.requests.length]).toEqual([2, 1]); // only what's good to know
    expect(await current()).toMatchObject([{ status: 'done', category: 'food_place', data: { places: [{ name: 'Bao' }] } }]);
    expect((await shown())[0]).toMatchObject({ state: 'read', pausedUntil: undefined });
  });

  it('reached between filing a recipe and reading it: the next day only the recipe is paid for', async () => {
    const claude = await server({ everyone: CALL, person: 1 }, { ...foodPlace, category: 'recipe' }, claimedRecipe({ ingredients: [claimedIngredient('bao', null)] }));
    await t.deliver(share('FAKE_A'));
    await t.drain();
    expect(claude.requests).toHaveLength(1);
    expect((await shown())[0]!.pausedUntil).toEqual(tomorrow());
    await nextDay();
    await nextDay();
    expect([claude.requests.length, claude.details.requests.length]).toEqual([2, 1]);
    expect(await current()).toMatchObject([{ status: 'done', category: 'recipe', data: { recipe: { ingredients: [{ name: 'bao' }] } } }]);
  });

  it('a worker that starts with a higher limit goes on at once, and one with the same limit waits on', async () => {
    const claude = await server({ everyone: CALL, person: 1 }, foodPlace, { places: [placeClaim()] });
    await t.deliver(share('FAKE_A'));
    await t.drain();
    await t.boss.stop({ graceful: false });
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
    const startAgain = async (everyone: number) => {
      const boss = createBoss({ db: fromPglite(t.client), backend: 'pglite', supervise: false, schedule: false, registerInstance: false });
      await boss.start();
      await startWorkers(boss, t.asDb, { ...postExtractor({ ask, askAboutVideo: ask }), version: 'FAKE-1' }, noReplies, { everyone, person: 1 });
      await boss.drain({ timeoutSeconds: 10 });
      await boss.stop({ graceful: false });
    };
    await startAgain(CALL);
    expect(claude.requests).toHaveLength(1);
    expect(await shown()).toMatchObject([{ state: 'reading', pausedUntil: tomorrow() }]);
    await startAgain(1);
    expect(claude.requests).toHaveLength(2);
    expect(await shown()).toMatchObject([{ state: 'read', pausedUntil: undefined }]);
  });

  it('is reported once a day, however many posts wait', async () => {
    const claude = await server({ everyone: 0, person: 1 });
    for (const reel of [1, 2, 3]) await t.deliver(share('FAKE_A', reel));
    await t.drain();
    expect(claude.requests).toHaveLength(0);
    expect(await waiting()).toHaveLength(3);
    expect(errors).toHaveBeenCalledOnce();
    expect(await t.db.select().from(extractions)).toEqual([]); // nothing failed
  });

  it('a post saved again while it waits, waits once', async () => {
    await server({ everyone: 0, person: 1 });
    for (const who of ['FAKE_A', 'FAKE_B']) { await t.deliver(share(who)); await t.drain(); }
    expect(await waiting()).toHaveLength(1);
    expect(await t.boss.findJobs(EXTRACT_POST, { queued: true })).toHaveLength(0);
  });
});

describe('the limit halfway through a web page', () => {
  const link = 'https://fakekitchen.com/orzo';
  const page = (more: string) => `<html><head><title>FAKE page</title><meta name="description" content="Bao at Bao, Soho"></head><body>${more}</body></html>`;
  const recipe = `<script type="application/ld+json">${JSON.stringify({ '@type': 'Recipe', name: 'Lemon orzo', recipeIngredient: ['200g orzo'] })}</script>`;
  /** html: what the site answers with. undefined when the page is gone. */
  async function saved(html: string, ...replies: Parameters<typeof fakeClaude>) {
    t = await testServer({ everyone: 1, person: CALL });
    const claude = fakeClaude(...replies), site: { html: string | undefined } = { html };
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
    const fetchPage = async (url: string) => { if (site.html === undefined) throw new NoPage('status 404'); return { url, ...factsIn(site.html, url) }; };
    t.setExtractor(postExtractor({ ask, askAboutVideo: ask, pages: { fetchPage } }).run, 'FAKE-1');
    const [me] = await t.db.insert(users).values({ id: newId(), appleSub: 'FAKE_ANN' }).returning();
    await saveLink(t.asDb, t.queue, me!.id, link);
    await t.drain();
    return { claude, site };
  }

  it.each([
    ['a recipe', recipe, claimedRecipe({ ingredients: [claimedIngredient('orzo', claimedAmount('200 g', 200, 'g', '200g orzo'))] }), { category: 'recipe', recipe: { ingredients: [{ name: 'orzo' }] } }],
    ['places', '', { places: [placeClaim()] }, { category: 'food_place', places: [{ name: 'Bao', source: 'website' }] }],
  ])('with %s: says it is paused, and the next day pays only for what is left', async (_what, more, answer, found) => {
    const { claude } = await saved(page(more), foodPlace, answer);
    expect(claude.requests).toHaveLength(1);
    expect(await shown()).toMatchObject([{ state: 'reading', pausedUntil: tomorrow(), website: { site: 'fakekitchen.com' } }]);
    await nextDay();
    await nextDay();
    expect([claude.requests.length, claude.details.requests.length]).toEqual([2, 1]);
    expect((await shown())[0]).toMatchObject({ state: 'read', pausedUntil: undefined, ...found });
    expect((await current())[0]).toMatchObject({ status: 'done', summary: foodPlace.summary });
    expect(JSON.stringify(await current())).not.toContain('filed');
  });

  it.each([['leads to someone else\'s page', '/bread'], ['says something else', '/orzo']])('when the page %s the next day, nothing of the first one is told about it', async (_what, path) => {
    const theirs = 'https://fakekitchen.com' + path;
    const with_ = (description: string, more = '') => `<html><head><title>FAKE page</title><meta name="description" content="${description}">${more}</head></html>`;
    const web: Record<string, string> = { [link]: with_('Buy FAKE pills') };
    const { claude } = await saved('', { ...foodPlace, summary: 'FAKE pills', tags: ['pills'], title: 'Pills' }, { ...foodPlace, summary: 'FAKE bread', tags: ['bread'], title: 'Bread' }, { places: [] }, { places: [] });
    expect(claude.requests).toHaveLength(0);
    t.setExtractor(postExtractor({ ask: askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch }), askAboutVideo: null as never, pages: { fetchPage: async (url) => ({ url, ...factsIn(web[url]!, url) }) } }).run, 'FAKE-2');
    await saveLink(t.asDb, t.queue, (await t.db.select().from(users))[0]!.id, link);
    await t.drain();
    expect(claude.requests).toHaveLength(1);
    Object.assign(web, { [link]: with_('Buy FAKE pills', `<link rel="canonical" href="${theirs}">`), [theirs]: with_('How to bake') });
    for (let day = 0; day < 3; day++) await nextDay();
    expect((await current())[0]).toMatchObject({ summary: 'FAKE bread', tags: ['bread'] });
    expect(JSON.stringify(await current())).not.toMatch(/pills/i);
  });

  it('when the page is gone the next day, what was found stays', async () => {
    const { claude, site } = await saved(page(recipe), foodPlace);
    site.html = undefined;
    await nextDay();
    expect(claude.requests).toHaveLength(1);
    expect((await shown())[0]).toMatchObject({ state: 'read', category: 'recipe', title: { value: 'Lemon orzo', source: 'website' } });
  });

  it('one that could not be read before says it is paused, not unreadable', async () => {
    const { claude, site } = await saved(page(recipe), foodPlace);
    await t.db.delete(extractions);
    await t.db.update(posts).set({ waitsUntil: null });
    const again = async () => { await saveLink(t.asDb, t.queue, (await t.db.select().from(users))[0]!.id, link); await t.drain(); };
    site.html = undefined;
    await again();
    expect(await shown()).toMatchObject([{ state: 'unreadable', pausedUntil: undefined }]);
    site.html = page(recipe);
    await again();
    expect(claude.requests).toHaveLength(1);
    expect(await shown()).toMatchObject([{ state: 'reading', pausedUntil: tomorrow() }]);
  });

  it('one that was deleted meanwhile is not opened again the next day', async () => {
    const { claude, site } = await saved(page(recipe), foodPlace);
    const opened = vi.fn(() => page(recipe));
    Object.defineProperty(site, 'html', { get: opened });
    await t.db.update(saves).set({ deletedAt: new Date() });
    await nextDay();
    expect(opened).not.toHaveBeenCalled();
    expect(claude.requests).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it('linking Instagram does not start the day over', async () => {
    await saved(page(recipe), foodPlace);
    const [instagram] = await t.db.insert(users).values({ id: newId(), igSenderId: 'FAKE_A' }).returning();
    const app = (await t.db.select().from(users)).find((u) => u.appleSub)!;
    await claimLink(t.asDb, app.id, await newLinkCode(t.asDb, instagram!.id));
    expect(await t.db.select({ who: usageEvents.userId }).from(usageEvents)).toEqual([{ who: instagram!.id }]);
  });
});

describe('the limit for each person', () => {
  it('a post that was read meanwhile is not read again the next day, nor when the worker starts again', async () => {
    const claude = await server({ everyone: 1, person: CALL }, foodPlace, { places: [placeClaim()] }, foodPlace, { places: [placeClaim()] });
    const { run } = t.extractor;
    // A video link that has expired: worth another look at the next save, and only then.
    t.setExtractor(async (...given) => ({ ...(await run(...given)), tryAgain: true }));
    for (const who of ['FAKE_A', 'FAKE_B', 'FAKE_D']) { await t.deliver(share(who)); await t.drain(); }
    expect(claude.requests).toHaveLength(2);
    expect(await waiting()).toHaveLength(1);
    expect(await t.db.select().from(posts)).toMatchObject([{ waitsUntil: null }]);
    await nextDay();
    expect(claude.requests).toHaveLength(2);

    await t.deliver(share('FAKE_C'));
    await t.drain();
    expect(claude.requests).toHaveLength(4);
  });

  it('stops one person and nobody else, and is not reported', async () => {
    const claude = await server({ everyone: 1, person: 0.0006 }, foodPlace, { places: [] }, foodPlace, { places: [] });
    for (const reel of [1, 2]) { await t.deliver(share('FAKE_A', reel)); await t.drain(); }
    expect(claude.requests).toHaveLength(2);
    expect(await waiting()).toHaveLength(1);
    await t.deliver(share('FAKE_B', 3));
    await t.drain();
    expect(claude.requests).toHaveLength(4);
    expect(errors).not.toHaveBeenCalled();
    const spent = await t.client.query(`select ig_sender_id who, sum(cost_usd)::float8 cost from usage_events join users on users.id = user_id group by 1 order by 1`);
    expect(spent.rows).toEqual([{ who: 'FAKE_A', cost: 0.0006 }, { who: 'FAKE_B', cost: 0.0006 }]);
  });

  it('a waiting post is read today when someone with money left saves it too', async () => {
    const claude = await server({ everyone: 1, person: CALL }, foodPlace, { places: [placeClaim()] });
    await t.deliver(share('FAKE_A'));
    await t.drain();
    expect(claude.requests).toHaveLength(1);
    for (const who of ['FAKE_B', 'FAKE_D']) { await t.deliver(share(who)); await t.drain(); }
    expect([claude.requests.length, claude.details.requests.length]).toEqual([2, 1]);
    expect(await current()).toMatchObject([{ status: 'done' }]);
    await nextDay();
    expect([claude.requests.length, claude.details.requests.length]).toEqual([2, 1]); // nothing left to do for the one that waited
  });
});

describe('a post that nobody has saved any more', () => {
  const remove = () => t.db.update(saves).set({ deletedAt: new Date() });

  it('is not read, and is when someone saves it again', async () => {
    const claude = await server({ everyone: 1, person: 1 }, foodPlace, { places: [placeClaim()] });
    t.setEnqueue(async () => {});
    await t.deliver(share('FAKE_A'));
    const [event] = await t.db.select().from(webhookEvents);
    await processWebhook(t.asDb, t.queue, event!.id, t.extractor);
    await remove();
    await t.drain();
    expect(claude.requests).toHaveLength(0);
    expect(await t.db.select().from(extractions)).toEqual([]); // nothing failed
    expect(errors).not.toHaveBeenCalled();

    t.setEnqueue(t.queue.processWebhook);
    await t.deliver(share('FAKE_A'));
    await t.drain();
    expect(await current()).toMatchObject([{ status: 'done', category: 'food_place' }]);
  });

  it('is not read further the next day when it was waiting, also when the limit is still reached', async () => {
    const claude = await server({ everyone: CALL, person: 1 }, foodPlace);
    await t.deliver(share('FAKE_A'));
    await t.drain();
    await remove();
    await t.queue.extractPost((await t.db.select().from(posts))[0]!.id, t.asDb);
    await t.drain();
    await nextDay();
    expect(claude.requests).toHaveLength(1);
    expect(await waiting()).toEqual([expect.objectContaining({ state: 'completed' })]);
  });
});

it('a post can wait again while its last wait is just ending', async () => {
  await server({ everyone: 0, person: 1 });
  await t.queue.readLater('FAKE_POST', new Date());
  const [ending] = await t.boss.fetch(READ_LATER);
  expect(ending!.data).toEqual({ postId: 'FAKE_POST' });
  await t.queue.readLater('FAKE_POST', tomorrow());
  await t.queue.readLater('FAKE_POST', tomorrow());
  expect((await waiting()).map((job) => job.state).sort()).toEqual(['active', 'created']);
});

it('a post that waited too long, because the worker was off or its job got lost, is read when the worker starts', async () => {
  const claude = await server({ everyone: 1, person: 1 }, foodPlace, { places: [placeClaim()] });
  t.setEnqueue(async () => {});
  await t.deliver(share('FAKE_A'));
  await processWebhook(t.asDb, { ...t.queue, extractPost: async () => {} }, (await t.db.select().from(webhookEvents))[0]!.id, t.extractor);
  await t.db.update(posts).set({ waitsUntil: new Date(Date.now() - 1000) });
  await startWorkers(t.boss, t.asDb, t.extractor);
  await t.drain();
  expect(claude.requests).toHaveLength(2);
  expect(await t.db.select().from(posts)).toMatchObject([{ waitsUntil: null }]);
});

it('nothing is sent to Claude when paying is refused', async () => {
  t = await testServer();
  const claude = fakeClaude();
  const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
  const job = { signal: new AbortController().signal, mayPay: async () => { throw new Error('No money'); }, recordUsage: async () => {}, earlier: null, fromVideo: null, mayReadVideo: true, keep: async () => {} } satisfies ExtractionJob;
  const post = { id: 'p', platform: 'instagram', caption: 'FAKE', mediaUrl: null, authorHandle: null } as typeof posts.$inferSelect;
  await expect(postExtractor({ ask, askAboutVideo: ask }).run(post, job)).rejects.toThrow('No money');
  expect(claude.requests).toHaveLength(0);
});

describe('the settings', () => {
  it('have defaults, take 0, and refuse what is not an amount', () => {
    vi.stubEnv('FOND_DAILY_LIMIT_USD', '');
    vi.stubEnv('FOND_DAILY_LIMIT_PER_PERSON_USD', '0');
    expect(loadLimits()).toEqual({ everyone: 2, person: 0 });
    for (const wrong of ['two', '-1', '$5', 'Infinity']) {
      vi.stubEnv('FOND_DAILY_LIMIT_USD', wrong);
      expect(loadLimits).toThrow('FOND_DAILY_LIMIT_USD');
    }
  });
  it('the next day starts after midnight UTC', () => {
    expect(tomorrow(new Date('2026-12-31T23:59:59Z'))).toEqual(new Date('2027-01-01T00:05:00Z'));
  });
});

it('costs by week count money, saves and posts read, and divide by nothing safely', async () => {
  t = await testServer();
  const [user, one, two] = [newId(), newId(), newId()];
  await t.db.insert(users).values({ id: user, igSenderId: 'FAKE_A' });
  await t.db.insert(posts).values([{ id: one, platform: 'instagram' }, { id: two, platform: 'instagram' }]);
  const sunday = new Date('2026-12-13T23:00:00Z'), monday = new Date('2026-12-14T01:00:00Z');
  const cost = (createdAt: Date, costUsd: number) => ({ id: newId(), provider: 'anthropic', step: 'places', createdAt, costUsd });
  await t.db.insert(usageEvents).values([cost(sunday, 0.01), cost(monday, 0.02), cost(monday, 0.04)]);
  await t.db.insert(saves).values([one, two].map((postId) => ({ id: newId(), userId: user, postId, source: 'ig_dm' as const, savedAt: monday })));
  await t.db.insert(extractions).values([1, 2].map((contentVersion) => ({ id: newId(), postId: one, status: 'done' as const, pipelineVersion: 'FAKE', contentVersion, completedAt: monday })));
  expect(await t.db.select().from(costsByWeek).orderBy(costsByWeek.week)).toEqual([
    { week: '2026-12-07', costUsd: 0.01, saves: 0, postsRead: 0, perSave: null, perPostRead: null },
    { week: '2026-12-14', costUsd: 0.06, saves: 2, postsRead: 1, perSave: 0.03, perPostRead: 0.06 },
  ]);
});

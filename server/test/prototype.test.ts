import { eq, isNull } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deletePerson, letBackIn } from '../src/accounts/deletePerson.ts';
import type { Db } from '../src/db/client.ts';
import { extractions, posts, saves, users, webhookEvents } from '../src/db/schema.ts';
import { DEMO_SENDER } from '../src/http/localPrototype.ts';
import { cleanUp } from '../src/jobs/cleanUp.ts';
import { readForLess, videosNowAllowed } from '../src/jobs/extractPost.ts';
import { newId } from '../src/lib/ids.ts';
import { addDemoPerson, demoDelivery, demoSaves, missingDemoSaves } from '../src/prototype/demoSaves.ts';
import { countSenders, onceAwake, pullDeliveries } from '../src/prototype/pullDeliveries.ts';
import { command } from '../src/prototype/setup.ts';
import { testApp, testServer } from './helpers.ts';

type Server = Awaited<ReturnType<typeof testServer>>;

describe('the commands Fond tells someone to type', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('are short, and name another port or database only when there is one', () => {
    vi.stubEnv('FOND_PROTOTYPE_PORT', undefined);
    vi.stubEnv('FOND_PROTOTYPE_DATABASE', undefined);
    expect(command('prototype:pull --watch')).toBe('pnpm prototype:pull --watch');
    vi.stubEnv('FOND_PROTOTYPE_PORT', '8811');
    vi.stubEnv('FOND_PROTOTYPE_DATABASE', 'fond_other');
    expect(command('prototype:app')).toBe('FOND_PROTOTYPE_PORT=8811 FOND_PROTOTYPE_DATABASE=fond_other pnpm prototype:app');
  });
});

describe('the demo saves', () => {
  let t: Server;
  beforeEach(async () => { t = await testServer(); });
  afterEach(async () => { await t.close(); });
  const fill = async () => {
    const missing = await missingDemoSaves(t.asDb);
    for (const save of missing) expect((await t.deliver(demoDelivery(save))).status).toBe(200);
    await t.drain();
    return missing.length;
  };

  it('are marked as made up', () => {
    expect(new Set(demoSaves.map((s) => s.id)).size).toBe(demoSaves.length);
    for (const save of demoSaves) {
      if (!save.collection) expect(save.caption).toMatch(/\(FAKE [a-z ]+ by @fake\.[a-z.]+\)$/);
      expect(JSON.stringify(demoDelivery(save))).toContain(DEMO_SENDER);
    }
  });

  it('become one save each through the real webhook, once', async () => {
    await addDemoPerson(t.asDb);
    await addDemoPerson(t.asDb);
    expect(await fill()).toBe(demoSaves.length);
    const made = await t.db.select().from(saves);
    expect(made).toHaveLength(demoSaves.length);
    expect(await t.db.select().from(users)).toMatchObject([{ igSenderId: DEMO_SENDER, igUsername: 'demo.saves' }]);
    expect(made.every((s) => s.savedAt < new Date())).toBe(true);

    await t.db.update(saves).set({ deletedAt: new Date() }).where(eq(saves.id, made[0]!.id));
    expect(await fill()).toBe(0);
    expect(await t.db.select().from(saves).where(isNull(saves.deletedAt))).toHaveLength(demoSaves.length - 1);
  });

  it('go on where a first run was cut short', async () => {
    for (const save of demoSaves.slice(0, 10)) await t.deliver(demoDelivery(save));
    await t.drain();
    expect(await fill()).toBe(demoSaves.length - 10);
    expect(await t.db.select().from(posts)).toHaveLength(demoSaves.length);
  });

  it('are not sent again when their deliveries have been emptied', async () => {
    await fill();
    await cleanUp(t.asDb, new Date(Date.now() + 40 * 86_400_000));
    expect(JSON.stringify(await t.db.select().from(webhookEvents))).not.toContain('FAKE_DEMO');
    expect(await fill()).toBe(0);
  });

  it('all come back once their account was deleted', async () => {
    await fill();
    await deletePerson(t.asDb, { senderId: DEMO_SENDER }, null);
    expect(await t.db.select().from(posts)).toEqual([]);
    expect(await letBackIn(t.asDb, DEMO_SENDER)).toBe(true);
    expect(await fill()).toBe(demoSaves.length);
    expect(await t.db.select().from(saves)).toHaveLength(demoSaves.length);
    expect(await letBackIn(t.asDb, DEMO_SENDER)).toBe(false);
  });
});

describe('a database that sleeps', () => {
  const failing = (times: number, error: object) => vi.fn(async () => { if (times-- > 0) throw Object.assign(new Error('FAKE'), error); return 'awake'; });

  it('is asked again until it is awake, and that is said once', async () => {
    const isWaking = vi.fn();
    for (const error of [{ code: 'ECONNRESET' }, { cause: { code: 'CONNECT_TIMEOUT' } }, { cause: { code: '57P03' } }]) {
      const ask = failing(3, error);
      await expect(onceAwake(ask, isWaking, { everyMs: 1 })).resolves.toBe('awake');
      expect(ask).toHaveBeenCalledTimes(4);
    }
    expect(isWaking).toHaveBeenCalledTimes(3);
  });
  it('is given up on after a while, and a wrong password at once', async () => {
    const never = failing(99, { code: 'ECONNRESET' });
    await expect(onceAwake(never, () => {}, { tries: 3, everyMs: 1 })).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(never).toHaveBeenCalledTimes(3);
    const refused = failing(99, { cause: { code: '28P01' } });
    await expect(onceAwake(refused, () => {}, { everyMs: 1 })).rejects.toThrow('FAKE');
    expect(refused).toHaveBeenCalledTimes(1);
  });
});

describe('copying deliveries', () => {
  let source: Awaited<ReturnType<typeof testApp>>, t: Server, from: Db;
  beforeEach(async () => { [source, t] = await Promise.all([testApp(), testServer()]); from = source.db as unknown as Db; });
  afterEach(async () => { await Promise.all([source.close(), t.close()]); });

  const video = (id: number) => ({ attachments: [{ type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${id}&signature=FAKE` } }] });
  const message = (sender: string, content: object, at = Date.now() - 3_600_000) => ({ sender: { id: sender }, recipient: { id: 'FAKE_FOND' }, timestamp: at, message: { mid: `FAKE_${newId()}`, ...content } });
  const arrive = async (messaging: object[], more: Partial<typeof webhookEvents.$inferInsert> = {}) => {
    const id = newId();
    const payload = { object: 'instagram', entry: [{ id: 'FAKE_FOND', messaging }] };
    await source.db.insert(webhookEvents).values({ id, signatureValid: true, object: 'instagram', payload, headers: { 'x-fake': 'FAKE_HEADER' }, rawBody: 'FAKE_RAW', receivedAt: new Date(Date.now() - 3_600_000), ...more });
    return id;
  };
  const pull = async (since?: Date | null) => {
    const pulled = await pullDeliveries(from, t.asDb, 'FAKE_ME', since);
    for (const id of pulled.eventIds) await t.queue.processWebhook(id);
    await t.drain();
    return pulled;
  };

  it('counts the posts each person saved, and nobody who only wrote', async () => {
    await arrive([message('FAKE_ME', video(1))]);
    await arrive([message('FAKE_ME', video(1)), message('FAKE_ME', video(2)), message('FAKE_ANN', video(1))]);
    await arrive([message('FAKE_BOB', { text: 'FAKE private words' })]);
    await arrive([message('FAKE_FOND', { text: 'FAKE answer', is_echo: true })]);
    await arrive([message('FAKE_STRANGER', video(3))], { signatureValid: false });
    expect(await countSenders(from)).toEqual([{ sender: 'FAKE_ME', saves: 2 }, { sender: 'FAKE_ANN', saves: 1 }]);
  });

  it("brings one person's saves, and nothing of anyone else's", async () => {
    const mine = await arrive([message('FAKE_ME', video(1)), message('FAKE_ANN', { text: 'FAKE private words' })]);
    await arrive([message('FAKE_ANN', video(2))]);
    await arrive([message('FAKE_ME', video(3))], { signatureValid: false });
    expect(await pull()).toMatchObject({ eventIds: [mine], saves: 1 });

    const here = await t.db.select().from(webhookEvents);
    expect(here).toMatchObject([{ id: mine, headers: {}, rawBody: '', processError: null }]);
    expect(here[0]!.processedAt).not.toBeNull();
    expect(JSON.stringify(here)).not.toMatch(/FAKE_ANN|private words|FAKE_HEADER|FAKE_RAW/);
    expect(await t.db.select().from(users)).toMatchObject([{ igSenderId: 'FAKE_ME' }]);
    expect(await t.db.select().from(saves)).toHaveLength(1);
  });

  it('changes nothing the second time, also after a save was deleted here', async () => {
    await arrive([message('FAKE_ME', video(1))]);
    await pull();
    await t.db.update(saves).set({ deletedAt: new Date() });
    expect((await pull()).eventIds).toEqual([]);
    expect(await t.db.select().from(saves).where(isNull(saves.deletedAt))).toEqual([]);
    expect(await t.db.select().from(webhookEvents)).toHaveLength(1);
  });

  it('finds what came since, also when it was stored a little late', async () => {
    await arrive([message('FAKE_ME', video(1))]);
    const { upTo } = await pull();
    const late = await arrive([message('FAKE_ME', video(2))], { receivedAt: new Date(upTo!.getTime() - 60_000) });
    const next = await pull(upTo);
    expect(next.eventIds).toEqual([late]);
    expect(await pull(next.upTo)).toEqual({ eventIds: [], saves: 0, upTo: next.upTo });
  });

  it('after the account was deleted here: only new saves while it watches, and everything when asked again', async () => {
    await arrive([message('FAKE_ME', video(1))]);
    await arrive([message('FAKE_ME', video(2))]);
    const { upTo } = await pull();
    await deletePerson(t.asDb, { senderId: 'FAKE_ME' }, null);
    expect(await pull(upTo)).toMatchObject({ eventIds: [], saves: 0 });
    expect(await t.db.select().from(webhookEvents)).toEqual([]);

    const later = Date.now() + 1000;
    const next = await arrive([message('FAKE_ME', video(1), Date.now() - 1000), message('FAKE_ME', video(3), later)], { receivedAt: new Date(later) });
    expect(await pull(upTo)).toMatchObject({ eventIds: [next], saves: 1 });
    expect(await t.db.select().from(saves)).toHaveLength(1);

    await letBackIn(t.asDb, 'FAKE_ME');
    expect(await pull()).toMatchObject({ saves: 2 });
    expect(await t.db.select().from(saves)).toHaveLength(3);
  });

  it('a delivery that was copied and not handled yet goes too when the account is deleted', async () => {
    await arrive([message('FAKE_ME', video(1))]);
    await pullDeliveries(from, t.asDb, 'FAKE_ME');
    await deletePerson(t.asDb, { senderId: 'FAKE_ME' }, null);
    expect(await t.db.select().from(webhookEvents)).toEqual([]);
  });

  it('never writes to the source', async () => {
    const id = await arrive([message('FAKE_ME', video(1))]);
    const before = await source.db.select().from(webhookEvents);
    await countSenders(from);
    await pull();
    expect(await source.db.select().from(webhookEvents)).toEqual(before);
    expect(before[0]).toMatchObject({ id, processedAt: null });
  });

  it("reads a video again once it's known whose it is", async () => {
    await arrive([message('FAKE_ME', video(1)), message('FAKE_ME', video(2))]);
    const result = { category: 'other' as const, title: null, summary: null, tags: [], data: null };
    t.setExtractor(async (_post, job) => ({ ...result, video: job.mayReadVideo ? 'read' : 'not_allowed' }), 'FAKE-1');
    await pull();
    expect(await videosNowAllowed(t.asDb, { version: 'FAKE-1' })).toEqual([]);

    const extractor = { version: 'FAKE-1', videoSenders: ['FAKE_ME'] };
    const again = await videosNowAllowed(t.asDb, extractor);
    expect(again).toHaveLength(2);
    t.setExtractor(async (_post, job) => ({ ...result, video: job.mayReadVideo ? 'read' : 'not_allowed' }), 'FAKE-1', ['FAKE_ME']);
    for (const postId of again) await t.queue.extractPost(postId, t.asDb);
    await t.drain();
    expect((await t.db.select().from(extractions).where(eq(extractions.isCurrent, true))).map((e) => e.video)).toEqual(['read', 'read']);
    expect(await videosNowAllowed(t.asDb, extractor)).toEqual([]);
  });

  it('reads a post again that was read before Fond wrote down what is good to know', async () => {
    await arrive([message('FAKE_ME', video(1)), message('FAKE_ME', video(2)), message('FAKE_ME', video(3))]);
    const result = { title: null, summary: null, tags: [] };
    const details = { line: null, about: null, tips: [] };
    let read = 0;
    t.setExtractor(async () => [{ ...result, category: 'recipe' as const, data: {} }, { ...result, category: 'other' as const, data: null }, { ...result, category: 'recipe' as const, data: { details } }][read++]!, 'FAKE-1');
    await pull();
    expect(await readForLess(t.asDb, { version: 'FAKE-1' })).toEqual([]);

    const again = await readForLess(t.asDb, { version: 'FAKE-2' });
    expect(again).toHaveLength(1);
    t.setExtractor(async () => ({ ...result, category: 'recipe', data: { details } }), 'FAKE-2');
    for (const postId of again) await t.queue.extractPost(postId, t.asDb);
    await t.drain();
    expect(await readForLess(t.asDb, { version: 'FAKE-2' })).toEqual([]);
  });
});

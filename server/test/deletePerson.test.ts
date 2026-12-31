import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newLinkCode } from '../src/accounts/accounts.ts';
import { saveLink, startImport, type Import } from '../src/accounts/addSaves.ts';
import { createApiToken } from '../src/accounts/apiTokens.ts';
import { deletePerson, type AppleAccess } from '../src/accounts/deletePerson.ts';
import { creatorAccounts, creatorPosts, deletions, extractions, imports, inboundMessages, outboundMessages, placeCorrections, posts, saves, sessions, usageEvents, users, webhookEvents } from '../src/db/schema.ts';
import { cleanUp, KEEP_MESSAGES_DAYS, KEEP_SENDER_HASH_DAYS } from '../src/jobs/cleanUp.ts';
import { CLEAN_UP, PROCESS_WEBHOOK } from '../src/jobs/queue.ts';
import { encrypt } from '../src/lib/encrypt.ts';
import { newId } from '../src/lib/ids.ts';
import { hashToken } from '../src/lib/tokens.ts';
import { listConnections } from '../src/oauth/connections.ts';
import { connectAgent, everyRow, TEST_KEY, testServer } from './helpers.ts';

let t: Awaited<ReturnType<typeof testServer>>;
beforeEach(async () => { t = await testServer(); });
afterEach(async () => { vi.restoreAllMocks(); await t.close(); });

// FAKE people and messages.
let mid = 0;
const share = (sender: string, reel: number, timestamp = Date.now() - 60_000) => ({
  sender: { id: sender }, recipient: { id: 'FAKE_FOND' }, timestamp,
  message: { mid: `FAKE_MID_${sender}_${++mid}`, attachments: [{ type: 'ig_reel', payload: { url: `https://www.instagram.com/reel/FAKE${reel}/`, title: `FAKE caption ${reel}`, reel_video_id: `1000000000000000${reel}` } }] },
});
const delivery = (...messaging: object[]) => ({ object: 'instagram', entry: [{ id: 'FAKE_FOND', time: 1, messaging }] });
const userOf = async (sender: string) => (await t.db.select().from(users).where(eq(users.igSenderId, sender)))[0]!;
const everything = () => everyRow(async (query) => (await t.client.query<Record<string, unknown>>(query)).rows);
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const apple = (disconnect = vi.fn(async (_token: string) => {})): AppleAccess & { disconnect: typeof disconnect } => ({ disconnect, encryptionKey: TEST_KEY });

const file = (code: string) => JSON.stringify({ saved_saved_media: [{ title: `fake.creator.${code}`, string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/${code}/`, timestamp: 1_690_000_000 } } }] });

/** Ann and Bob both saved reel 1. Ann alone saved reel 2, and has a bit of everything there is. */
async function annAndBob() {
  await t.deliver(delivery(share('FAKE_ANN', 1), share('FAKE_BOB', 1)));
  await t.deliver(delivery(share('FAKE_ANN', 2)));
  await t.drain();
  const [ann, bob] = [await userOf('FAKE_ANN'), await userOf('FAKE_BOB')];
  await t.db.update(users).set({ igUsername: 'fake.ann', appleSub: 'FAKE_APPLE_ANN', appleRefreshToken: encrypt('FAKE_REFRESH_ANN', TEST_KEY) }).where(eq(users.id, ann.id));
  const [theirs] = await t.db.update(saves).set({ note: 'FAKE_NOTE_ANN', category: 'recipe' }).where(eq(saves.userId, ann.id)).returning();
  await t.db.insert(placeCorrections).values({ saveId: theirs!.id, foundName: 'FAKE_FOUND_ANN', city: 'FAKE_CITY_ANN' });
  await t.db.insert(sessions).values({ tokenHash: 'FAKE_SESSION_ANN', userId: ann.id });
  await t.db.insert(usageEvents).values({ id: newId(), postId: theirs!.postId, userId: ann.id, provider: 'anthropic', step: 'places', costUsd: 0.01 });
  // A recipe that is known, and one whose page is still being looked for.
  const [alone] = await t.db.select({ id: posts.id }).from(posts).where(eq(posts.caption, 'FAKE caption 2'));
  const data = { recipe: { ingredients: [{ name: 'FAKE_ORZO' }], website_url: 'https://fakekitchen.com/orzo' }, looked: { found: ['https://fakekitchen.com/other'] } };
  await t.db.update(extractions).set({ category: 'recipe', data }).where(eq(extractions.postId, alone!.id));
  await t.db.insert(extractions).values({ id: newId(), postId: alone!.id, status: 'pending', pipelineVersion: 'FAKE', contentVersion: 1, data });
  await t.queue.readLater(alone!.id, days(1));
  // A web page, old saves that were brought in, and more that still are.
  await saveLink(t.asDb, t.queue, ann.id, 'https://fakepages.com/FAKE_PAGE_ANN');
  await startImport(t.asDb, t.queue, ann.id, file('OLD_ANN'));
  await t.drain();
  const { id: importId } = await startImport(t.asDb, t.queue, ann.id, file('GOING_ANN')) as Import;
  // Whoever made both posts has connected their Instagram.
  const creatorAccountId = newId();
  await t.db.insert(creatorAccounts).values({ id: creatorAccountId, igAccountId: 'FAKE_CHEF', username: 'fake.chef', accessToken: 'FAKE' });
  for (const [postId, words] of [[alone!.id, 'FAKE_CHEF_ALONE'], [(await t.db.select({ id: posts.id }).from(posts).where(eq(posts.caption, 'FAKE caption 1')))[0]!.id, 'FAKE_CHEF_BOTH']] as const) {
    const id = newId();
    await t.db.insert(creatorPosts).values({ id, creatorAccountId, postId, mediaId: `${words}_ID`, url: 'https://www.instagram.com/reel/FAKE/', caption: words, comments: [`${words}_COMMENT`], postedAt: days(-3), matchedBy: 'media_id' });
    if (postId === alone!.id) await t.db.insert(extractions).values({ id: newId(), postId, creatorPostId: id, status: 'done', pipelineVersion: 'FAKE', contentVersion: 2, title: 'FAKE_CHEF_ALONE_TITLE', completedAt: new Date() });
  }
  await createApiToken(t.asDb, ann.id, 'FAKE_AGENT_ANN');
  await connectAgent(t.asDb, ann.id, 'FAKE_CONNECTION_ANN');
  await connectAgent(t.asDb, bob.id, 'FAKE_CONNECTION_BOB');
  await newLinkCode(t.asDb, ann.id);
  const [message] = await t.db.select().from(inboundMessages).where(eq(inboundMessages.userId, ann.id));
  await t.db.insert(outboundMessages).values({ id: newId(), userId: ann.id, inboundMid: message!.mid, kind: 'welcome', status: 'sent', metaMessageId: 'FAKE_SENT_ANN' });
  await t.queue.sendReply(message!.mid, t.asDb);
  return { ann, bob, importId };
}

describe('deleting someone', () => {
  it('leaves nothing about them in any table, and everything about the others', async () => {
    const { ann, bob, importId } = await annAndBob();
    const [alone] = await t.db.select({ id: posts.id }).from(posts).where(eq(posts.caption, 'FAKE caption 2'));
    const [connection] = await listConnections(t.asDb, ann.id);
    const traces = [/ann/i, /FAKE_CONNECTION_ANN/, /FAKE_PAGE_ANN/, /OLD_ANN/, /GOING_ANN/, /fakepages/, new RegExp(`${importId}.*saving`), new RegExp(`pgboss.*${importId}`), new RegExp(importId), new RegExp(connection!.id), new RegExp(ann.id), new RegExp(alone!.id), /FAKE_ORZO/, /fakekitchen/, /FAKE_CHEF_ALONE/, /FAKE caption 2/];
    const before = await everything();
    for (const trace of traces) expect(before).toMatch(trace);
    expect(before).toContain('pgboss.job'); // so that the queue was searched too

    const access = apple();
    expect(await deletePerson(t.asDb, { userId: ann.id }, access)).toEqual({ code: expect.stringMatching(/^.{16,}$/), found: true, leftAtApple: false });
    expect(access.disconnect.mock.calls).toEqual([['FAKE_REFRESH_ANN']]);

    const after = await everything();
    for (const trace of traces) expect(after).not.toMatch(trace);
    expect(await t.db.select({ user: saves.userId }).from(saves)).toEqual([{ user: bob.id }]);
    expect(await listConnections(t.asDb, bob.id)).toMatchObject([{ name: 'FAKE_CONNECTION_BOB' }]);
    expect(await t.db.select({ caption: posts.caption }).from(posts)).toEqual([{ caption: 'FAKE caption 1' }]);
    expect(await t.db.select({ title: extractions.title }).from(extractions)).toEqual([{ title: 'FAKE caption 1' }]);
    expect(await t.db.select({ words: creatorPosts.caption }).from(creatorPosts)).toEqual([{ words: 'FAKE_CHEF_BOTH' }]);
    expect(await t.db.select().from(creatorAccounts)).toHaveLength(1); // the creator is someone else
    expect(await t.db.select({ people: webhookEvents.senderIds, body: webhookEvents.rawBody }).from(webhookEvents)).toEqual([{ people: ['FAKE_BOB'], body: '' }]);
    expect(await t.db.select({ cost: usageEvents.costUsd, user: usageEvents.userId }).from(usageEvents)).toEqual([{ cost: 0.01, user: null }]);
  });

  it('the last one to have saved a post takes it along', async () => {
    const { ann, bob } = await annAndBob();
    for (const { id } of [ann, bob]) await deletePerson(t.asDb, { userId: id }, apple());
    for (const table of [users, posts, saves, imports, extractions, creatorPosts, webhookEvents, inboundMessages]) expect(await t.db.select().from(table)).toEqual([]);
  });

  it('works for someone who only ever wrote and never became a user', async () => {
    t.setEnqueue(async () => {});
    await t.deliver(delivery(share('FAKE_ANN', 1)));
    expect(await deletePerson(t.asDb, { senderId: 'FAKE_ANN' }, null)).toMatchObject({ found: true, leftAtApple: false });
    expect(await everything()).not.toContain('FAKE_ANN');
    expect(await deletePerson(t.asDb, { senderId: 'FAKE_ANN' }, null)).toMatchObject({ found: false });
  });

  it('works without Instagram, and says so when Apple could not be asked', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusing = apple(vi.fn(async () => { throw new Error('Apple answered 500'); }));
    for (const access of [refusing, null]) {
      const id = newId();
      await t.db.insert(users).values({ id, appleSub: `FAKE_${id}`, appleRefreshToken: encrypt('FAKE_REFRESH', TEST_KEY) });
      expect(await deletePerson(t.asDb, { userId: id }, access)).toMatchObject({ found: true, leftAtApple: true });
    }
    expect(await t.db.select().from(users)).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
  });

  it('does nothing to anyone else when the person is already gone', async () => {
    await annAndBob();
    await expect(deletePerson(t.asDb, { userId: newId() }, null)).rejects.toThrow();
    expect(await t.db.select().from(users)).toHaveLength(2);
  });
});

describe('a message that arrives after its sender was deleted', () => {
  it('is dropped when it was sent before, and starts a new account when it was sent after', async () => {
    const { ann } = await annAndBob();
    await deletePerson(t.asDb, { userId: ann.id }, apple());

    await t.deliver(delivery(share('FAKE_ANN', 3), share('FAKE_BOB', 3)));
    await t.deliver(delivery(share('FAKE_ANN', 4)));
    await t.drain();
    expect(await everything()).not.toContain('FAKE_ANN');
    expect(await t.db.select().from(saves)).toHaveLength(2); // both are Bob's

    await t.deliver(delivery(share('FAKE_ANN', 5, Date.now() + 1000)));
    await t.drain();
    expect((await userOf('FAKE_ANN')).id).not.toBe(ann.id);
  });

  it('was stored but not handled yet: it goes as well', async () => {
    const { ann } = await annAndBob();
    t.setEnqueue(async () => {});
    await t.deliver(delivery(share('FAKE_ANN', 3)));
    await deletePerson(t.asDb, { userId: ann.id }, apple());
    expect(await everything()).not.toContain('FAKE_ANN');
  });
});

describe('the daily clean-up', () => {
  it('empties what was handled a month ago, and leaves the rest', async () => {
    await t.deliver(delivery(share('FAKE_ANN', 1)));
    await t.drain();
    await cleanUp(t.asDb, days(KEEP_MESSAGES_DAYS - 1));
    expect((await t.db.select().from(webhookEvents))[0]!.rawBody).toContain('FAKE_ANN');

    t.setEnqueue(async () => {});
    await t.deliver(delivery(share('FAKE_BOB', 2)));
    await cleanUp(t.asDb, days(KEEP_MESSAGES_DAYS + 1));
    const [handled, waiting] = await t.db.select().from(webhookEvents).orderBy(webhookEvents.id);
    expect(handled).toMatchObject({ payload: {}, headers: {}, rawBody: '', senderIds: [], processedAt: expect.any(Date) });
    expect(waiting).toMatchObject({ senderIds: ['FAKE_BOB'], processedAt: null });
    expect(await t.db.select().from(saves)).toHaveLength(1);
  });

  it('does not make an emptied delivery be handled again', async () => {
    await t.deliver(delivery(share('FAKE_ANN', 1)));
    await t.drain();
    await cleanUp(t.asDb, days(KEEP_MESSAGES_DAYS + 1));
    const [event] = await t.db.select().from(webhookEvents);
    await t.queue.processWebhook(event!.id);
    await t.drain();
    expect(await t.db.select().from(saves)).toHaveLength(1);
  });

  describe('a delivery that could not be handled', () => {
    let reports: unknown[][];
    /** The clean-up job, on a day from now. */
    const cleanUpOn = async (day: number) => {
      vi.useFakeTimers({ toFake: ['Date'], now: days(day) });
      await t.boss.send(CLEAN_UP);
      await t.drain();
      vi.useRealTimers();
    };
    beforeEach(async () => {
      reports = [];
      vi.spyOn(console, 'error').mockImplementation((...a) => { reports.push(a); });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await t.boss.updateQueue(PROCESS_WEBHOOK, { retryLimit: 0 });
      await t.client.exec('alter table users rename to gone');
      await t.deliver(delivery(share('FAKE_ANN', 1)));
      await t.drain();
      expect(await t.db.select().from(webhookEvents)).toMatchObject([{ processedAt: null, processError: expect.any(String) }]);
      reports = [];
    });
    const counts = () => reports.map(([what, context]) => [what, context]).filter(([, context]) => 'count' in (context as object));

    it('is tried again on a later day, with the code of that day', async () => {
      await t.client.exec('alter table gone rename to users');
      await cleanUpOn(1);
      expect(await t.db.select().from(saves)).toHaveLength(1);
      expect(await t.db.select().from(webhookEvents)).toMatchObject([{ processedAt: expect.any(Date), processError: null }]);
      expect(reports).toEqual([]);
    });

    it.each([['brought in from their export meanwhile gets its details', false], ['they deleted since stays deleted, and is not read', true]])('one %s', async (_what, isDeleted) => {
      await t.client.exec('alter table gone rename to users');
      await t.db.insert(users).values({ id: newId(), igSenderId: 'FAKE_ANN' });
      const { id } = await userOf('FAKE_ANN');
      await startImport(t.asDb, t.queue, id, file('FAKE1'));
      await t.drain();
      if (isDeleted) await t.db.update(saves).set({ deletedAt: new Date() });
      const before = await t.db.select().from(saves);
      await cleanUpOn(1);
      expect(await t.db.select().from(saves)).toEqual(before);
      expect(await t.db.select().from(posts)).toMatchObject([{ caption: 'FAKE caption 1' }]);
      expect(await t.db.select().from(extractions)).toHaveLength(isDeleted ? 0 : 1);
    });

    it('is counted, without a word of it, for a week before it is emptied, and once more when it is', async () => {
      await cleanUpOn(KEEP_MESSAGES_DAYS - 8);
      expect(counts()).toEqual([]);
      await cleanUpOn(KEEP_MESSAGES_DAYS - 6);
      expect(counts()).toEqual([['[error] Messages that still fail will be emptied soon', { count: 1, firstEmptiedOn: days(KEEP_MESSAGES_DAYS).toISOString().slice(0, 10) }]]);
      expect((await t.db.select().from(webhookEvents))[0]!.rawBody).toContain('FAKE_ANN');

      reports = [];
      await cleanUpOn(KEEP_MESSAGES_DAYS + 1);
      expect(counts()).toEqual([['[error] Emptied messages that never got handled', { count: 1 }]]);
      expect(await t.db.select().from(webhookEvents)).toMatchObject([{ payload: {}, rawBody: '', senderIds: [] }]);
      expect(JSON.stringify(reports)).not.toMatch(/FAKE_ANN|FAKE caption/);

      reports = [];
      await cleanUpOn(KEEP_MESSAGES_DAYS + 2);
      expect(reports).toEqual([]);
    });
  });

  it('forgets who was deleted after two days, removes unsigned deliveries, and finishes a deletion that was cut short', async () => {
    const { ann } = await annAndBob();
    await deletePerson(t.asDb, { userId: ann.id }, apple());
    await t.db.insert(posts).values({ id: newId(), platform: 'instagram', caption: 'FAKE left behind' });
    await t.db.insert(webhookEvents).values({ id: newId(), signatureValid: false, payload: {}, headers: {}, rawBody: 'FAKE unsigned' });
    expect((await t.db.select().from(deletions))[0]!.senderHash).toBe(hashToken('sender:FAKE_ANN'));
    await cleanUp(t.asDb, days(KEEP_SENDER_HASH_DAYS + 1));
    expect(await t.db.select().from(deletions)).toMatchObject([{ senderHash: null, found: true }]);
    const left = await everything();
    expect(left).not.toMatch(/FAKE left behind|FAKE unsigned/);
    expect(await t.db.select().from(posts)).toHaveLength(1);
  });
});

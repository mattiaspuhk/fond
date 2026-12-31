import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { inboundMessages, linkCodes, outboundMessages, posts, saves, users, webhookEvents } from '../src/db/schema.ts';
import type { ExtractionResult } from '../src/jobs/extractPost.ts';
import { processWebhook } from '../src/jobs/processWebhook.ts';
import { EXTRACT_POST, SEND_REPLY } from '../src/jobs/queue.ts';
import { queueReplies, repliesTo, sendReply } from '../src/jobs/sendReply.ts';
import type { SendResult } from '../src/meta/sendMessage.ts';
import { hashToken } from '../src/lib/tokens.ts';
import { CONNECTED, HELP, HELP_CONNECT, OPTED_IN, OPTED_OUT, UNSUPPORTED, WELCOME } from '../src/replies/messages.ts';
import { testServer } from './helpers.ts';

let t: Awaited<ReturnType<typeof testServer>>;
/** What Fond said, in order. Nothing is really sent. */
let said: [to: string, text: string][];
/** Meta's next answers. Anything after them is sent. */
let answers: SendResult[];
const bao: ExtractionResult = {
  category: 'food_place', title: 'Bao', summary: null, tags: [],
  data: { places: [{ name: 'Bao', source: 'creator', city: { value: 'London', source: 'creator' }, country: null, area_hint: null }] },
};
const BAO = '🍜 Saved to Food places: Bao, London';

beforeEach(async () => {
  t = await testServer();
  [said, answers] = [[], []];
  t.setExtractor(async () => bao);
  t.setReplies({
    mayAnswer: () => true,
    send: async (to, text) => { said.push([to, text]); return answers.shift() ?? { outcome: 'sent', messageId: `FAKE_OUT_${said.length}` }; },
  });
  await t.boss.updateQueue(SEND_REPLY, { retryLimit: 3, retryDelay: 0, retryBackoff: false });
});
afterEach(async () => { await t.close(); });

let mid = 0;
const message = (sender: string, content: object, { at = Date.now(), id = `FAKE_${++mid}` } = {}) =>
  ({ object: 'instagram', entry: [{ id: 'FAKE_FOND', messaging: [{ sender: { id: sender }, recipient: { id: 'FAKE_FOND' }, timestamp: at, message: { mid: id, ...content } }] }] });
const reel = (n = 1) => ({ type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1000000000000000${n}&signature=FAKE` } });
const save = (n = 1) => ({ attachments: [reel(n)] });
const get = async (sender: string, content: object, options = {}) => { await t.deliver(message(sender, content, options)); await t.drain(); };
const texts = () => said.map(([, text]) => text);
const welcomed = (sender: string) => t.db.insert(users).values({ id: crypto.randomUUID(), igSenderId: sender, welcomedAt: new Date() });

describe('off by default', () => {
  it('a worker without reply settings says nothing, and leaves nobody waiting', async () => {
    const off = await testServer();
    await off.deliver(message('FAKE_A', save()));
    await off.deliver(message('FAKE_A', { text: 'hi' }));
    await off.drain();
    expect(await off.db.select().from(outboundMessages)).toEqual([]);
    expect((await off.db.select().from(saves)).map((s) => s.replyTo)).toEqual([null]);
    await off.close();
  });

  it('only answers the people listed', async () => {
    const { mayAnswer } = repliesTo({ senders: ['FAKE_A'], from: { accessToken: 'x', accountId: 'x', graphVersion: 'x' } });
    t.setReplies({ mayAnswer });
    await get('FAKE_B', save());
    await get('FAKE_A', save(2));
    expect([...new Set(said.map(([to]) => to))]).toEqual(['FAKE_A']);
    expect(repliesTo({ senders: ['everyone'], from: { accessToken: 'x', accountId: 'x', graphVersion: 'x' } }).mayAnswer('FAKE_Z')).toBe(true);
  });
});

describe('answering a save', () => {
  it('the first time, says it is a bot and then what was found. After that, only what was found', async () => {
    await get('FAKE_A', save(1));
    await get('FAKE_A', save(2));
    expect(said).toEqual([['FAKE_A', WELCOME], ['FAKE_A', BAO], ['FAKE_A', BAO]]);
    expect((await t.db.select().from(outboundMessages)).map((o) => [o.kind, o.status, o.metaMessageId]).sort()).toEqual([['save_reply', 'sent', 'FAKE_OUT_2'], ['save_reply', 'sent', 'FAKE_OUT_3'], ['welcome', 'sent', 'FAKE_OUT_1']]);
  });

  it('once, however often Meta sends the same message', async () => {
    await welcomed('FAKE_A');
    for (let i = 0; i < 3; i++) await get('FAKE_A', save(), { id: 'FAKE_SAME' });
    expect(texts()).toEqual([BAO]);
  });

  it('at once when somebody else saved it before', async () => {
    await welcomed('FAKE_B');
    await get('FAKE_A', save());
    t.setExtractor(async () => { throw new Error('not needed'); });
    await get('FAKE_B', save());
    expect(said.at(-1)).toEqual(['FAKE_B', BAO]);
  });

  it('everyone who was waiting for the same post', async () => {
    for (const who of ['FAKE_A', 'FAKE_B']) await welcomed(who);
    await t.deliver(message('FAKE_A', save()));
    await t.deliver(message('FAKE_B', save()));
    await t.drain();
    expect(said.sort()).toEqual([['FAKE_A', BAO], ['FAKE_B', BAO]]);
  });

  it('with one message for several posts, after the last one has been read', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', save(1));
    said = [];
    await get('FAKE_A', { attachments: [reel(1), reel(2), reel(3)] });
    expect(texts()).toEqual(['Saved 3 posts:\n🍜 Food places: Bao, London\n🍜 Food places: Bao, London\n🍜 Food places: Bao, London']);
  });

  it('also when reading it failed for good', async () => {
    await welcomed('FAKE_A');
    t.setExtractor(async () => { throw new Error('model down'); });
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0 });
    await get('FAKE_A', save());
    expect(texts()).toEqual(["📌 Saved, but I couldn't read this post. It's under Other for now."]);
  });

  it('with what the newest version of the post says, not with a reading that was already running', async () => {
    await welcomed('FAKE_A');
    const caption = { attachments: [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/FAKEcode1/', title: 'Bao', reel_video_id: '10000000000000001' } }] };
    let first = true;
    t.setExtractor(async (post) => {
      if (first) {
        first = false;
        // The caption is saved while the video alone is still being read.
        t.setEnqueue(async (id) => { await processWebhook(t.asDb, t.queue, id, { version: 'placeholder-1' }, { mayAnswer: () => true }); });
        await t.deliver(message('FAKE_A', caption));
      }
      return post.caption ? bao : { ...bao, title: null, data: null, category: 'other' };
    });
    await get('FAKE_A', save());
    expect(texts()).toEqual([BAO]);
  });

  it("files it where the person put it, not where Fond would", async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', save());
    await t.db.update(saves).set({ category: 'travel_spot' });
    await get('FAKE_A', save());
    expect(texts().at(-1)).toBe('✈️ Saved to Travel spots: Bao, London');
  });

  it('not when it was deleted meanwhile, and not a day later', async () => {
    await welcomed('FAKE_A');
    t.setExtractor(async () => { await t.db.update(saves).set({ deletedAt: new Date() }); return bao; });
    await get('FAKE_A', save(1));
    t.setExtractor(async () => bao);
    await get('FAKE_A', save(2), { at: Date.now() - 25 * 3_600_000 });
    expect(said).toEqual([]);
    expect(await t.db.select().from(saves)).toHaveLength(2);
  });

  it('still, when the post turns out to be one we had under another name', async () => {
    let mayAnswer = false; // so only the second of A's two saves is waiting for an answer
    t.setEnqueue(async (id) => { await processWebhook(t.asDb, t.queue, id, { version: 'placeholder-1' }, { mayAnswer: () => mayAnswer }); });
    await welcomed('FAKE_A');
    await t.deliver(message('FAKE_A', { text: 'https://www.instagram.com/reel/FAKEcode1/' }));
    mayAnswer = true;
    await t.deliver(message('FAKE_A', save()));
    mayAnswer = false;
    await t.deliver(message('FAKE_B', { attachments: [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/FAKEcode1/', title: 'Bao', reel_video_id: '10000000000000001' } }] }));
    expect(await t.db.select().from(posts)).toHaveLength(1);
    await t.drain();
    expect(said).toEqual([['FAKE_A', BAO]]);
  });

  it('when a reading ended without everything, so it will be tried again at the next save', async () => {
    await welcomed('FAKE_A');
    t.setExtractor(async () => ({ ...bao, tryAgain: true }));
    await get('FAKE_A', save());
    expect(texts()).toEqual([BAO]);
  });

  it('not before every post in the message was read again, if one needed that', async () => {
    await welcomed('FAKE_A');
    t.setReplies({ mayAnswer: () => false });
    t.setExtractor(async () => ({ ...bao, title: null, data: null, category: 'other', tryAgain: true }));
    await get('FAKE_A', save(1));
    t.setReplies({ mayAnswer: () => true });
    t.setExtractor(async (post) => {
      // The other post is read first, and its job asks for the answer.
      if (post.platformPostId === '10000000000000001') await t.db.transaction(async (tx) => { await sendReply(tx as never, { mayAnswer: () => true, send: async (to, text) => { said.push([to, text]); return { outcome: 'sent', messageId: 'FAKE_EARLY' }; }, app: null }, 'FAKE_TWO', { version: 'placeholder-1' }); });
      return bao;
    });
    await get('FAKE_A', { attachments: [reel(2), reel(1)] }, { id: 'FAKE_TWO' });
    expect(texts()).toEqual(['Saved 2 posts:\n🍜 Food places: Bao, London\n🍜 Food places: Bao, London']);
  });

  it('only about the posts that are still saved', async () => {
    await welcomed('FAKE_A');
    t.setExtractor(async (post) => {
      if (post.platformPostId === '10000000000000001') await t.db.update(saves).set({ deletedAt: new Date() }).where(eq(saves.postId, post.id));
      return bao;
    });
    await get('FAKE_A', { attachments: [reel(1), reel(2)] });
    expect(texts()).toEqual([BAO]);
  });

  it('not when replies were turned off meanwhile', async () => {
    await welcomed('FAKE_A');
    t.setExtractor(async () => { t.setReplies({ mayAnswer: () => false }); return bao; });
    await get('FAKE_A', save());
    expect(said).toEqual([]);
  });

  it('and then nobody is waiting for that post any more', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', save());
    const asked: string[] = [];
    await queueReplies(t.asDb, { sendReply: async (id) => { asked.push(id); } }, (await t.db.select().from(posts))[0]!.id);
    expect(asked).toEqual([]);
  });
});

describe('"stop" and "start"', () => {
  it('stop is confirmed once, and then Fond saves without a word', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'Stop' });
    await get('FAKE_A', { text: 'stop!' });
    await get('FAKE_A', save());
    await get('FAKE_A', { text: 'hello?' });
    expect(texts()).toEqual([OPTED_OUT]);
    expect(await t.db.select().from(saves)).toHaveLength(1);
  });

  it('start brings the answers back', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'stop' }, { at: Date.now() - 2000 });
    await get('FAKE_A', { text: 'start' });
    await get('FAKE_A', save());
    expect(texts()).toEqual([OPTED_OUT, OPTED_IN, BAO]);
  });

  it('an old "start" that arrives late does not undo a newer "stop"', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'stop' });
    await get('FAKE_A', { text: 'start' }, { at: Date.now() - 60_000 });
    await get('FAKE_A', save());
    expect(texts()).toEqual([OPTED_OUT]);
  });

  it('an old "stop" that Meta sends again does not undo a newer "start"', async () => {
    await welcomed('FAKE_A');
    const at = Date.now() - 60_000;
    await get('FAKE_A', { text: 'stop' }, { at, id: 'FAKE_STOP' });
    await get('FAKE_A', { text: 'start' });
    await get('FAKE_A', { text: 'stop' }, { at, id: 'FAKE_STOP' });
    await get('FAKE_A', save());
    expect(texts()).toEqual([OPTED_OUT, OPTED_IN, BAO]);
  });

  it('an old "stop" that is only handled now does not undo a newer "start" either', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'start' });
    await get('FAKE_A', { text: 'stop' }, { at: Date.now() - 60_000 });
    await get('FAKE_A', save());
    expect(texts()).toEqual([OPTED_IN, BAO]);
  });

  it('counts even while replies are off', async () => {
    t.setReplies({ mayAnswer: () => false });
    await get('FAKE_A', { text: 'stop' });
    t.setReplies({ mayAnswer: () => true });
    await get('FAKE_A', save());
    expect(said).toEqual([]);
  });

  it('counts when it comes in while the post is being read, and between two messages', async () => {
    t.setExtractor(async () => { await t.db.update(users).set({ dmOptedOutAt: new Date() }); return bao; });
    await get('FAKE_A', save());
    expect(said).toEqual([]);

    t.setExtractor(async () => bao);
    t.setReplies({ send: async (to, text) => { said.push([to, text]); await t.db.update(users).set({ dmOptedOutAt: new Date() }); return { outcome: 'sent', messageId: 'FAKE_OUT' }; } });
    await get('FAKE_B', save(2));
    expect(texts()).toEqual([WELCOME]);
  });
});

describe('other messages', () => {
  it('"hi" from someone new gets the welcome, and later the help, once a day', async () => {
    await get('FAKE_A', { text: 'hi' });
    expect(texts()).toEqual([WELCOME]);
    for (const text of ['what is this', 'thanks', 'ok']) await get('FAKE_A', { text });
    expect(texts()).toEqual([WELCOME, HELP]);
  });

  it('photos get one answer a day', async () => {
    await welcomed('FAKE_A');
    for (let i = 0; i < 3; i++) await get('FAKE_A', { attachments: [{ type: 'image', payload: {} }] });
    expect(texts()).toEqual([UNSUPPORTED]);
  });
});

describe('"connect"', () => {
  const app = { linkFor: (code: string) => `https://fond.example/l/${code}`, usernameOf: async (): Promise<string | null> => 'fake_a' };
  const codeIn = (text: string) => /https:\/\/fond\.example\/l\/([0-9a-f]{20})$/.exec(text)?.[1];

  it('is a word like any other while there is no app', async () => {
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'connect' });
    expect(texts()).toEqual([HELP]);
    expect(repliesTo({ senders: [], from: { accessToken: 'x', accountId: 'x', graphVersion: 'x' } }).app).toBeNull();
    expect(repliesTo({ senders: [], from: { accessToken: 'x', accountId: 'x', graphVersion: 'x' }, appUrl: 'https://fond.example' }).app!.linkFor('c0de')).toBe('https://fond.example/l/c0de');
  });

  it('gets a link for 15 minutes, after the welcome, and notes whose Instagram it is', async () => {
    t.setReplies({ app });
    await get('FAKE_A', { text: 'Connect!' });
    expect(texts()[0]).toBe(WELCOME);
    expect(said).toHaveLength(2);
    const [row] = await t.db.select().from(linkCodes);
    expect(row!.codeHash).toBe(hashToken(codeIn(texts()[1]!)!));
    expect(Math.round((+row!.expiresAt - Date.now()) / 60_000)).toBe(15);
    expect(await t.db.select().from(users)).toMatchObject([{ id: row!.userId, igSenderId: 'FAKE_A', igUsername: 'fake_a' }]);
  });

  it('a new link replaces the one before', async () => {
    t.setReplies({ app });
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'connect' });
    await get('FAKE_A', { text: 'connect' });
    const codes = texts().map((text) => hashToken(codeIn(text)!));
    expect(codes[0]).not.toBe(codes[1]);
    expect((await t.db.select().from(linkCodes)).map((c) => c.codeHash)).toEqual([codes[1]]);
  });

  it('a message Meta repeats does not break the link that was sent', async () => {
    t.setReplies({ app });
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'connect' }, { id: 'FAKE_SAME' });
    await t.queue.sendReply('FAKE_SAME', t.asDb); // as when a worker died after sending
    await t.drain();
    expect(said).toHaveLength(1);
    expect((await t.db.select().from(linkCodes))[0]!.codeHash).toBe(hashToken(codeIn(texts()[0]!)!));
  });

  it('keeps the name it knew when Instagram does not tell', async () => {
    await welcomed('FAKE_A');
    t.setReplies({ app });
    await get('FAKE_A', { text: 'connect' });
    t.setReplies({ app: { ...app, usernameOf: async () => null } });
    await get('FAKE_A', { text: 'connect' });
    expect((await t.db.select().from(users))[0]!.igUsername).toBe('fake_a');
  });

  it('someone who is connected hears that, and gets no link', async () => {
    t.setReplies({ app });
    await t.db.insert(users).values({ id: crypto.randomUUID(), igSenderId: 'FAKE_A', appleSub: 'FAKE_SUB', welcomedAt: new Date() });
    await get('FAKE_A', { text: 'connect' });
    await get('FAKE_A', { text: 'hi' });
    expect(texts()).toEqual([CONNECTED, HELP]);
    expect(await t.db.select().from(linkCodes)).toEqual([]);
  });

  it('the help mentions it once there is an app', async () => {
    t.setReplies({ app });
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'hi' });
    expect(texts()).toEqual([`${HELP}\n${HELP_CONNECT}`]);
  });

  it('sends nothing after "stop"', async () => {
    t.setReplies({ app });
    await welcomed('FAKE_A');
    await get('FAKE_A', { text: 'stop' });
    await get('FAKE_A', { text: 'connect' });
    expect(texts()).toEqual([OPTED_OUT]);
    expect(await t.db.select().from(linkCodes)).toEqual([]);
  });
});

describe('when Meta does not take it', () => {
  const tryAgain: SendResult = { outcome: 'try_again', error: 'Meta error 4 (HTTP 400)' };

  it('tries again later, and says it once', async () => {
    answers = [tryAgain, { outcome: 'sent', messageId: 'FAKE_W' }, tryAgain];
    await get('FAKE_A', save());
    expect(texts()).toEqual([WELCOME, WELCOME, BAO, BAO]); // the first of each pair wasn't sent
    expect((await t.db.select().from(outboundMessages)).map((o) => o.status)).toEqual(['sent', 'sent']);
  });

  it.each<SendResult>([{ outcome: 'unknown', error: 'No answer' }, { outcome: 'refused', why: 'window_closed', error: 'Meta error 10/2534022' }])('does not repeat it when it is $outcome', async (answer) => {
    await welcomed('FAKE_A');
    answers = [answer];
    await get('FAKE_A', save());
    expect(texts()).toEqual([BAO]);
    expect(await t.db.select().from(outboundMessages)).toMatchObject([{ status: answer.outcome, error: (answer as { error: string }).error }]);
  });

  it('does not repeat it when the worker died while sending', async () => {
    await welcomed('FAKE_A');
    const [user] = await t.db.select().from(users);
    t.setExtractor(async () => { await t.db.insert(outboundMessages).values({ id: crypto.randomUUID(), userId: user!.id, inboundMid: 'FAKE_DIED', kind: 'save_reply', status: 'sending' }); return bao; });
    await t.deliver(message('FAKE_A', save(), { id: 'FAKE_DIED' }));
    await t.drain();
    await t.queue.sendReply('FAKE_DIED', t.asDb);
    await t.drain();
    expect(said).toEqual([]);
  });

  it('goes on with the answer when the worker died while sending the welcome', async () => {
    t.setExtractor(async () => {
      const [user] = await t.db.select().from(users);
      await t.db.insert(outboundMessages).values({ id: crypto.randomUUID(), userId: user!.id, inboundMid: 'FAKE_DIED', kind: 'welcome', status: 'sending' });
      return bao;
    });
    await get('FAKE_A', save(), { id: 'FAKE_DIED' });
    expect(texts()).toEqual([BAO]);
    expect((await t.db.select().from(users))[0]!.welcomedAt).not.toBeNull();
  });

  it('says nothing more to someone who did not get told that Fond is a bot', async () => {
    answers = [{ outcome: 'refused', why: 'rejected', error: 'Meta error 100' }];
    await get('FAKE_A', save());
    expect(texts()).toEqual([WELCOME]);
    expect((await t.db.select().from(users))[0]!.welcomedAt).toBeNull();
  });
});

it('deleting a person deletes every trace of the conversation, and deleting a delivery keeps it answered', async () => {
  await get('FAKE_A', save());
  await t.db.delete(webhookEvents);
  expect(await t.db.select().from(inboundMessages)).toMatchObject([{ eventId: null }]);
  await t.db.delete(users).where(eq(users.igSenderId, 'FAKE_A'));
  for (const table of [inboundMessages, outboundMessages, saves]) expect(await t.db.select().from(table)).toEqual([]);
});

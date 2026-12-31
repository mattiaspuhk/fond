import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { and, eq, ne } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { extractions, postKeys, placeCorrections, posts, saves, users, webhookEvents } from '../src/db/schema.ts';
import { placeholderExtractor } from '../src/jobs/extractPost.ts';
import { processWebhook } from '../src/jobs/processWebhook.ts';
import { EXTRACT_POST, PROCESS_WEBHOOK } from '../src/jobs/queue.ts';
import { readMessages } from '../src/instagram/messages.ts';
import { sweepWebhooks } from '../src/jobs/sweepWebhooks.ts';
import { effectiveCategory } from '../src/lib/categories.ts';
import { newId } from '../src/lib/ids.ts';
import { testServer } from './helpers.ts';

let t: Awaited<ReturnType<typeof testServer>>;
beforeEach(async () => { t = await testServer(); });
afterEach(async () => { await t.close(); });

// FAKE deliveries, shaped like the real ones recorded in piece 1.
let clock = 1765886400000;
let mid = 0;
type Attachment = { type: string; payload: Record<string, unknown> };
function message(sender: string, content: { attachments?: Attachment[]; text?: string; is_echo?: boolean }) {
  clock += 1000;
  return {
    object: 'instagram',
    entry: [{ id: 'FAKE_ACCOUNT', time: clock, messaging: [{ sender: { id: sender }, recipient: { id: 'FAKE_ACCOUNT' }, timestamp: clock, message: { mid: `FAKE_${++mid}`, ...content } }] }],
  };
}
const dmShare = (sender: string, id = '10000000000000001', code = 'FAKEcode1', caption = 'Best bao in Soho\n\n#london') =>
  message(sender, { attachments: [{ type: 'ig_reel', payload: { url: `https://www.instagram.com/reel/${code}/`, title: caption, reel_video_id: id } }] });
const collectionSave = (sender: string, id = '10000000000000001', signature = 'FAKE') =>
  message(sender, { attachments: [{ type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${id}&signature=${signature}` } }] });
const pastedLink = (sender: string, code = 'FAKEcode1') => message(sender, { text: `look https://www.instagram.com/reel/${code}/?igsh=FAKE` });

async function state() {
  return {
    users: await t.db.select().from(users),
    posts: await t.db.select().from(posts),
    saves: await t.db.select().from(saves),
    extractions: await t.db.select().from(extractions).orderBy(extractions.createdAt),
    keys: (await t.db.select().from(postKeys)).map((k) => k.key).sort(),
  };
}

describe('one post, however many people save it', () => {
  it('two people sharing the same reel make 1 post, 2 saves and 1 extraction', async () => {
    expect((await t.deliver(dmShare('FAKE_A'))).status).toBe(200);
    expect((await t.deliver(dmShare('FAKE_B'))).status).toBe(200);
    await t.drain();
    const s = await state();
    expect([s.users.length, s.posts.length, s.saves.length, s.extractions.length]).toEqual([2, 1, 2, 1]);
    expect(s.posts[0]).toMatchObject({ platform: 'instagram', platformPostId: '10000000000000001', shortcode: 'FAKEcode1', mediaKind: 'reel', url: 'https://www.instagram.com/reel/FAKEcode1/' });
    expect(s.extractions[0]).toMatchObject({ status: 'done', isCurrent: true, category: 'other', title: 'Best bao in Soho' });
  });

  it('handling the same delivery twice, or Meta sending it twice, makes 1 save', async () => {
    const payload = dmShare('FAKE_A');
    await t.deliver(payload);
    await t.deliver(payload);
    await t.drain();
    for (const e of await t.db.select().from(webhookEvents)) {
      expect(e.processedAt).not.toBeNull();
      expect(await processWebhook(t.asDb, t.queue, e.id, placeholderExtractor)).toEqual({ saves: 0 });
    }
    await t.drain();
    const s = await state();
    expect([s.posts.length, s.saves.length, s.extractions.length]).toEqual([1, 1, 1]);
  });

  // The recordings stay on the developer's machine, so this is skipped in a fresh clone.
  const dir = new URL('../fixtures/dm-test/', import.meta.url).pathname;
  it.skipIf(!existsSync(dir))('every real delivery recorded in piece 1 becomes a save, and the "Hi" does not', async () => {
    for (const f of readdirSync(dir).filter((x) => /^\d+\.json$/.test(x))) await t.deliver(readFileSync(dir + f, 'utf8'));
    await t.drain();
    const s = await state();
    expect([s.users.length, s.posts.length, s.saves.length, s.extractions.length]).toEqual([1, 5, 5, 5]);
    expect(s.posts.every((p) => p.caption && p.platformPostId)).toBe(true);
  });
});

describe('a post that arrives in pieces', () => {
  it('a collection save alone is kept, with the video link but no caption or page link', async () => {
    await t.deliver(collectionSave('FAKE_A'));
    await t.drain();
    const s = await state();
    expect(s.posts).toHaveLength(1);
    expect(s.posts[0]).toMatchObject({ platformPostId: '10000000000000001', url: null, caption: null });
    expect(s.posts[0]!.mediaUrl).toContain('asset_id=10000000000000001');
    expect(s.saves).toHaveLength(1);
    expect(s.extractions[0]).toMatchObject({ isCurrent: true, title: null });
  });

  it('a later DM share adds the caption and link, and the post is extracted again', async () => {
    await t.deliver(collectionSave('FAKE_A'));
    await t.drain();
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    const s = await state();
    expect([s.posts.length, s.saves.length]).toEqual([1, 1]);
    expect(s.posts[0]).toMatchObject({ shortcode: 'FAKEcode1', contentVersion: 2, mediaKind: 'reel' });
    expect(s.posts[0]!.mediaUrl).toContain('asset_id=');
    expect(s.extractions.map((e) => [e.isCurrent, e.title])).toEqual([[false, null], [true, 'Best bao in Soho']]);
  });

  it('works in the other order too', async () => {
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    await t.deliver(collectionSave('FAKE_A'));
    await t.drain();
    const s = await state();
    expect([s.posts.length, s.saves.length, s.extractions.length]).toEqual([1, 1, 2]);
    expect(s.posts[0]!.caption).toContain('Best bao');
    expect(s.posts[0]!.mediaUrl).toContain('asset_id=');
  });

  it('a fresh video link replaces the old one without extracting again', async () => {
    await t.deliver(collectionSave('FAKE_A', undefined, 'OLD'));
    await t.drain();
    await t.deliver(collectionSave('FAKE_B', undefined, 'NEW'));
    await t.drain();
    const s = await state();
    expect(s.posts[0]!.mediaUrl).toContain('signature=NEW');
    expect([s.posts.length, s.saves.length, s.extractions.length]).toEqual([1, 2, 1]);
  });

  it("joining two posts keeps both notes, the later deletion, and the better result if extracting again fails", async () => {
    await t.deliver(pastedLink('FAKE_A'));
    await t.deliver(collectionSave('FAKE_A'));
    await t.deliver(pastedLink('FAKE_B'));
    await t.deliver(collectionSave('FAKE_B'));
    await t.drain();
    const [pasted] = await t.db.select().from(posts).where(eq(posts.shortcode, 'FAKEcode1'));
    const [video] = await t.db.select().from(posts).where(eq(posts.platformPostId, '10000000000000001'));
    const [a] = await t.db.select().from(users).where(eq(users.igSenderId, 'FAKE_A'));
    const copy = (postId: string, ofA: boolean) => and(eq(saves.postId, postId), ofA ? eq(saves.userId, a!.id) : ne(saves.userId, a!.id));
    await t.db.update(saves).set({ note: 'book for Anna' }).where(copy(pasted!.id, true));
    await t.db.update(saves).set({ note: 'closed Mondays', confirmedPlace: 'Bao' }).where(copy(video!.id, true));
    const [older] = await t.db.select().from(saves).where(copy(pasted!.id, true));
    const [newer] = await t.db.select().from(saves).where(copy(video!.id, true));
    await t.db.insert(placeCorrections).values([
      { saveId: older!.id, foundName: 'Bao', name: 'Older' }, { saveId: older!.id, foundName: 'Bar', name: 'Only here' }, { saveId: newer!.id, foundName: 'Bao', name: 'Newer' },
    ]);
    await t.db.update(saves).set({ deletedAt: new Date(clock + 10) }).where(copy(pasted!.id, false));
    await t.db.update(saves).set({ deletedAt: new Date(clock + 20) }).where(copy(video!.id, false));
    await t.db.update(extractions).set({ title: 'Read from the video' }).where(eq(extractions.postId, video!.id));

    t.setExtractor(async () => { throw new Error('model down'); });
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0 });
    await t.deliver(dmShare('FAKE_C'));
    await t.drain();
    const s = await state();
    const ofA = s.saves.find((x) => x.userId === a!.id)!;
    expect(ofA.note).toBe('book for Anna\nclosed Mondays');
    expect(ofA.confirmedPlace).toBe('Bao');
    expect((await t.db.select().from(placeCorrections)).map((c) => [c.saveId, c.name]).sort()).toEqual([[ofA.id, 'Newer'], [ofA.id, 'Only here']]);
    expect(s.saves.find((x) => x.deletedAt)!.deletedAt).toEqual(new Date(clock - 1000 + 20));
    expect(s.extractions.filter((e) => e.isCurrent).map((e) => e.title)).toEqual(['Read from the video']);
  });

  it('joins two posts once something shows they are the same one', async () => {
    await t.deliver(pastedLink('FAKE_A')); // knows only the shortcode
    await t.deliver(collectionSave('FAKE_A')); // knows only the media ID
    await t.deliver(collectionSave('FAKE_B'));
    await t.drain();
    expect((await state()).posts).toHaveLength(2);
    const [pasted] = await t.db.select().from(posts).where(eq(posts.shortcode, 'FAKEcode1'));
    const [video] = await t.db.select().from(posts).where(eq(posts.platformPostId, '10000000000000001'));
    await t.db.update(saves).set({ note: 'for May' }).where(eq(saves.postId, video!.id));

    await t.deliver(dmShare('FAKE_C')); // knows both
    await t.drain();
    const s = await state();
    expect(s.posts.map((p) => p.id)).toEqual([pasted!.id]);
    expect(s.posts[0]).toMatchObject({ platformPostId: '10000000000000001', shortcode: 'FAKEcode1' });
    expect(s.posts[0]!.mediaUrl).toContain('asset_id=');
    expect(s.saves).toHaveLength(3); // one each for A, B and C
    expect(s.saves.filter((x) => x.note === 'for May')).toHaveLength(2);
    expect(s.keys).toEqual(['ig:code:FAKEcode1', 'ig:id:10000000000000001']);
    expect(s.extractions.filter((e) => e.isCurrent).map((e) => e.title)).toEqual(['Best bao in Soho']);
  });
});

describe('deleting and saving again', () => {
  it('an old message handled late does not bring a deleted save back, but a new share does', async () => {
    const payload = dmShare('FAKE_A');
    await t.deliver(payload);
    await t.drain();
    await t.db.update(saves).set({ deletedAt: new Date(clock + 500) });
    await t.deliver(payload);
    await t.drain();
    expect((await state()).saves[0]!.deletedAt).not.toBeNull();
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    const s = await state();
    expect(s.saves).toHaveLength(1);
    expect(s.saves[0]!.deletedAt).toBeNull();
  });
});

describe('messages with more than one thing in them', () => {
  const one = async (content: Parameters<typeof message>[1]) => {
    await t.deliver(message('FAKE_A', content));
    await t.drain();
    return (await state()).posts;
  };

  it('saves every post linked in a message, and not the advert beside it', async () => {
    const found = await one({ text: 'https://... https://www.instagram.com/reel/AAA/ https://vm.tiktok.com/ZFAKE1/ https://www.instagram.com/reel/AAA/ Get the app: https://www.tiktok.com/download' });
    expect(found.map((p) => p.url).sort()).toEqual(['https://vm.tiktok.com/ZFAKE1/', 'https://www.instagram.com/reel/AAA/']);
  });

  it('saves the link when the attachment is only a photo', async () => {
    const found = await one({ text: 'https://www.instagram.com/reel/AAA/', attachments: [{ type: 'image', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=9&signature=FAKE' } }] });
    expect(found.map((p) => p.shortcode)).toEqual(['AAA']);
  });

  it('keeps the words around a link off the shared post', async () => {
    const [post] = await one({ text: 'for Anna, door code 4471 https://example.com/hotel' });
    expect(JSON.stringify(post)).not.toMatch(/Anna|4471/);
    expect(post!.url).toBe('https://example.com/hotel');
  });

  it('a link it cannot read costs nobody else their save', async () => {
    const bad = message('FAKE_B', { text: `https://www.tiktok.com/@100%/video/7000000000000000001 https://example.com/${'菜'.repeat(900)}` });
    const good = dmShare('FAKE_A');
    bad.entry[0]!.messaging[0]!.timestamp = 1e17;
    good.entry.push(bad.entry[0]!);
    await t.deliver(good);
    await t.deliver(message('FAKE_B', { text: `https://example.com/${'菜'.repeat(900)}` }));
    await t.drain();
    const s = await state();
    expect([s.users.length, s.posts.length, s.saves.length]).toEqual([2, 3, 3]);
  });

  it('reports an attachment type it does not know instead of dropping it silently', () => {
    const payload = message('FAKE_A', { attachments: [{ type: 'ig_new_thing', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=9&signature=FAKE' } }] });
    expect(readMessages({ id: 'x', receivedAt: new Date(), payload })).toMatchObject([{ kind: 'unsupported', shares: [], unidentified: ['ig_new_thing'] }]);
  });
});

describe('what is not a save', () => {
  it('ignores plain text, our own replies and photos from the phone', async () => {
    await t.deliver(message('FAKE_A', { text: 'hi' }));
    await t.deliver(message('FAKE_ACCOUNT', { text: 'https://www.instagram.com/reel/FAKEcode1/', is_echo: true }));
    await t.deliver(message('FAKE_A', { attachments: [{ type: 'image', payload: { url: 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=10000000000000009&signature=FAKE' } }] }));
    await t.drain();
    const s = await state();
    expect([s.users.length, s.posts.length, s.saves.length]).toEqual([1, 0, 0]);
    expect((await t.db.select().from(webhookEvents)).every((e) => e.processedAt)).toBe(true);
  });

  it('never processes a delivery with a bad signature', async () => {
    const res = await t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': 'sha256=00' }, body: JSON.stringify(dmShare('FAKE_A')) });
    expect(res.status).toBe(401);
    // One from before these were only counted.
    const id = newId();
    await t.db.insert(webhookEvents).values({ id, signatureValid: false, payload: dmShare('FAKE_A'), headers: {}, rawBody: '' });
    await processWebhook(t.asDb, t.queue, id, placeholderExtractor);
    expect((await state()).saves).toHaveLength(0);
  });
});

describe('when something breaks', () => {
  it('a failed extraction leaves the save in place, under other', async () => {
    t.setExtractor(async () => { throw new Error('model down'); });
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0 });
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    const s = await state();
    expect(s.saves).toHaveLength(1);
    expect(s.extractions).toMatchObject([{ status: 'failed', isCurrent: false, error: 'model down' }]);
    const current = s.extractions.find((e) => e.isCurrent);
    expect(effectiveCategory(s.saves[0]!.category, current?.category)).toBe('other');
  });

  it('answers 200 when the queue is down, and the sweeper picks the delivery up', async () => {
    t.setEnqueue(async () => { throw new Error('queue down'); });
    expect((await t.deliver(dmShare('FAKE_A'))).status).toBe(200);
    await t.drain();
    expect((await state()).saves).toHaveLength(0);

    expect(await sweepWebhooks(t.asDb, t.queue)).toBe(0); // too recent: it may still be on its way
    expect(await sweepWebhooks(t.asDb, t.queue, new Date(Date.now() + 61_000))).toBe(1);
    await t.drain();
    expect((await state()).saves).toHaveLength(1);
    expect(await sweepWebhooks(t.asDb, t.queue, new Date(Date.now() + 61_000))).toBe(0);
  });

  it('does not save half a delivery: if queueing the extraction fails, the save is undone and retried', async () => {
    t.setEnqueue(async () => {});
    await t.deliver(dmShare('FAKE_A'));
    const [event] = await t.db.select().from(webhookEvents);
    await expect(processWebhook(t.asDb, { ...t.queue, extractPost: async () => { throw new Error('queue down'); } }, event!.id, placeholderExtractor)).rejects.toThrow('queue down');
    expect((await state()).saves).toHaveLength(0);
    expect(await processWebhook(t.asDb, t.queue, event!.id, placeholderExtractor)).toEqual({ saves: 1 });
  });

  it('gives up on an extraction that never answers', async () => {
    t.setExtractor(() => new Promise(() => {}));
    await t.boss.updateQueue(EXTRACT_POST, { retryLimit: 0, expireInSeconds: 1 });
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    expect((await state()).extractions).toMatchObject([{ status: 'failed', isCurrent: false }]);
  });

  it('a new extractor runs again on a post that is saved again, and only once', async () => {
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    t.setExtractor(async () => ({ category: 'food_place', title: 'Bao', summary: null, tags: [], data: null }), 'places-1');
    for (const who of ['FAKE_B', 'FAKE_C']) { await t.deliver(dmShare(who)); await t.drain(); }
    expect((await state()).extractions.map((e) => [e.pipelineVersion, e.isCurrent])).toEqual([['placeholder-1', false], ['places-1', true]]);
  });

  it('stops retrying a delivery that can never be handled, and says why', async () => {
    await t.boss.updateQueue(PROCESS_WEBHOOK, { retryLimit: 0 });
    await t.client.exec('alter table users rename to gone');
    await t.deliver(dmShare('FAKE_A'));
    await t.drain();
    await t.client.exec('alter table gone rename to users');
    const [event] = await t.db.select().from(webhookEvents);
    expect(event!.processError).toBe('Database query failed: relation "users" does not exist');
    expect(await sweepWebhooks(t.asDb, t.queue, new Date(Date.now() + 61_000))).toBe(0);
  });
});

describe('effectiveCategory', () => {
  it("prefers the user's choice, then the extraction's, then other", () => {
    expect(effectiveCategory('recipe', 'food_place')).toBe('recipe');
    expect(effectiveCategory(null, 'food_place')).toBe('food_place');
    expect(effectiveCategory(null, null)).toBe('other');
    expect(effectiveCategory('made_up', null)).toBe('other');
  });
});

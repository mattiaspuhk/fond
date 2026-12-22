import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readMessages } from '../src/instagram/messageKinds.ts';
import { parseDelivery } from '../src/instagram/shares.ts';

const asDelivery = (payload: unknown) => ({ id: 'FAKE_EVENT', receivedAt: new Date('2025-12-16T12:00:00Z'), payload });
const event = (message: object | null, over: object = {}) =>
  ({ sender: { id: 'FAKE_A' }, recipient: { id: 'FAKE_FOND' }, timestamp: 1765886400000, ...(message && { message: { mid: 'FAKE_MID', ...message } }), ...over });
const delivery = (...messaging: object[]) => asDelivery({ object: 'instagram', entry: [{ id: 'FAKE_FOND', time: 1765886400000, messaging }] });
const kindOf = (message: object) => readMessages(delivery(event(message)))[0]?.kind;
const attachment = (type: string, payload: object = {}) => ({ attachments: [{ type, payload }] });
const media = (id: string) => ({ url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${id}&signature=FAKE` });

describe('what a message is', () => {
  it('a post from the collection, the share button or a link', () => {
    expect(kindOf(attachment('unsupported_type', media('10000000000000001')))).toBe('shared_post');
    expect(kindOf(attachment('ig_reel', { url: 'https://www.instagram.com/reel/FAKEcode1/', reel_video_id: '10000000000000001' }))).toBe('shared_post');
    expect(kindOf({ text: 'look https://www.instagram.com/reel/FAKEcode1/' })).toBe('link');
  });

  it.each(['stop', 'STOP', ' Stop! ', 'Stop. 🛑', 'please stop', 'Unsubscribe', 'opt-out', 'Opt out'])('%j opts out', (text) => expect(kindOf({ text })).toBe('opt_out'));
  it.each(['start', 'START!', 'opt-in'])('%j opts in', (text) => expect(kindOf({ text })).toBe('opt_in'));
  it.each(["don't stop", 'stop by this bar tomorrow', 'where do I start', 'hi', '❤️', 'non-stop'])('%j is only text', (text) => expect(kindOf({ text })).toBe('text'));

  it('a photo, a voice note, a post nobody can identify, or nothing at all', () => {
    for (const message of [attachment('image', { url: 'https://lookaside.fbsbx.com/x' }), attachment('audio'), attachment('ig_reel'), { is_unsupported: true }, { text: '  ' }]) expect(kindOf(message)).toBe('unsupported');
  });

  it('"stop" sent along with a post is about the post', () => {
    expect(kindOf({ text: 'stop', ...attachment('unsupported_type', media('10000000000000001')) })).toBe('shared_post');
  });
});

describe('which messages count', () => {
  it('not our own, not deleted ones, and not reads or reactions', () => {
    expect(readMessages(delivery(
      event({ text: 'hi', is_echo: true }), event({ text: 'hi', is_self: true }), event({ text: 'hi', is_deleted: true }),
      event({ text: 'hi' }, { sender: { id: 'FAKE_FOND' } }), event({ text: 'hi', mid: undefined }),
      event(null, { read: { mid: 'FAKE_MID' } }), event(null, { reaction: { mid: 'FAKE_MID', action: 'react', emoji: '❤️' } }),
    ))).toEqual([]);
  });

  it('each keeps its own ID and posts when several people share one delivery', () => {
    const found = readMessages(delivery(
      event({ mid: 'FAKE_1', ...attachment('unsupported_type', media('10000000000000001')) }),
      event({ mid: 'FAKE_2', text: 'stop' }, { sender: { id: 'FAKE_B' } }),
      event({ mid: 'FAKE_3', attachments: [{ type: 'unsupported_type', payload: media('10000000000000002') }, { type: 'unsupported_type', payload: media('10000000000000003') }] }, { sender: { id: 'FAKE_C' } }),
    ));
    expect(found.map((m) => [m.mid, m.senderId, m.kind, m.shares.map((s) => s.post.platformPostId)])).toEqual([
      ['FAKE_1', 'FAKE_A', 'shared_post', ['10000000000000001']],
      ['FAKE_2', 'FAKE_B', 'opt_out', []],
      ['FAKE_3', 'FAKE_C', 'shared_post', ['10000000000000002', '10000000000000003']],
    ]);
  });

  it.each([null, 'text', [], {}, { entry: [null, { messaging: 'no' }] }])('%j holds none', (payload) => expect(readMessages(asDelivery(payload))).toEqual([]));

  it('finds the same posts as saving does, in every FAKE delivery', () => {
    const dir = new URL('../fixtures/fake/meta/', import.meta.url).pathname;
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const d = asDelivery(JSON.parse(readFileSync(dir + f, 'utf8')));
      expect(readMessages(d).flatMap((m) => m.shares), f).toEqual(parseDelivery(d).shares);
    }
  });
});

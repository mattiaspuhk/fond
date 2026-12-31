import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { readMessages } from '../src/instagram/messages.ts';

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
  it.each(['connect', 'Connect.', 'LINK'])('%j asks for the app', (text) => expect(kindOf({ text })).toBe('connect'));
  it.each(["don't stop", 'stop by this bar tomorrow', 'where do I start', 'hi', '❤️', 'non-stop', 'can you connect me'])('%j is only text', (text) => expect(kindOf({ text })).toBe('text'));

  it('a photo, a voice note, a post nobody can identify, or nothing at all', () => {
    for (const message of [attachment('image', { url: 'https://lookaside.fbsbx.com/x' }), attachment('audio'), attachment('ig_reel'), { is_unsupported: true }, { text: '  ' }]) expect(kindOf(message)).toBe('unsupported');
  });

  it('"stop" sent along with a post is about the post', () => {
    expect(kindOf({ text: 'stop', ...attachment('unsupported_type', media('10000000000000001')) })).toBe('shared_post');
  });
});

describe('which messages count', () => {
  it('of a message with a great many posts, the first 20', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const attachments = Array.from({ length: 25 }, (_, i) => ({ type: 'unsupported_type', payload: media(`1000000000000${1000 + i}`) }));
    const [message] = readMessages(delivery(event({ attachments })));
    expect(message!.shares.map((share) => share.post.platformPostId)).toEqual(attachments.slice(0, 20).map((_, i) => `1000000000000${1000 + i}`));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('not our own, not deleted ones, and not reads or reactions', () => {
    expect(readMessages(delivery(
      event({ text: 'hi', is_echo: true }), event({ text: 'hi', is_self: true }), event({ text: 'hi', is_deleted: true }),
      event({ text: 'hi' }, { sender: { id: 'FAKE_FOND' } }), event({ text: 'hi' }, { sender: {} }),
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

  it('a message without an ID still holds its post, so it is saved', () => {
    expect(readMessages(delivery(event({ mid: undefined, ...attachment('unsupported_type', media('10000000000000001')) })))).toMatchObject([{ mid: null, kind: 'shared_post', shares: [{ senderId: 'FAKE_A' }] }]);
  });

  it('every FAKE delivery reads as what it is', () => {
    const dir = new URL('../fixtures/fake/meta/', import.meta.url).pathname;
    const kinds = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) =>
      [f.slice(0, 2), readMessages(asDelivery(JSON.parse(readFileSync(dir + f, 'utf8')))).map((m) => `${m.kind} ${m.shares.length}`)]));
    expect(kinds).toEqual({
      '01': ['shared_post 1'], '02': ['shared_post 1'], '03': ['shared_post 1'], '04': ['link 1'], '05': ['text 0'], '06': ['unsupported 0'], '07': ['shared_post 1'], '08': ['shared_post 1'], '09': ['shared_post 1'],
    });
  });
});

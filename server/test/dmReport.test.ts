import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { captionCut, extractItems, linkKindFromContentType, linkKindFromShape, linkShape, shortcodeFrom } from '../src/instagram/dmReport.ts';
import { Sanitizer } from '../src/lib/sanitize.ts';

const dir = new URL('../fixtures/fake/meta/', import.meta.url).pathname;
const rows = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f, i) => ({ id: f, receivedAt: new Date(i), payload: JSON.parse(readFileSync(dir + f, 'utf8')) }));

describe('extractItems on the FAKE deliveries', () => {
  const items = extractItems(rows);

  it('gives one row per message or attachment, including several messages in one delivery', () => {
    expect(items.map((i) => i.kind)).toEqual(['ig_reel', 'ig_reel', 'ig_post', 'text', 'text', 'no text or attachment', 'ig_reel', 'text', 'unsupported_type', 'ig_reel']);
  });

  it('reads the reel fields', () => {
    expect(items[0]).toMatchObject({ senderId: 'FAKE_SENDER_1', videoId: 'FAKE_REEL_VIDEO_1', shortcode: 'FAKEshort01', linkShape: 'www.instagram.com/reel/<shortcode>/' });
    expect(items[0]!.caption).toMatch(/^FAKE caption/);
  });

  it('reads a pasted link from a text message', () => {
    expect(items[3]).toMatchObject({ kind: 'text', shortcode: 'FAKEshort01' });
  });

  it('records flags and undocumented fields', () => {
    expect(items[5]!.flags).toEqual(['is_unsupported']);
    expect(items[6]!.extraFields).toEqual(['payload.fake_undocumented_field']);
    expect(items[7]!.flags).toEqual(['is_echo']);
  });
});

describe('link helpers', () => {
  it('reads shortcodes from reel, reels, p and tv links only on Instagram hosts', () => {
    expect(shortcodeFrom('https://www.instagram.com/reel/ABC123/')).toBe('ABC123');
    expect(shortcodeFrom('https://www.instagram.com/reels/ABC123')).toBe('ABC123');
    expect(shortcodeFrom('https://www.instagram.com/someone/p/ABC123/')).toBe('ABC123');
    expect(shortcodeFrom('https://example.com/reel/ABC123/')).toBeNull();
  });

  it('describes CDN link shapes without their tokens', () => {
    expect(linkShape('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=123456789&signature=abc')).toBe('lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=…&signature=…');
  });

  it('decides page or video from host and path, and asks for a HEAD otherwise', () => {
    expect(linkKindFromShape('https://www.instagram.com/reel/X/')).toEqual({ kind: 'page', needsHead: false });
    expect(linkKindFromShape('https://scontent.cdninstagram.com/v/t50/abc.mp4?x=1')).toEqual({ kind: 'video', needsHead: false });
    expect(linkKindFromShape('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1').needsHead).toBe(true);
    expect(linkKindFromContentType('video/mp4')).toBe('video');
    expect(linkKindFromContentType('text/html; charset=utf-8')).toBe('page');
  });

  it('flags cut captions', () => {
    expect(captionCut('FAKE and then...', [10])).toMatch(/^yes/);
    expect(captionCut('a'.repeat(300), [300, 299, 301, 80])).toMatch(/^maybe: 3 captions cluster/);
    expect(captionCut('FAKE short. #tag', [16])).toBe('no sign');
  });
});

describe('Sanitizer', () => {
  it('replaces sender IDs consistently and redacts URL query values', () => {
    const s = new Sanitizer();
    const out = s.value({ entry: [{ id: '17841400000000001', messaging: [{ sender: { id: '9990001' }, recipient: { id: '17841400000000001' }, message: { mid: 'aWdfZAG1', text: 'see https://www.instagram.com/reel/X/?igsh=REALTRACKER' } }] }] }) as any;
    const m = out.entry[0].messaging[0];
    expect(m.sender.id).toBe('FAKE_IGSID_2');
    expect(m.recipient.id).toBe('FAKE_IGSID_1');
    expect(out.entry[0].id).toBe('FAKE_IGSID_1');
    expect(m.message.mid).toBe('FAKE_MID_1');
    expect(m.message.text).toBe('see https://www.instagram.com/reel/X/?igsh=REDACTED');
    expect(JSON.stringify(out)).not.toMatch(/9990001|REALTRACKER|aWdfZAG1/);
  });
});

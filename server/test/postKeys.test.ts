import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cleanUrl, identifyLink } from '../src/lib/postKeys.ts';
import { findUrls } from '../src/tiktok/links.ts';

const key = (url: string) => identifyLink(url)?.key;

describe('findUrls', () => {
  it('takes the whole link and leaves the sentence around it', () => {
    for (const [text, want] of [
      ["see https://example.com/St_Paul's_Cathedral.", "https://example.com/St_Paul's_Cathedral"],
      ['(https://example.com/Georgia_(country))', 'https://example.com/Georgia_(country)'],
      ['“https://example.com/a”…', 'https://example.com/a'],
      ['[https://example.com/a]!', 'https://example.com/a'],
      ['https://example.com/a', 'https://example.com/a'],
    ]) expect(findUrls(text!), text).toEqual([want]);
  });
});

describe('identifyLink', () => {
  it('gives every shape of an Instagram link the same key', () => {
    for (const url of [
      'https://www.instagram.com/reel/FAKEshort01/',
      'https://www.instagram.com/reel/FAKEshort01/?igsh=FAKETRACKING',
      'https://instagram.com/reels/FAKEshort01',
      'https://www.instagram.com/p/FAKEshort01/?utm_source=ig_web_copy_link',
      'https://www.instagram.com/fake.creator/reel/FAKEshort01/',
    ]) expect(key(url), url).toBe('ig:code:FAKEshort01');
  });

  it('keeps shortcodes case-sensitive', () => {
    expect(key('https://www.instagram.com/reel/AbC/')).not.toBe(key('https://www.instagram.com/reel/abc/'));
  });

  it('reads the ID and handle from a full TikTok link and drops the sharer', () => {
    const link = identifyLink('https://www.tiktok.com/@fake.creator/video/7000000000000000001?_r=1&_t=FAKETRACKING&u_code=FAKE');
    expect(link).toMatchObject({
      platform: 'tiktok', key: 'tt:id:7000000000000000001', platformPostId: '7000000000000000001', authorHandle: 'fake.creator', mediaKind: 'video',
      url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000001',
    });
  });

  it('keeps a TikTok short link apart, because it hides the video ID', () => {
    expect(key('https://vm.tiktok.com/ZFAKE123/')).toBe('tt:short:ZFAKE123');
    expect(key('https://www.tiktok.com/t/ZTFAKE456/')).toBe('tt:short:ZTFAKE456');
  });

  it('finds the ID in every other shape of TikTok link', () => {
    for (const path of ['@/video/7000000000000000001', 'embed/v2/7000000000000000001', 'player/v1/7000000000000000001', 'share/video/7000000000000000001']) {
      expect(identifyLink(`https://www.tiktok.com/${path}`), path).toMatchObject({ key: 'tt:id:7000000000000000001', authorHandle: null });
    }
    expect(identifyLink('https://www.tiktok.com/@100%/video/7000000000000000001')).toMatchObject({ key: 'tt:id:7000000000000000001', authorHandle: '100%' });
  });

  it('does not mistake a share link or a sound for a reel', () => {
    for (const path of ['share/reel/FAKEtoken1', 'share/p/FAKEtoken1', 'reels/audio/111111']) {
      const link = identifyLink(`https://www.instagram.com/${path}/?igsh=x`)!;
      expect(link, path).toMatchObject({ platform: 'instagram', shortcode: null, url: `https://www.instagram.com/${path}/` });
      expect(link.key).not.toBe(key(`https://www.instagram.com/${path}2/`));
    }
  });

  it('keeps pages apart when a site puts the page after #/', () => {
    expect(key('https://app.example.com/#/recipes/42')).not.toBe(key('https://app.example.com/#/recipes/43'));
  });

  it('shortens a key too long for Postgres to index, and keeps different links apart', () => {
    const long = (end: string) => key(`https://example.com/${'菜'.repeat(900)}${end}`)!;
    expect(long('1').length).toBeLessThan(100);
    expect(long('1')).toBe(long('1'));
    expect(long('1')).not.toBe(long('2'));
  });

  it('treats a web page as the same page whatever the tracking', () => {
    const want = key('https://example.com/recipes/pancakes?page=2&size=4');
    for (const url of [
      'http://example.com/recipes/pancakes?size=4&page=2',
      'https://example.com/recipes/pancakes/?page=2&size=4&utm_source=x&fbclid=y#comments',
      'https://www.example.com/recipes/pancakes?page=2&size=4&srsltid=z&mc_cid=1',
    ]) expect(key(url), url).toBe(want);
    expect(key('https://example.com/recipes/pancakes?page=3&size=4')).not.toBe(want);
  });

  it('refuses anything that is not a web link', () => {
    for (const bad of ['', 'hello', 'javascript:alert(1)', 'file:///etc/passwd']) expect(identifyLink(bad), bad).toBeNull();
  });

  it('never stores a login written into a link', () => {
    expect(cleanUrl('https://user:pass@example.com/a')).toBe('https://example.com/a');
  });

  it('identifies every link recorded or faked in piece 1', () => {
    const dirs = ['../fixtures/fake/share/', '../fixtures/fake/meta/', '../fixtures/dm-test/'];
    let checked = 0;
    for (const d of dirs) {
      const dir = new URL(d, import.meta.url).pathname;
      if (!existsSync(dir)) continue; // recordings aren't in the repository
      for (const f of readdirSync(dir).filter((x) => /^\d.*\.json$/.test(x))) {
        for (const url of readFileSync(dir + f, 'utf8').match(/https:\/\/(www\.instagram|[a-z]+\.tiktok)\.com[^"\s\\]+/g) ?? []) {
          expect(key(url), url).toMatch(/^(ig:code|tt:id|tt:short):/);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
  });
});

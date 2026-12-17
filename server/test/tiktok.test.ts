import { describe, expect, it } from 'vitest';
import { parseTikTokLink, videoIdFromUrl } from '../src/tiktok/links.ts';
import { readShare } from '../src/tiktok/shareEvent.ts';
import { captionFromResult, judgeCompleteness, matchExactPost, searchForPost } from '../src/tiktok/search.ts';
import { fakeSearch } from '../src/tiktok/providers.ts';

// All IDs and handles below are FAKE.
describe('parseTikTokLink', () => {
  it('reads handle and video ID from a full link', () => {
    const l = parseTikTokLink('https://www.tiktok.com/@fake.creator/video/7000000000000000001?is_from_webapp=1&sender_device=pc');
    expect(l).toMatchObject({ kind: 'video', handle: 'fake.creator', videoId: '7000000000000000001', shape: 'www.tiktok.com/@<handle>/video/<id>' });
    expect(l.queryKeys).toEqual(['is_from_webapp', 'sender_device']);
  });

  it('treats vm., vt. and /t/ links as short links with no video ID', () => {
    for (const u of ['https://vm.tiktok.com/ZFAKE123/', 'https://vt.tiktok.com/ZSFAKE/', 'https://www.tiktok.com/t/ZTFAKE456/']) {
      const l = parseTikTokLink(u);
      expect(l.kind).toBe('short');
      expect(l.videoId).toBeNull();
    }
  });

  it('reads photo posts and ID-only mobile links', () => {
    expect(parseTikTokLink('https://www.tiktok.com/@fake/photo/7000000000000000003')).toMatchObject({ kind: 'photo', videoId: '7000000000000000003' });
    expect(parseTikTokLink('https://m.tiktok.com/v/7000000000000000004.html')).toMatchObject({ kind: 'id_only', handle: null, videoId: '7000000000000000004' });
  });

  it('does not treat look-alike hosts as TikTok', () => {
    expect(parseTikTokLink('https://tiktok.com.evil.example/@a/video/7000000000000000001').kind).toBe('not_tiktok');
    expect(videoIdFromUrl('https://notiktok.com/@a/video/7000000000000000001')).toBeNull();
  });
});

describe('readShare', () => {
  it('separates the link from the words that came with it, ignoring our own metadata keys', () => {
    const body = { shared: 'FAKE Best bao in Soho #london https://www.tiktok.com/@fake.creator/video/7000000000000000001?_r=1', urls: ['https://www.tiktok.com/@fake.creator/video/7000000000000000001?_r=1'], sent_at: '2026-12-16T13:00:00Z' };
    const r = readShare(JSON.stringify(body), body);
    expect(r.handleAndId).toBe('yes');
    expect(r.extraText).toBe('FAKE Best bao in Soho #london');
    expect(r.urls).toHaveLength(1);
  });

  it('reports a short link honestly and does not resolve it', () => {
    const r = readShare('https://vm.tiktok.com/ZFAKE123/', null);
    expect(r.handleAndId).toBe('no: short link');
    expect(r.tiktok?.kind).toBe('short');
  });

  it('prefers a full link over a short one when both arrive', () => {
    const body = { a: 'https://vm.tiktok.com/ZFAKE/', b: 'https://www.tiktok.com/@x/video/7000000000000000009' };
    expect(readShare(JSON.stringify(body), body).tiktok?.videoId).toBe('7000000000000000009');
  });

  it('handles a share with no link', () => {
    expect(readShare('just words', null).handleAndId).toBe('no: no TikTok link');
  });
});

describe('matchExactPost', () => {
  const id = '7000000000000000001';
  it('counts a result only when its URL has the same video ID', () => {
    const m = matchExactPost(id, [
      { url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000999', title: 'similar', snippet: '' },
      { url: `https://www.tiktok.com/@fake.creator/video/${id}?lang=en`, title: 'exact', snippet: '' },
    ]);
    expect(m.hit).toBe(true);
    expect(m.match?.title).toBe('exact');
    expect(m.otherVideoIds).toEqual(['7000000000000000999']);
  });

  it('treats a similar video, a profile page or an ID only in the text as a miss', () => {
    const m = matchExactPost(id, [
      { url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000998', title: `mentions ${id}`, snippet: id },
      { url: 'https://www.tiktok.com/@fake.creator', title: 'profile', snippet: '' },
      { url: `https://example.com/blog/${id}`, title: 'blog', snippet: '' },
    ]);
    expect(m.hit).toBe(false);
  });

  it('does not match an ID that only shares a prefix', () => {
    expect(matchExactPost(id, [{ url: `https://www.tiktok.com/@a/video/${id}0`, title: '', snippet: '' }]).hit).toBe(false);
  });
});

describe('captions', () => {
  it('strips TikTok title wrapping', () => {
    expect(captionFromResult({ url: '', title: 'FAKE caption #bao | TikTok', snippet: '' })).toBe('FAKE caption #bao');
    expect(captionFromResult({ url: '', title: 'Fake Name (@fake.creator) on TikTok: FAKE caption here #x', snippet: '' })).toBe('FAKE caption here #x');
  });

  it('judges completeness from the ending', () => {
    expect(judgeCompleteness('FAKE 200g flour, 2 eggs and then...').verdict).toBe('cut');
    expect(judgeCompleteness('FAKE 200g flour, 2 eggs. #recipe #crepes').verdict).toBe('looks complete');
    expect(judgeCompleteness('FAKE Bao Example in Soho is the best.').verdict).toBe('looks complete');
    expect(judgeCompleteness('TikTok - Make Your Day').verdict).toBe('empty or generic');
    expect(judgeCompleteness('FAKE then add the flour and').verdict).toBe('unclear');
  });
});

describe('searchForPost', () => {
  it('stops at the first exact hit and records every query', async () => {
    const provider = fakeSearch({ 'tiktok.com/@fake.creator/video/7000000000000000001': [{ url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000001', title: 'FAKE', snippet: '' }] });
    const r = await searchForPost(provider, { handle: 'fake.creator', videoId: '7000000000000000001' });
    expect(r.attempts).toHaveLength(2);
    expect(r.attempts[0]!.outcome.hit).toBe(false);
    expect(r.hit?.outcome.hit).toBe(true);
  });
});

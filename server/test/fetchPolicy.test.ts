import { describe, expect, it } from 'vitest';
import { checkFetch, isBlockedHost, policyFetch } from '../src/lib/fetchPolicy.ts';

describe('fetch policy', () => {
  it('blocks Instagram, TikTok and Facebook domains and their short links', () => {
    for (const h of ['www.instagram.com', 'instagr.am', 'vm.tiktok.com', 'vt.tiktok.com', 'www.tiktok.com', 'fb.watch', 'lookaside.fbsbx.com', 'scontent-lhr8-1.cdninstagram.com']) {
      expect(isBlockedHost(h), h).toBe(true);
    }
    expect(isBlockedHost('api.search.brave.com')).toBe(false);
    expect(isBlockedHost('nottiktok.com')).toBe(false);
  });

  it('never allows a GET to a blocked domain, even on an allow list', () => {
    expect(checkFetch('https://www.tiktok.com/@a/video/1', 'GET', { kind: 'api', allowedHosts: ['www.tiktok.com'] }).allowed).toBe(false);
    expect(checkFetch('https://vm.tiktok.com/ZFAKE/', 'HEAD', { kind: 'api', allowedHosts: ['vm.tiktok.com'] }).allowed).toBe(false);
  });

  it('allows only a HEAD on a media URL from an official API payload, never on a page', () => {
    expect(checkFetch('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1', 'HEAD', { kind: 'official-api-media-head' }).allowed).toBe(true);
    expect(checkFetch('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1', 'GET', { kind: 'official-api-media-head' }).allowed).toBe(false);
    expect(checkFetch('https://www.instagram.com/reel/X/', 'HEAD', { kind: 'official-api-media-head' }).allowed).toBe(false);
    expect(checkFetch('https://vm.tiktok.com/ZFAKE/', 'HEAD', { kind: 'official-api-media-head' }).allowed).toBe(false);
  });

  it('allows an approved API host over https only', () => {
    expect(checkFetch('https://api.search.brave.com/res/v1/web/search', 'GET', { kind: 'api', allowedHosts: ['api.search.brave.com'] }).allowed).toBe(true);
    expect(checkFetch('http://api.search.brave.com/', 'GET', { kind: 'api', allowedHosts: ['api.search.brave.com'] }).allowed).toBe(false);
    expect(checkFetch('https://example.com/', 'GET', { kind: 'api', allowedHosts: ['api.search.brave.com'] }).allowed).toBe(false);
  });

  it("allows Meta's official Graph API hosts only when listed, and never Instagram pages", () => {
    expect(checkFetch('https://graph.instagram.com/v27.0/me', 'GET', { kind: 'api', allowedHosts: ['graph.instagram.com'] }).allowed).toBe(true);
    expect(checkFetch('https://graph.instagram.com/v27.0/me', 'GET', { kind: 'api', allowedHosts: [] }).allowed).toBe(false);
    expect(checkFetch('https://www.instagram.com/reel/X/', 'GET', { kind: 'api', allowedHosts: ['www.instagram.com'] }).allowed).toBe(false);
  });

  describe('the video behind a signed link from a webhook', () => {
    const link = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1&signature=FAKEsecret';
    const first = (url: string, method = 'GET') => checkFetch(url, method, { kind: 'webhook-video' }).allowed;
    const next = (url: string) => checkFetch(url, 'GET', { kind: 'webhook-video', redirectedFrom: link }).allowed;

    it('may be fetched with a GET', () => {
      expect(first(link)).toBe(true);
      expect(['HEAD', 'POST'].map((method) => first(link, method))).toEqual([false, false]);
    });
    it.each([
      'https://www.instagram.com/reel/X/', 'https://www.instagram.com/reel/X/?asset_id=1', 'https://www.facebook.com/watch/?v=1', 'https://vm.tiktok.com/ZFAKE/', 'https://www.tiktok.com/@a/video/1?asset_id=1',
      'https://lookaside.fbsbx.com/', 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=x', 'https://scontent.cdninstagram.com/v/FAKE.mp4', 'https://example.com/?asset_id=1',
      'http://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1', 'https://lookaside.fbsbx.com:8443/ig_messaging_cdn/?asset_id=1', 'https://a:b@lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1',
      'https://lookaside.fbsbx.com.example.com/ig_messaging_cdn/?asset_id=1', 'not a link',
    ])('never starts at %s', (url) => { expect(first(url)).toBe(false); });
    it('may be handed on between media servers, and nowhere else', () => {
      expect(['https://scontent.xx.fbcdn.net/v/FAKE.mp4', 'https://scontent-lhr8-1.cdninstagram.com/v/FAKE.mp4', 'https://video.xx.fbsbx.com/FAKE'].map(next)).toEqual([true, true, true]);
      for (const url of ['https://www.instagram.com/accounts/login/', 'https://m.facebook.com/', 'https://www.tiktok.com/', 'https://example.com/a.mp4', 'https://notfbcdn.net/a.mp4', 'https://fbcdn.net.example.com/a.mp4', 'https://127.0.0.1/', 'http://scontent.xx.fbcdn.net/a.mp4']) {
        expect(next(url), url).toBe(false);
      }
    });
    it('opens nothing for other kinds of request', () => {
      expect(checkFetch(link, 'GET', { kind: 'api', allowedHosts: ['lookaside.fbsbx.com'] }).allowed).toBe(false);
      expect(checkFetch(link, 'GET', { kind: 'official-api-media-head' }).allowed).toBe(false);
    });
  });

  it('a refusal names the host and never the link, which may be signed', async () => {
    const refused = await policyFetch('https://www.instagram.com/reel/X/?signature=FAKEsecret', { method: 'GET' }, { kind: 'webhook-video' }).catch((err: unknown) => err as Error);
    expect((refused as Error).message).toBe('not a signed media link from a webhook (www.instagram.com)');
    expect((refused as Error).stack).not.toContain('FAKEsecret');
  });
});

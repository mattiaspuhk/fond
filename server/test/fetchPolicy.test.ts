import { describe, expect, it } from 'vitest';
import { checkFetch, isBlockedHost } from '../src/lib/fetchPolicy.ts';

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
});

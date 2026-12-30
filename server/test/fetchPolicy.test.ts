import { describe, expect, it, vi } from 'vitest';
import { checkFetch, isBlockedHost, isPublicAddress, policyFetch, publicOnly, type FetchPurpose } from '../src/lib/fetchPolicy.ts';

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

  it.each([
    'https://169.254.169.254/latest/meta-data', 'https://postgres.railway.internal/', 'https://localhost/', 'https://example.com/a.mp4', 'https://l.instagram.com/?u=x',
    'https://www.instagram.com./reel/X/', 'https://m.facebook.com/', 'https://lookaside.fbsbx.com.example.com/', 'https://lookaside.fbsbx.com:8443/', 'https://a:b@lookaside.fbsbx.com/',
  ])("a HEAD never goes to %s, which isn't one of Meta's media servers", (url) => {
    expect(checkFetch(url, 'HEAD', { kind: 'official-api-media-head' }).allowed).toBe(false);
  });

  it('a dot at the end of a host changes nothing', () => {
    expect(checkFetch('https://www.instagram.com./', 'GET', { kind: 'api', allowedHosts: ['www.instagram.com', 'www.instagram.com.'] }).allowed).toBe(false);
    expect(checkFetch('https://api.search.brave.com./', 'GET', { kind: 'api', allowedHosts: ['api.search.brave.com'] }).allowed).toBe(true);
    expect(checkFetch('https://scontent.xx.fbcdn.net./a.mp4', 'HEAD', { kind: 'official-api-media-head' }).allowed).toBe(true);
  });

  it('never follows a redirect by itself, whatever the purpose', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 302, headers: { location: 'https://www.instagram.com/' } }));
    for (const [url, method, purpose] of [
      ['https://api.search.brave.com/', 'GET', { kind: 'api', allowedHosts: ['api.search.brave.com'] }],
      ['https://lookaside.fbsbx.com/?asset_id=1', 'HEAD', { kind: 'official-api-media-head' }],
      ['https://lookaside.fbsbx.com/?asset_id=1', 'GET', { kind: 'webhook-video' }],
    ] as const) expect((await policyFetch(url, { method }, purpose as FetchPurpose)).status).toBe(302);
    expect(fetch.mock.calls.map(([, init]) => init!.redirect)).toEqual(['manual', 'manual', 'manual']);
    vi.restoreAllMocks();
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

  describe.each(['web-page', 'client-metadata'] as const)('a public address, for a %s', (kind) => {
    const may = (url: string, method = 'GET') => checkFetch(url, method, { kind }).allowed;
    it('may be read with a GET', () => {
      expect([may('https://www.fakekitchen.com/orzo?x=1'), may('https://www.fakekitchen.com/', 'POST'), may('https://www.fakekitchen.com/', 'HEAD')]).toEqual([true, false, false]);
    });
    it.each([
      'http://www.fakekitchen.com/', 'https://www.instagram.com/p/X/', 'https://vm.tiktok.com/X', 'https://graph.facebook.com/me', 'https://threads.net/x', 'https://lookaside.fbsbx.com/?asset_id=1',
      'https://127.0.0.1/', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'https://169.254.169.254/latest/meta-data/', 'https://8.8.8.8/',
      'https://localhost/', 'https://localhost./', 'https://www.tiktok.com../', 'https://postgres.railway.internal/', 'https://printer.local/', 'https://router/', 'https://db.internal./', 'https://fakekitchen.com:8443/', 'https://a:b@fakekitchen.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'x',
    ])('never %s', (url) => expect(may(url)).toBe(false));

    it('knows which addresses are on the public internet', () => {
      for (const a of ['93.184.216.34', '1.1.1.1', '172.32.0.1', '2606:4700::1111']) expect([a, isPublicAddress(a)]).toEqual([a, true]);
      for (const a of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:1.1.1.1', 'fe80::1', 'fc00::1', 'fd12::1', '64:ff9b::a00:1', '2002:a00:1::', '2001:db8::1', 'ff02::1', 'x']) expect([a, isPublicAddress(a)]).toEqual([a, false]);
    });
    it('refuses a public name that leads into a network, also when only one of its addresses does', async () => {
      const connect = (...addresses: string[]) => new Promise((resolve) => publicOnly(async () => addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })))('sneaky.com', { all: true }, (err, found) => resolve(err ? err.message : found)));
      expect(await connect('93.184.216.34')).toEqual([{ address: '93.184.216.34', family: 4 }]);
      for (const inside of [['10.0.0.1'], ['93.184.216.34', '127.0.0.1'], ['::1'], []]) expect(await connect(...inside)).toBe('not a public address');
    });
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

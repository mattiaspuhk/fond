/**
 * Works out which post a link or ID points at, without requesting anything.
 *
 * A post is known by one or more keys. Two shares that have any key in common are the same post:
 *   ig:id:<media id>    from a DM share or a collection save
 *   ig:code:<shortcode> from an instagram.com link
 *   tt:id:<video id>    from a full TikTok link
 *   tt:short:<code>     from a TikTok short link, which hides the video ID
 *   url:<link>          anything else, with tracking removed
 */
import { createHash } from 'node:crypto';
import { shortcodeFrom } from '../instagram/dmReport.ts';
import { isTikTokHost, parseTikTokLink } from '../tiktok/links.ts';
import { parsedAddress } from './address.ts';

export type Platform = 'instagram' | 'tiktok' | 'web';

export interface PostLink {
  platform: Platform;
  key: string;
  url: string;
  platformPostId: string | null;
  shortcode: string | null;
  authorHandle: string | null;
  mediaKind: string | null;
}

export const instagramIdKey = (id: string): string => `ig:id:${id}`;
export const instagramCodeKey = (code: string): string => `ig:code:${code}`;

/** Query parameters that identify the sharer or the campaign, never the page. */
const TRACKING = new Set([
  'igsh', 'igshid', 'si', '_t', '_r', 'fbclid', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'yclid', 'twclid', 'ttclid', 'epik', 'srsltid',
  'mc_cid', 'mc_eid', '_hsenc', '_hsmi', '_ga', '_gl',
]);

/** The link without tracking parameters. Null if it isn't a web link, or is too long for one. */
export function cleanUrl(raw: string): string | null {
  const u = parsedAddress(raw);
  if (!u) return null;
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!/^#[/!]/.test(u.hash)) u.hash = ''; // some sites put the page itself after #/
  u.username = '';
  u.password = '';
  // All at once: deleting them one by one writes the whole address again each time.
  const all = [...u.searchParams];
  const kept = all.filter(([k]) => !TRACKING.has(k.toLowerCase()) && !k.toLowerCase().startsWith('utm_'));
  if (kept.length < all.length) u.search = new URLSearchParams(kept).toString();
  return u.toString();
}

/** Which post a shared link points at. Null if it isn't a web link. */
export function identifyLink(raw: string): PostLink | null {
  const link = readLink(raw);
  if (!link || link.key.length <= 500) return link;
  // Postgres can't index a very long key.
  return { ...link, key: `${link.key.split(':')[0]}:sha256:${createHash('sha256').update(link.key).digest('hex')}` };
}

function readLink(raw: string): PostLink | null {
  const cleaned = cleanUrl(raw);
  if (!cleaned) return null;
  const u = new URL(cleaned);
  const none = { platformPostId: null, shortcode: null, authorHandle: null, mediaKind: null };

  const code = shortcodeFrom(cleaned);
  if (code) {
    const isPost = /\/p\//.test(u.pathname);
    return {
      ...none, platform: 'instagram', key: instagramCodeKey(code), shortcode: code,
      url: `https://www.instagram.com/${isPost ? 'p' : 'reel'}/${code}/`,
      mediaKind: isPost ? null : 'reel', // /p/ links can be photos, carousels or reels
    };
  }

  if (isTikTokHost(u.hostname)) {
    const link = parseTikTokLink(cleaned);
    const base = { ...none, platform: 'tiktok' as const, url: cleaned, authorHandle: link.handle };
    if (link.videoId) {
      // Query values on a full TikTok link only describe the share.
      const url = link.handle ? `https://www.tiktok.com/@${encodeURIComponent(link.handle)}/${link.kind}/${link.videoId}` : cleaned;
      return { ...base, url, key: `tt:id:${link.videoId}`, platformPostId: link.videoId, mediaKind: link.kind === 'photo' ? 'photo' : 'video' };
    }
    if (link.shortCode) return { ...base, key: `tt:short:${link.shortCode}` };
    return { ...base, key: urlKey(cleaned) };
  }

  const host = u.hostname.toLowerCase();
  const isInstagram = host === 'instagram.com' || host.endsWith('.instagram.com') || host === 'instagr.am';
  return { ...none, platform: isInstagram ? 'instagram' : 'web', key: urlKey(cleaned), url: cleaned, mediaKind: isInstagram ? null : 'page' };
}

/** http and https, www, a trailing slash, and the order of parameters don't make a different page. */
function urlKey(cleaned: string): string {
  const u = new URL(cleaned);
  u.protocol = 'https:';
  u.hostname = u.hostname.replace(/^www\.(?=.+\.)/, '');
  u.searchParams.sort();
  return `url:${u.toString().replace(/\/(?=\?|$)/, '')}`;
}

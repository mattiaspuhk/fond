/**
 * Reads TikTok links without ever requesting them. Short links (vm./vt.tiktok.com,
 * tiktok.com/t/...) hide the video ID behind a redirect, and resolving that redirect
 * would mean requesting a TikTok page, which the fetch policy forbids.
 */
import { MAX_ADDRESS, parsedAddress } from '../lib/address.ts';

export type TikTokLinkKind =
  | 'video' // tiktok.com/@handle/video/<id>
  | 'photo' // tiktok.com/@handle/photo/<id> (photo carousel)
  | 'id_only' // m.tiktok.com/v/<id>.html and similar: ID but no handle
  | 'short' // vm.tiktok.com/<code>, vt.tiktok.com/<code>, tiktok.com/t/<code>
  | 'other_tiktok'
  | 'not_tiktok';

export interface TikTokLink {
  url: string;
  kind: TikTokLinkKind;
  host: string;
  handle: string | null;
  videoId: string | null;
  shortCode: string | null;
  /** Host and path with IDs replaced, e.g. "www.tiktok.com/@<handle>/video/<id>". */
  shape: string;
  /** Query parameter names (not values: some identify the sharer). */
  queryKeys: string[];
}

const URL_RE = /https?:\/\/[^\s"<>]+/gi;

export function findUrls(text: string): string[] {
  return (text.match(URL_RE) ?? []).filter((url) => url.length <= MAX_ADDRESS).map(trimEnd);
}

/** Drops punctuation that belongs to the sentence, and a closing bracket the link itself never opened. */
function trimEnd(url: string): string {
  for (;;) {
    let next = url.replace(/[.,!?:;'*…‘’“”。，！？、]+$/u, '');
    if (/[)\]}]$/.test(next)) {
      const close = next.at(-1)!;
      const open = { ')': '(', ']': '[', '}': '{' }[close]!;
      if (next.split(close).length > next.split(open).length) next = next.slice(0, -1);
    }
    if (next === url) return url;
    url = next;
  }
}

export function isTikTokHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'tiktok.com' || h.endsWith('.tiktok.com');
}

export function parseTikTokLink(raw: string): TikTokLink {
  const u = parsedAddress(raw);
  if (!u) {
    return { url: raw, kind: 'not_tiktok', host: '', handle: null, videoId: null, shortCode: null, shape: 'not a URL', queryKeys: [] };
  }
  const host = u.hostname.toLowerCase();
  const queryKeys = [...new Set([...u.searchParams.keys()])].sort();
  const base = { url: raw, host, queryKeys };
  if (!isTikTokHost(host)) {
    return { ...base, kind: 'not_tiktok', handle: null, videoId: null, shortCode: null, shape: `${host}${u.pathname}` };
  }
  const path = u.pathname.replace(/\/+$/, '');

  if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') {
    const code = path.split('/').filter(Boolean)[0] ?? null;
    return { ...base, kind: 'short', handle: null, videoId: null, shortCode: code, shape: `${host}/<code>` };
  }
  let m = /^\/t\/([A-Za-z0-9_-]+)$/.exec(path);
  if (m) return { ...base, kind: 'short', handle: null, videoId: null, shortCode: m[1]!, shape: `${host}/t/<code>` };

  m = /^\/@([^/]*)\/(video|photo)\/(\d{8,25})$/.exec(path);
  if (m) {
    const kind = m[2] === 'video' ? 'video' : 'photo';
    return { ...base, kind, handle: decoded(m[1]!) || null, videoId: m[3]!, shortCode: null, shape: `${host}/@<handle>/${m[2]}/<id>` };
  }
  m = /^\/(?:v|embed|embed\/v\d|player\/v\d|share\/video)\/(\d{8,25})(\.html)?$/.exec(path);
  if (m) return { ...base, kind: 'id_only', handle: null, videoId: m[1]!, shortCode: null, shape: `${host}${path.replace(m[1]!, '<id>')}` };

  return { ...base, kind: 'other_tiktok', handle: null, videoId: null, shortCode: null, shape: `${host}${path.replace(/\d{8,}/g, '<n>')}` };
}

/** A link cut off in the middle of a %-code can't be decoded. Keep it as it is. */
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The numeric video ID in a TikTok URL, or null. Used to decide whether a search result is the same post. */
export function videoIdFromUrl(raw: string): string | null {
  const link = parseTikTokLink(raw);
  return link.kind === 'video' || link.kind === 'photo' || link.kind === 'id_only' ? link.videoId : null;
}

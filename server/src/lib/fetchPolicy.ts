/**
 * The one place that decides which URLs the server may request (see specs/00-architecture.md).
 *
 * Instagram, TikTok, Facebook and Threads domains, and their short-link domains, are blocked.
 * There are two exceptions, both for a media URL that Meta's webhook handed us:
 *   - a HEAD request, to read its Content-Type
 *   - a GET of the video itself, only from src/video/download.ts, which also checks who saved the post
 */
import { assetIdFrom, isMediaHost } from './mediaLinks.ts';

const BLOCKED_SUFFIXES = [
  // Instagram / Meta
  'instagram.com', 'instagr.am', 'ig.me', 'cdninstagram.com',
  'facebook.com', 'fb.com', 'fb.me', 'fb.watch', 'fbcdn.net', 'fbsbx.com', 'messenger.com',
  'threads.net', 'threads.com',
  // TikTok, including short links (vm./vt.tiktok.com) and CDNs
  'tiktok.com', 'tiktokv.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'tiktokcdn-eu.com',
  'byteoversea.com', 'ibytedtos.com', 'muscdn.com', 'musical.ly',
];

/** Official API hosts on otherwise blocked domains. Only reachable when a caller lists them in allowedHosts. */
const OFFICIAL_API_HOSTS = new Set(['graph.instagram.com', 'graph.facebook.com']);

/** FondBot user agent with a contact URL. Set FONDBOT_CONTACT_URL once the server has a public address. */
export const userAgent = (): string =>
  `FondBot/0.1 (+${process.env.FONDBOT_CONTACT_URL || 'contact URL not set yet'})`;

export function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return BLOCKED_SUFFIXES.some((s) => h === s || h.endsWith('.' + s));
}

export type FetchPurpose =
  /** HEAD on a media URL taken from an official API payload. */
  | { kind: 'official-api-media-head' }
  /** GET of the video behind a signed link from a webhook. redirectedFrom is the URL that sent us on, if any. */
  | { kind: 'webhook-video'; redirectedFrom?: string }
  /** A call to an approved API host, such as a search API. */
  | { kind: 'api'; allowedHosts: string[] };

export type PolicyDecision = { allowed: true } | { allowed: false; reason: string };

export function checkFetch(rawUrl: string, method: string, purpose: FetchPurpose): PolicyDecision {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'not a valid URL' };
  }
  if (url.protocol !== 'https:') return { allowed: false, reason: 'only https is allowed' };
  const host = url.hostname.toLowerCase();

  if (purpose.kind === 'webhook-video') {
    if (method.toUpperCase() !== 'GET') return { allowed: false, reason: 'a webhook video may only be read with GET' };
    if (url.port || url.username || url.password) return { allowed: false, reason: 'a media link has no port or login' };
    // Hosts are listed, not blocked: anything we don't know, a page or a private address included, is refused.
    if (purpose.redirectedFrom === undefined) return assetIdFrom(rawUrl) ? { allowed: true } : { allowed: false, reason: 'not a signed media link from a webhook' };
    return isMediaHost(host) ? { allowed: true } : { allowed: false, reason: 'redirects away from the media servers' };
  }

  if (purpose.kind === 'official-api-media-head') {
    if (method.toUpperCase() !== 'HEAD') return { allowed: false, reason: 'official media URLs may only be HEAD-requested' };
    if (isPageUrl(url)) return { allowed: false, reason: 'never request an Instagram, TikTok or Facebook page' };
    return { allowed: true };
  }

  if (isBlockedHost(host) && !OFFICIAL_API_HOSTS.has(host)) return { allowed: false, reason: `blocked domain: ${host}` };
  if (!purpose.allowedHosts.includes(host)) return { allowed: false, reason: `host not on the allowed list: ${host}` };
  return { allowed: true };
}

/** Page hosts (as opposed to CDN file hosts) on the blocked platforms. */
function isPageUrl(url: URL): boolean {
  const h = url.hostname.toLowerCase();
  const pageHosts = ['instagram.com', 'www.instagram.com', 'instagr.am', 'facebook.com', 'www.facebook.com', 'm.facebook.com',
    'tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com', 'threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'];
  return pageHosts.includes(h);
}

export class FetchBlockedError extends Error {}

/** fetch() that enforces the policy and sends the FondBot user agent. */
export async function policyFetch(url: string, init: RequestInit & { method: string }, purpose: FetchPurpose): Promise<Response> {
  const decision = checkFetch(url, init.method, purpose);
  if (!decision.allowed) throw new FetchBlockedError(`${decision.reason} (${hostOf(url)})`); // never the whole link: it may be signed
  const headers = new Headers(init.headers);
  headers.set('user-agent', userAgent());
  return fetch(url, { ...init, headers, redirect: purpose.kind === 'api' ? 'follow' : 'manual' });
}

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).hostname : 'no host');

/**
 * The one place that decides which URLs the server may request (see specs/00-architecture.md).
 *
 * Instagram, TikTok, Facebook and Threads domains, and their short-link domains, are blocked.
 * The only exception is a media URL that an official API response (for example Meta's webhook)
 * handed us, and then only for a HEAD request to read its Content-Type. We never download it here.
 */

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

/** StashBot user agent with a contact URL. Set STASHBOT_CONTACT_URL once the server has a public address. */
export const userAgent = (): string =>
  `StashBot/0.1 (+${process.env.STASHBOT_CONTACT_URL || 'contact URL not set yet'})`;

export function isBlockedHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return BLOCKED_SUFFIXES.some((s) => h === s || h.endsWith('.' + s));
}

export type FetchPurpose =
  /** HEAD on a media URL taken from an official API payload. */
  | { kind: 'official-api-media-head' }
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

  if (purpose.kind === 'official-api-media-head') {
    if (method.toUpperCase() !== 'HEAD') return { allowed: false, reason: 'official media URLs may only be HEAD-requested in piece 1' };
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

/** fetch() that enforces the policy and sends the StashBot user agent. */
export async function policyFetch(url: string, init: RequestInit & { method: string }, purpose: FetchPurpose): Promise<Response> {
  const decision = checkFetch(url, init.method, purpose);
  if (!decision.allowed) throw new FetchBlockedError(`${decision.reason} (${url})`);
  const headers = new Headers(init.headers);
  headers.set('user-agent', userAgent());
  return fetch(url, { ...init, headers, redirect: purpose.kind === 'official-api-media-head' ? 'manual' : 'follow' });
}

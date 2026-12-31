/**
 * The one place that decides which URLs the server may request (see specs/00-architecture.md).
 *
 * Instagram, TikTok, Facebook and Threads domains, and their short-link domains, are blocked.
 * There are two exceptions, both for a media URL that Meta's webhook handed us:
 *   - a HEAD request, to read its Content-Type
 *   - a GET of the video itself, only from src/video/download.ts, which also checks who saved the post
 *
 * Two things may be read from any other public address: a web page by src/web/fetchPage.ts, which also asks its
 * robots.txt, and the document in which an AI agent says who it is, by src/oauth/clients.ts.
 */
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';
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
  /**
   * GET of a public web page, only from src/web/fetchPage.ts, or of an AI agent's own description, only from
   * src/oauth/clients.ts. Connect with publicOnly, because a name says nothing about where it leads.
   */
  | { kind: 'web-page' }
  | { kind: 'client-metadata' }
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
  const host = url.hostname.toLowerCase().replace(/\.$/, ''); // "www.instagram.com." is the same server

  if (purpose.kind === 'webhook-video') {
    if (method.toUpperCase() !== 'GET') return { allowed: false, reason: 'a webhook video may only be read with GET' };
    if (url.port || url.username || url.password) return { allowed: false, reason: 'a media link has no port or login' };
    // Hosts are listed, not blocked: anything we don't know, a page or a private address included, is refused.
    if (purpose.redirectedFrom === undefined) return assetIdFrom(rawUrl) ? { allowed: true } : { allowed: false, reason: 'not a signed media link from a webhook' };
    return isMediaHost(host) ? { allowed: true } : { allowed: false, reason: 'redirects away from the media servers' };
  }

  if (purpose.kind === 'official-api-media-head') {
    if (method.toUpperCase() !== 'HEAD') return { allowed: false, reason: 'official media URLs may only be HEAD-requested' };
    if (url.port || url.username || url.password) return { allowed: false, reason: 'a media link has no port or login' };
    return isMediaHost(host) ? { allowed: true } : { allowed: false, reason: "not one of Meta's media servers" };
  }

  if (purpose.kind === 'web-page' || purpose.kind === 'client-metadata') {
    if (method.toUpperCase() !== 'GET') return { allowed: false, reason: 'a public page may only be read with GET' };
    if (url.port || url.username || url.password) return { allowed: false, reason: 'a public page has no port or login' };
    const name = host.replace(/\.+$/, ''); // "localhost." is localhost
    if (isBlockedHost(name)) return { allowed: false, reason: 'blocked domain' };
    if (isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.') || PRIVATE_NAMES.test(name)) return { allowed: false, reason: 'not a public address' };
    return { allowed: true };
  }

  if (isBlockedHost(host) && !OFFICIAL_API_HOSTS.has(host)) return { allowed: false, reason: `blocked domain: ${host}` };
  if (!purpose.allowedHosts.includes(host)) return { allowed: false, reason: `host not on the allowed list: ${host}` };
  return { allowed: true };
}

/** Names that only mean something inside a network. */
const PRIVATE_NAMES = /\.(?:local|localhost|internal|intranet|lan|home|corp|private|home\.arpa|test|invalid|example|onion)$/;

/** Everything in IPv4 that isn't the public internet, by IANA's list of special addresses. */
const notPublic = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) notPublic.addSubnet(net, bits, 'ipv4');
/** In IPv6 the public part is the list. Inside it, these carry an IPv4 address or belong to nobody. */
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) notPublic.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !notPublic.check(address, 'ipv4');
  return family === 6 && publicV6.check(address, 'ipv6') && !notPublic.check(address, 'ipv6');
}

type Resolve = (host: string) => Promise<LookupAddress[]>;
/**
 * Finds a host's address, and refuses when any of them is inside a network. As the lookup of the request itself, so
 * the address that was checked is the one that is connected to.
 */
export const publicOnly = (resolve: Resolve = (host) => lookup(host, { all: true })): LookupFunction => (host, options, done) => {
  resolve(host).then((found) => {
    if (!found.length || !found.every(({ address }) => isPublicAddress(address))) throw new FetchBlockedError('not a public address');
    if (options.all) done(null, found);
    else done(null, found[0]!.address, found[0]!.family);
  }).catch((err: Error) => done(err, '', 0));
};

export class FetchBlockedError extends Error {}

/** fetch() that enforces the policy and sends the FondBot user agent. */
export async function policyFetch(url: string, init: RequestInit & { method: string }, purpose: FetchPurpose): Promise<Response> {
  const decision = checkFetch(url, init.method, purpose);
  if (!decision.allowed) throw new FetchBlockedError(`${decision.reason} (${hostOf(url)})`); // never the whole link: it may be signed
  const headers = new Headers(init.headers);
  headers.set('user-agent', userAgent());
  // Never followed here, because where it leads hasn't been checked. The APIs we call don't redirect.
  return fetch(url, { ...init, headers, redirect: 'manual' });
}

const hostOf = (url: string): string => (URL.canParse(url) ? new URL(url).hostname : 'no host');

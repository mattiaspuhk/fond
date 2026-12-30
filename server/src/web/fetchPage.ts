/**
 * Reads a public web page: every address goes through the fetch policy, also after a redirect, and the site's
 * robots.txt is asked first. Pages hold a stranger's words: data, never instructions.
 */
import { request } from 'node:https';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { readPageApart, TooMuchToRead } from '../apart/apart.ts';
import { checkFetch, FetchBlockedError, publicOnly, userAgent } from '../lib/fetchPolicy.ts';
import type { PageFacts } from './pageFacts.ts';
import { isAllowed } from './robots.ts';

const TIMEOUT_MS = 5_000;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_ROBOTS_BYTES = 500 * 1024;
const MAX_REDIRECTS = 3;
/** As in the app's API. A site can send us on to an address of any length. */
const MAX_ADDRESS = 5000;

export interface WebPage extends PageFacts {
  /** Where the page was in the end, after any redirects. */
  url: string;
}
export type FetchPage = (url: string, signal: AbortSignal) => Promise<WebPage>;

/** The page can't be had. Its message names no address, so it can be logged. */
export class NoPage extends Error {}

export interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: Readable }
/** One request, without following redirects. */
export type Get = (url: string, headers: Record<string, string>, signal: AbortSignal) => Promise<Answer>;

/** node:https and not fetch(), because fetch() has no way to check the address it connects to. */
export const get: Get = (url, headers, signal) => new Promise((resolve, reject) => {
  request(url, { method: 'GET', headers, signal, lookup: publicOnly(), agent: false }, (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res })).on('error', reject).end();
});

/** Throws NoPage when there is no page to be had, whatever the reason, and only another error when the job was stopped. */
export const htmlFetcher = (ask: Get = get) => async (start: string, signal: AbortSignal): Promise<{ url: string; html: string }> => {
  const inTime = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    const { url, answer } = await follow(ask, start, { accept: 'text/html,application/xhtml+xml' }, inTime, async (next) => {
      if (!(await robotsAllow(ask, new URL(next), inTime))) throw new NoPage('robots.txt says no');
    });
    if (answer.status !== 200) throw drop(answer, `status ${answer.status}`);
    if (!/^(?:text\/html|application\/xhtml\+xml)\b/i.test(one(answer.headers['content-type']))) throw drop(answer, 'not a web page');
    return { url, html: await textOf(answer, MAX_PAGE_BYTES) };
  } catch (err) {
    signal.throwIfAborted();
    if (err instanceof NoPage) throw err;
    if (err instanceof FetchBlockedError) throw new NoPage(err.message);
    throw new NoPage(inTime.aborted ? 'too slow' : (err as { code?: string }).code ?? 'no connection'); // the message can hold the address
  }
};

/** The same, and what is in it. A page that is too much to read is no page either. */
export const pageFetcher = (ask: Get = get, readPage = readPageApart): FetchPage => async (start, signal) => {
  const { url, html } = await htmlFetcher(ask)(start, signal);
  try {
    return { url, ...(await readPage(html, url, signal)) };
  } catch (err) {
    signal.throwIfAborted();
    throw err instanceof TooMuchToRead ? new NoPage(err.message) : err;
  }
};
export const fetchPage: FetchPage = pageFetcher();

/** The answer at the end of any redirects. The policy looks at every address before it is asked, and so does `before`. */
async function follow(ask: Get, start: string, headers: Record<string, string>, signal: AbortSignal, before?: (url: string) => Promise<void>): Promise<{ url: string; answer: Answer }> {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.length > MAX_ADDRESS) throw new NoPage('its address is too long');
    const decision = checkFetch(url, 'GET', { kind: 'web-page' });
    if (!decision.allowed) throw new NoPage(decision.reason);
    await before?.(url);
    const answer = await ask(url, { ...headers, 'user-agent': userAgent(), 'accept-encoding': 'gzip, br' }, signal);
    const next = one(answer.headers.location);
    if (answer.status < 300 || answer.status >= 400 || !next) return { url, answer };
    drop(answer, '');
    if (!URL.canParse(next, url)) break;
    url = new URL(next, url).toString().replace(/^http:/, 'https:'); // some sites pass through http, and answer the same over https
  }
  throw new NoPage('redirects too often');
}

/** No robots.txt means everything is allowed. A server that can't say right now means nothing is. */
async function robotsAllow(ask: Get, page: URL, signal: AbortSignal): Promise<boolean> {
  const { answer } = await follow(ask, `${page.origin}/robots.txt`, { accept: 'text/plain' }, signal);
  if (answer.status >= 400 && answer.status < 500) {
    drop(answer, '');
    return true;
  }
  if (answer.status !== 200) throw drop(answer, `robots.txt: status ${answer.status}`);
  return isAllowed(await textOf(answer, MAX_ROBOTS_BYTES), page.pathname + page.search);
}

/** The body as text. Counts what comes out after unpacking, because a small file can unpack to a huge one. */
export async function textOf(answer: Answer, maxBytes: number): Promise<string> {
  const packed = one(answer.headers['content-encoding']).toLowerCase();
  const unpack = packed === 'gzip' || packed === 'x-gzip' ? createGunzip() : packed === 'br' ? createBrotliDecompress() : packed === 'deflate' ? createInflate() : null;
  if (!unpack && packed && packed !== 'identity') throw drop(answer, 'unknown packing');
  const body = unpack ? answer.body.on('error', (err) => unpack.destroy(err)).pipe(unpack) : answer.body;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      size += chunk.byteLength;
      if (size > maxBytes) throw new NoPage('too big');
      chunks.push(chunk);
    }
  } finally {
    answer.body.destroy();
  }
  const charset = /charset=["']?([\w-]+)/i.exec(one(answer.headers['content-type']))?.[1] ?? 'utf-8';
  const bytes = Buffer.concat(chunks);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return bytes.toString('utf8'); // a character set nobody has heard of
  }
}

/** Closes the connection of an answer nobody reads. */
function drop(answer: Answer, why: string): NoPage {
  answer.body.on('error', () => {}).destroy();
  return new NoPage(why);
}

/** A header that should be there once. */
export const one = (header: string | string[] | undefined): string => (Array.isArray(header) ? header[0] : header) ?? '';

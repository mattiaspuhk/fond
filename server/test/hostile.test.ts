/** Files made by someone who wants Fond to stand still or fall over: each reader has to be done with each of them quickly, in little memory. */
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readExportApart, readPageApart, TooMuchToRead } from '../src/apart/apart.ts';
import { linkShape, shortcodeFrom } from '../src/instagram/dmReport.ts';
import { isTooDeep } from '../src/lib/json.ts';
import { assetIdFrom } from '../src/lib/mediaLinks.ts';
import { cleanUrl, identifyLink } from '../src/lib/postKeys.ts';
import { linksIn } from '../src/pipeline/recipePage.ts';
import { containsWords } from '../src/pipeline/evidence.ts';
import { findUrls, parseTikTokLink } from '../src/tiktok/links.ts';
import { runProgram } from '../src/video/program.ts';
import { NoPage, pageFetcher, textOf } from '../src/web/fetchPage.ts';
import { factsIn } from '../src/web/pageFacts.ts';
import { bomb, exported, pages, robots } from './hostile/files.ts';

const MEASURE = fileURLToPath(new URL('./hostile/measure.ts', import.meta.url));
const signal = new AbortController().signal;
afterEach(() => { vi.restoreAllMocks(); });
/** Megabytes of memory, seconds of work, and letters in what comes out: all of a page goes to Claude or into the database. */
const ROOM = { robots: { memory: 300, seconds: 2, letters: 10 }, pages: { memory: 300, seconds: 2, letters: 150_000 }, exported: { memory: 600, seconds: 5, letters: 1000 } };

/** GitHub's machines take about four times as long as a Mac for the same work, and a page really gets 15 seconds. */
const SLOWER = process.env.CI ? 2.5 : 1;

describe.concurrent.each([['robots', robots], ['pages', pages], ['exported', exported]] as const)('%s', (kind, files) => {
  it.each(Object.keys(files))('%s', { timeout: 60_000 }, async (name) => {
    const { memory, seconds, letters } = ROOM[kind];
    const args = [`--max-old-space-size=${memory}`, '--experimental-strip-types', '--no-warnings=ExperimentalWarning', MEASURE, kind, name];
    const took = String(await runProgram(process.execPath, args, { signal, timeoutMs: 30_000 })).trim().split('\n').map((line) => JSON.parse(line) as { reader: string; seconds: number; letters: number });
    expect(took.length).toBeGreaterThan(0);
    expect(took.filter((t) => t.seconds > seconds * SLOWER || t.letters > letters)).toEqual([]);
  });
});

describe('words made to be slow', () => {
  // The work of this process, and not the time on the clock: other tests run beside it.
  it.each<[string, () => unknown]>([
    ['a link full of brackets', () => findUrls(`https://example.com/${')'.repeat(5000)}`)], ['links in a caption', () => [linksIn('a.'.repeat(5000)), linksIn('https://'.repeat(1000)), linksIn(`https://a.co/${'.'.repeat(5000)}x`)]],
    ['a word inside one long word', () => containsWords('a'.repeat(20_000), 'a')],
  ])('%s', (_what, run) => {
    const before = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(before);
    expect((user + system) / 1e6).toBeLessThan(3);
  });
  it('an address that is too long is never taken apart, whoever it comes from', () => {
    const parts = vi.spyOn(URL.prototype, 'searchParams', 'get');
    const long = (site: string) => `https://${site}?${'utm_a&'.repeat(300_000)}`;
    for (const site of ['example.com/', 'www.instagram.com/p/FAKE/', 'www.tiktok.com/@fake/video/7000000000000000000', 'lookaside.fbsbx.com/ig_messaging_cdn/']) {
      const link = long(site);
      expect([cleanUrl(link), identifyLink(link), shortcodeFrom(link), assetIdFrom(link), linkShape(link), parseTikTokLink(link).kind]).toEqual([null, null, null, null, 'not a URL', 'not_tiktok']);
      for (const find of [findUrls, linksIn]) expect(find(`FAKE ${link} and https://example.com/a`)).toEqual(['https://example.com/a']);
    }
    expect(parts).not.toHaveBeenCalled();
    expect(cleanUrl(`https://example.com/?a=1&${'utm_a&'.repeat(800)}`)).toBe('https://example.com/?a=1');
  });
  it('a small file that unpacks to a huge one is dropped on the way', async () => {
    await expect(textOf({ status: 200, headers: { 'content-encoding': 'gzip' }, body: Readable.from([bomb()]) }, 2 * 1024 * 1024)).rejects.toThrow('too big');
  });
  it('lists in lists are counted, and brackets in a text are not', () => {
    expect(isTooDeep('['.repeat(201))).toBe(true);
    expect(isTooDeep(JSON.stringify([`${'['.repeat(500)}"\\${'{'.repeat(500)}`, ...Array.from({ length: 500 }, () => [{}])]))).toBe(false);
  });
});

describe('a process of its own', () => {
  const page = '<title>FAKE İstanbul</title><script type="application/ld+json">{"@type":"Recipe","name":"Orzo\u2028é","recipeIngredient":["1 egg"]}</script>';
  it('reads a page and an export as we would here', async () => {
    const facts = await readPageApart(page, 'https://example.com/a', signal);
    expect(facts).toEqual(factsIn(page, 'https://example.com/a'));
    expect(facts).toMatchObject({ head: { title: 'FAKE İstanbul' }, recipe: { name: 'Orzo é' } });
    expect(await readExportApart('{"saved_saved_collections":[]}')).toBe('collections_file');
  });
  it.each([['time', { timeoutMs: 20, memoryMb: 256 }], ['memory', { timeoutMs: 20_000, memoryMb: 16 }]])('that runs out of %s is only a page that cannot be read', async (_what, room) => {
    const big = pages['as many objects as fit']!();
    await expect(readPageApart(big, 'https://example.com/', signal, room)).rejects.toThrow(TooMuchToRead);
    const fetchPage = pageFetcher(async (url) => ({ status: url.endsWith('robots.txt') ? 404 : 200, headers: { 'content-type': 'text/html' }, body: Readable.from([Buffer.from(big)]) }), (html, url, s) => readPageApart(html, url, s, room));
    await expect(fetchPage('https://example.com/', signal)).rejects.toThrow(NoPage);
  });
  it('that cannot start says nothing about the file, so it is read later', async () => {
    const node = process.execPath;
    process.execPath = MEASURE; // a file that is no program
    try {
      const fetchPage = pageFetcher(async (url) => ({ status: url.endsWith('robots.txt') ? 404 : 200, headers: { 'content-type': 'text/html' }, body: Readable.from([Buffer.from(page)]) }));
      for (const reading of [() => fetchPage('https://example.com/', signal), () => readExportApart('{}')]) {
        const error = await reading().catch((err: unknown) => err);
        expect(error).not.toBeInstanceOf(NoPage);
        expect(error).not.toBeInstanceOf(TooMuchToRead);
        expect((error as Error).message).toContain('could not start: EACCES');
      }
    } finally {
      process.execPath = node;
    }
    expect(await readExportApart('{"saved_saved_collections":[]}')).toBe('collections_file');
  });
  it('stops with its job', async () => {
    const stopped = new AbortController();
    const reading = readPageApart(pages['as many objects as fit']!(), 'https://example.com/', stopped.signal);
    stopped.abort();
    await expect(reading).rejects.toThrow('cancelled');
  });
});

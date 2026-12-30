/** Reading a public web page. No network: every site here is made up. */
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { htmlFetcher, NoPage, type Get } from '../src/web/fetchPage.ts';
import { asText } from '../src/pipeline/recipePage.ts';
import { recipeIn } from '../src/web/recipeData.ts';
import { isAllowed } from '../src/web/robots.ts';

type Reply = { status?: number; headers?: Record<string, string>; body?: string | Buffer | Readable };
/** A made-up internet. Anything not in it answers 404. */
function site(pages: Record<string, Reply>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const get: Get = async (url, headers) => {
    asked.push({ url, headers });
    const { status = 200, headers: more = {}, body = '' } = pages[url] ?? { status: 404 };
    return { status, headers: { 'content-type': 'text/html; charset=utf-8', ...more }, body: body instanceof Readable ? body : Readable.from([Buffer.from(body)]) };
  };
  return { asked, read: (url: string, signal = new AbortController().signal) => htmlFetcher(get)(url, signal) };
}
const PAGE = 'https://fakekitchen.com/orzo';
const ROBOTS = 'https://fakekitchen.com/robots.txt';
const why = (reading: Promise<unknown>) => reading.then(() => 'read', (err: unknown) => (err instanceof NoPage ? err.message : `not a NoPage: ${String(err)}`));

describe('reading a page', () => {
  it('asks robots.txt first and says who we are', async () => {
    const { asked, read } = site({ [PAGE]: { body: '<h1>Orzo</h1>' } });
    expect(await read(PAGE)).toEqual({ url: PAGE, html: '<h1>Orzo</h1>' });
    expect(asked.map((a) => a.url)).toEqual([ROBOTS, PAGE]);
    expect(asked[1]!.headers['user-agent']).toMatch(/^FondBot\//);
  });

  it('stays away when robots.txt says so, or cannot be asked', async () => {
    const no = site({ [ROBOTS]: { body: 'User-agent: *\nDisallow: /orzo' }, [PAGE]: {} });
    expect(await why(no.read(PAGE))).toBe('robots.txt says no');
    const broken = site({ [ROBOTS]: { status: 503 }, [PAGE]: {} });
    expect(await why(broken.read(PAGE))).toBe('robots.txt: status 503');
    expect([...no.asked, ...broken.asked].map((a) => a.url)).toEqual([ROBOTS, ROBOTS]);
  });

  it('follows a redirect only to somewhere that is allowed too', async () => {
    const to = (location: string) => site({ [PAGE]: { status: 301, headers: { location } }, 'https://new.com/orzo': { body: 'moved' }, 'https://strict.com/robots.txt': { body: 'User-agent: *\nDisallow: /' } });
    expect(await to('https://new.com/orzo').read(PAGE)).toEqual({ url: 'https://new.com/orzo', html: 'moved' });
    expect((await to('http://new.com/orzo').read(PAGE)).url).toBe('https://new.com/orzo'); // never without https
    for (const [where, reason] of [['https://127.0.0.1/', 'not a public address'], ['https://www.instagram.com/x', 'blocked domain'], ['https://strict.com/', 'robots.txt says no'], [PAGE, 'redirects too often'], [`https://new.com/${'x'.repeat(5000)}`, 'its address is too long']] as const) {
      const { asked, read } = to(where);
      expect(await why(read(PAGE))).toBe(reason);
      if (where !== PAGE) expect(asked.map((a) => a.url)).not.toContain(where);
    }
    const robots = site({ [ROBOTS]: { status: 302, headers: { location: 'https://10.0.0.1/' } }, [PAGE]: {} });
    expect(await why(robots.read(PAGE))).toBe('not a public address');
  });

  it('takes no more than 2 MB, also when it comes packed, and only web pages', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024 + 1);
    expect(await why(site({ [PAGE]: { body: big } }).read(PAGE))).toBe('too big');
    expect(await why(site({ [PAGE]: { body: gzipSync(big), headers: { 'content-encoding': 'gzip' } } }).read(PAGE))).toBe('too big');
    expect((await site({ [PAGE]: { body: gzipSync('small'), headers: { 'content-encoding': 'gzip' } } }).read(PAGE)).html).toBe('small');
    expect(await why(site({ [PAGE]: { headers: { 'content-type': 'application/pdf' } } }).read(PAGE))).toBe('not a web page');
    expect(await why(site({ [PAGE]: { status: 403 } }).read(PAGE))).toBe('status 403');
  });

  it('a broken answer is no page, and a stopped job stops', async () => {
    const broken = new Readable({ read() { this.destroy(Object.assign(new Error('reset by fakekitchen.com'), { code: 'ECONNRESET' })); } });
    expect(await why(site({ [PAGE]: { body: broken } }).read(PAGE))).toBe('ECONNRESET');
    expect(await why(site({ [PAGE]: { body: 'not gzip', headers: { 'content-encoding': 'gzip' } } }).read(PAGE))).toBe('Z_DATA_ERROR');
    const stopped = new AbortController();
    const get: Get = async () => { stopped.abort(new Error('stopped')); throw new Error('aborted'); };
    await expect(htmlFetcher(get)(PAGE, stopped.signal)).rejects.toThrow('stopped');
  });

  it('reads other character sets', async () => {
    expect((await site({ [PAGE]: { body: Buffer.from([0x70, 0xe2, 0x74, 0xe9]), headers: { 'content-type': 'text/html; charset=iso-8859-1' } } }).read(PAGE)).html).toBe('pâté');
  });
});

describe('robots.txt', () => {
  it.each([
    ['nothing in it', '', '/a', true], ['everything off', 'User-agent: *\nDisallow: /', '/a', false], ['an empty rule', 'User-agent: *\nDisallow:', '/a', true],
    ['our own group instead of the one for all', 'User-agent: *\nDisallow: /\n\nUser-agent: FondBot\nDisallow: /private', '/a', true],
    ['a group for several', 'User-agent: other\nUser-agent: fondbot\nDisallow: /a', '/a', false], ["someone else's group", 'User-agent: other\nDisallow: /', '/a', true],
    ['the longest rule', 'User-agent: *\nDisallow: /recipes\nAllow: /recipes/orzo', '/recipes/orzo', true], ['a tie', 'User-agent: *\nDisallow: /a\nAllow: /a', '/a', true],
    ['a star', 'User-agent: *\nDisallow: /*/print', '/orzo/print', false], ['an end', 'User-agent: *\nDisallow: /*.pdf$', '/a.pdf?x', true], ['an end that fits', 'User-agent: *\nDisallow: /*.pdf$', '/a.pdf', false],
    ['comments and odd line ends', 'User-agent: * # all\r\nDisallow: /a # no\r\n', '/a', false],
  ])('%s', (_what, robots, path, is) => expect(isAllowed(robots, path)).toBe(is));
  it('a site with more rules than anyone needs is left alone', () => expect(isAllowed(`User-agent: *\n${'Disallow: /b\n'.repeat(5001)}`, '/a')).toBe(false));
  it('the same name twice changes nothing', () => expect(isAllowed('User-agent: *\nUser-agent: *\nDisallow: /a\nAllow: /a/b', '/a/b')).toBe(true));
  it('a nasty pattern takes no time', () => expect(isAllowed(`User-agent: *\nDisallow: /${'*a'.repeat(5000)}b`, `/${'a'.repeat(9000)}`)).toBe(true));
});

describe('the recipe data in a page', () => {
  const page = (data: unknown, attributes = 'type="application/ld+json"') => `<html><script>var x</script><script ${attributes}>${typeof data === 'string' ? data : JSON.stringify(data)}</script></html>`;
  const recipe = { '@type': 'Recipe', name: 'Orzo', recipeIngredient: ['200g orzo'] };

  it('reads it wherever the site puts it, with its author', () => {
    const graph = { '@graph': [{ '@type': 'WebPage' }, { '@type': 'Person', '@id': '#me', name: 'Fake Kitchen', sameAs: ['https://www.instagram.com/fakekitchen/'] }, {
      ...recipe, '@type': ['Recipe', 'NewsArticle'], author: { '@id': '#me' }, recipeYield: ['4', '4 servings'], totalTime: 'PT1H15M',
      recipeInstructions: [{ '@type': 'HowToSection', itemListElement: [{ '@type': 'HowToStep', text: 'Boil.' }] }, { '@type': 'HowToStep', text: 'Eat.' }],
    }] };
    expect(recipeIn(page(graph))).toEqual({ name: 'Orzo', by: ['Fake Kitchen'], links: ['https://www.instagram.com/fakekitchen/'], servings: ['4', '4 servings'], totalMinutes: 75, ingredients: ['200g orzo'], steps: ['Boil.', 'Eat.'], image: null });
  });
  it('makes plain text of it', () => {
    const found = recipeIn(page({ ...recipe, recipeIngredient: ['&frac12; cup&nbsp;milk', '1&amp;frac14; <b>cups</b> flour', 'cr&#232;me &#x1F35C;'], recipeInstructions: '<p>Boil.</p><p>Eat &amp; enjoy.</p>' }, "type='application/ld+json' class=x"));
    expect(found).toMatchObject({ ingredients: ['½ cup milk', '1¼ cups flour', 'crème 🍜'], steps: ['Boil.', 'Eat & enjoy.'] });
  });
  it.each([['no data', '<p>200g orzo</p>'], ['another kind', page({ '@type': 'Article', name: 'Orzo' })], ['broken data', page('{"@type":"Recipe",')], ['no ingredients', page({ '@type': 'Recipe', name: 'Orzo' })], ['an unclosed script', '<script type="application/ld+json">{}']])('%s is no recipe', (_what, html) => expect(recipeIn(html)).toBeNull());
  it('a line break inside a string is fine', () => expect(recipeIn(page('{"@type":"Recipe","name":"Or\nzo","recipeIngredient":["1 egg"]}'))!.name).toBe('Or zo'));
  it('five of its authors are enough, wherever they are told, and a recipe as long as a book is cut', () => {
    const graph = (n: number, line = 'x') => page({ '@graph': [{ '@id': '#a', name: Array(500).fill(line) }, { ...recipe, name: 'Orzo', author: Array(n).fill({ '@id': '#a' }), recipeIngredient: Array(100).fill('y'.repeat(500)) }] });
    expect(recipeIn(graph(1000))!.by).toHaveLength(5);
    expect(asText(recipeIn(graph(20, 'z'.repeat(500)))!).length).toBeLessThanOrEqual(20_000);
  });
  it('a publisher counts as well, and an author told in two parts is one', () => {
    const graph = { '@graph': [{ '@id': '#a', url: 'https://a.example/' }, { ...recipe, author: { '@id': '#a', name: 'Ann' }, publisher: [{ name: 'FAKE site' }, 'Bob'] }] };
    expect(recipeIn(page(graph))).toMatchObject({ by: ['Ann', 'FAKE site', 'Bob'], links: ['https://a.example/'] });
  });
  it('letters that get longer in lower case move nothing', () => expect(recipeIn(`<p>${'İ'.repeat(40)}</p>${page(recipe)}`)!.name).toBe('Orzo'));
  it('a kind that is no text is no recipe', () => expect(recipeIn(page('{"@type":{"toString":1}}'))).toBeNull());
  it('a page made to be slow is not', () => expect(recipeIn('<script'.repeat(280_000))).toBeNull());
});

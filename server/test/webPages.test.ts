/** Saving a web page: what is read from it, which addresses are the same page, and the app's way to add one. Claude and the web are stand-ins. */
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveLink } from '../src/accounts/addSaves.ts';
import { readPageApart } from '../src/apart/apart.ts';
import { changeSave, deleteSave } from '../src/accounts/changeSave.ts';
import { listSaves } from '../src/accounts/savesList.ts';
import { overview, searchSaves } from '../src/accounts/searchSaves.ts';
import { extractions, posts, saves, users } from '../src/db/schema.ts';
import { newId } from '../src/lib/ids.ts';
import { askClaude } from '../src/pipeline/claude.ts';
import { postExtractor } from '../src/pipeline/postExtractor.ts';
import { NoPage, pageFetcher, type FetchPage } from '../src/web/fetchPage.ts';
import { factsIn } from '../src/web/pageFacts.ts';
import { headOf, pictureAt, placesIn } from '../src/web/pageData.ts';
import { claimedAmount, claimedIngredient, claimedRecipe, fakeClaude, foodPlace, placeClaim, testServer, textOf } from './helpers.ts';

const data = (...nodes: object[]) => nodes.map((n) => `<script type="application/ld+json">${JSON.stringify(n)}</script>`).join('');
const html = ({ title = 'FAKE page', description = '', image = '', canonical = '', body = '' }) => `<html><head><title>${title} | FAKE site</title>
  <meta property="og:title" content="${title}">${description && `<meta name="description" content="${description}">`}${image && `<meta property="og:image" content="${image}">`}${canonical && `<link rel="canonical" href="${canonical}">`}</head><body>${body}</body></html>`;
const bao = { '@type': 'Restaurant', name: 'Bao Example', address: { '@type': 'PostalAddress', streetAddress: '1 Fake Street', addressLocality: 'London', addressCountry: 'GB' } };
const orzo = { '@type': 'Recipe', name: 'Lemon orzo', image: ['https://fakekitchen.com/data.jpg'], author: { name: 'Fake Kitchen' }, recipeYield: '2', recipeIngredient: ['200g orzo', '150g feta'], recipeInstructions: 'Boil.' };

describe('what a page says about itself', () => {
  const at = 'https://example.com/a/page';
  it('is read from its head, in plain text', () => {
    expect(headOf(`<head><title>Old</title><meta content='Caf&eacute; "Bao" &gt; all' property="og:title"/><META NAME=description CONTENT="Buns &amp; tea"><meta property=og:image content=/bao.jpg><link href="../b" rel="alternate canonical"></head><body><meta property="og:title" content="no"></body>`, at))
      .toEqual({ title: 'Café "Bao" > all', description: 'Buns & tea', image: 'https://example.com/bao.jpg', canonical: 'https://example.com/b' });
    expect(headOf('<title>Only this</title>', at)).toEqual({ title: 'Only this', description: null, image: null, canonical: null });
    expect(headOf('<title>İİİİ</title><meta name="description" content="İstanbul">', at)).toMatchObject({ title: 'İİİİ', description: 'İstanbul' });
    expect(headOf('<!-- <title>no</title> --><script>"<title>no</title>"</script>', at).title).toBeNull();
  });
  it('is cut when it is long, and a page made to be slow is not', () => {
    expect(headOf(`<title>${'x'.repeat(4000)}</title>`, at).title).toHaveLength(300);
    const before = process.cpuUsage();
    for (const nasty of ['<meta ', '<title>', '<!--', '<meta a="', '<script']) headOf(nasty.repeat(300_000), at);
    expect(process.cpuUsage(before).user / 1e6).toBeLessThan(10);
  });
  it.each([
    ['https://example.com/x.jpg', 'https://example.com/x.jpg'], ['http://cdn.example.com/x.jpg', 'https://cdn.example.com/x.jpg'], ['//cdn.example.com/x.jpg', 'https://cdn.example.com/x.jpg'],
    ['https://192.168.1.1/x.jpg', null], ['https://router.local/x.jpg', null], ['data:image/png;base64,AAAA', null], ['javascript:alert(1)', null], ['https://scontent.cdninstagram.com/x.jpg', null], ['https://p16.tiktokcdn.com/x.jpg', null],
  ])('the picture %s', (address, want) => expect(pictureAt(address, at)).toBe(want));
});

describe('the places in a page', () => {
  it('need a name and an address, and come once each', () => {
    expect(placesIn(data({ '@graph': [bao, { ...bao, '@type': ['LocalBusiness', 'https://schema.org/Restaurant'] }] }, { '@type': 'Museum', name: 'FAKE museum', address: '2 Fake Street, Leeds' }, { ...bao, '@type': 'LocalBusiness', name: 'FAKE shop' }))).toEqual([
      { name: 'Bao Example', kind: 'food_place', street: '1 Fake Street', city: 'London', country: 'United Kingdom', image: null },
      { name: 'FAKE museum', kind: 'travel_spot', street: '2 Fake Street, Leeds', city: null, country: null, image: null },
      { name: 'FAKE shop', kind: null, street: '1 Fake Street', city: 'London', country: 'United Kingdom', image: null },
    ]);
  });
  it('are apart when only the address differs, and one when it is told twice', () => {
    const at = (streetAddress?: string, addressLocality = 'London') => ({ ...bao, address: { streetAddress, addressLocality } });
    const streets = (...nodes: object[]) => placesIn(data(...nodes)).map((p) => p.street);
    expect(streets(at('1 Fake Street'), at('2 Fake Street'), at('1 Fake Street', 'Leeds'))).toEqual(['1 Fake Street', '2 Fake Street', '1 Fake Street']);
    expect(streets(at('1 Fake Street, 78701'), at('2 Fake Street, 78701'), at('Fake Station'))).toHaveLength(3);
    expect(streets(at('12 Fake Street'), at('12 Fake St'), at())).toEqual(['12 Fake Street']);
  });
  it.each([['no address', { ...bao, address: undefined }], ['no name', { ...bao, name: ' ' }], ['only a country', { ...bao, address: { addressCountry: 'GB' } }], ['another type', { ...bao, '@type': 'Organization' }]])('%s is no place', (_what, node) => expect(placesIn(data(node))).toEqual([]));
});

const URL_ = 'https://fakekitchen.com/orzo';
let t: Awaited<ReturnType<typeof testServer>>;
let me: string;
let web: Record<string, string>;
let asked: string[];
beforeEach(async () => {
  t = await testServer();
  me = await person('FAKE_ANN');
  [web, asked] = [{}, []];
});
afterEach(async () => { vi.restoreAllMocks(); await t.close(); });

const person = async (appleSub: string) => (await t.db.insert(users).values({ id: newId(), appleSub }).returning())[0]!.id;
const fromWeb: FetchPage = async (url) => {
  asked.push(url);
  const page = web[url];
  if (page === undefined) throw new NoPage('status 404');
  return page.startsWith('-> ') ? fromWeb(page.slice(3), new AbortController().signal) : { url, ...factsIn(page, url) };
};
/** Saves it, lets the worker read it with these answers from Claude, and gives the save as the app gets it. */
async function save(link: string, claude = fakeClaude(), { user = me, fetchPage = fromWeb } = {}) {
  const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
  const { version, run } = postExtractor({ ask, askAboutVideo: ask, pages: { fetchPage } });
  t.setExtractor(run, version);
  const saved = await saveLink(t.asDb, t.queue, user, link);
  if (typeof saved === 'string') throw new Error(saved);
  await t.drain();
  const [first] = (await listSaves(t.asDb, user)).saves;
  return { ...saved, first: first!, kept: async () => (await t.db.select().from(extractions).where(eq(extractions.isCurrent, true)))[0]! };
}
const other = { category: 'other', title: null, summary: 'FAKE summary', tags: ['fake'], confidence: 'high' };

describe('a page somebody saved', () => {
  it('with a recipe: the recipe is the website\'s, and nothing of the page but that is kept', async () => {
    web[URL_] = html({ title: 'The best lemon orzo ever', image: 'https://cdn.fakekitchen.com/orzo.jpg', body: `${data(orzo)}<p>My quokka stories</p>` });
    const claim = claimedRecipe({ servings: { value: 2, value_max: null, makes: null, source: 'creator', evidence: '2' } as never, ingredients: [claimedIngredient('orzo', claimedAmount('200 g', 200, 'g', '200g orzo')), claimedIngredient('feta', { ...claimedAmount('100 g', 100, 'g', null), source: 'estimated' })] });
    const claude = fakeClaude({ ...foodPlace, category: 'recipe' }, claim);
    const { first, kept } = await save(`Look at this! ${URL_}?utm_source=fake`, claude);
    expect(first).toMatchObject({ category: 'recipe', state: 'read', title: { value: 'Lemon orzo', source: 'website' }, url: URL_, website: { site: 'fakekitchen.com', image: 'https://cdn.fakekitchen.com/orzo.jpg' } });
    expect(first.recipe!.ingredients).toMatchObject([{ name: 'orzo', source: 'website', amount: { value: '200 g', source: 'website' } }, { name: 'feta', source: 'website', amount: { source: 'estimated' } }]);
    expect(JSON.stringify(await kept())).not.toContain('quokka');
    expect(textOf(claude.requests[1]!)).toContain('150g feta');
    expect(claude.requests[1]!.system).toContain('written by a stranger');
  });

  it('with a recipe: a guess for one amount takes nothing from the rest, and no amount is given to another ingredient', async () => {
    web[URL_] = html({ title: 'FAKE satay', body: data({ '@type': 'Recipe', name: 'FAKE satay', recipeIngredient: ['For the sauce', '2 tbsp peanut butter, warmed', 'coconut milk, shaken', '1 tbsp butter, melted'], recipeInstructions: 'Stir.' }) });
    const sauce = (name: string, preparation: string, amount: Parameters<typeof claimedIngredient>[1]) => ({ ...claimedIngredient(name, amount), part: 'sauce', preparation });
    const claim = claimedRecipe({ ingredients: [
      sauce('peanut butter', 'warmed', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp peanut butter')),
      sauce('coconut milk', 'shaken', { ...claimedAmount('200 ml', 200, 'ml', null), source: 'estimated' }),
      sauce('butter', 'melted', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp peanut butter')),
    ] });
    const { first } = await save(URL_, fakeClaude({ ...foodPlace, category: 'recipe' }, claim));
    const from = (source: string) => ({ source: 'website', part: 'sauce', amount: { source } });
    expect(first.recipe!.ingredients).toMatchObject([{ ...from('website'), preparation: 'warmed' }, { ...from('estimated'), preparation: 'shaken' }, { ...from('estimated'), preparation: 'melted' }]);
  });

  it('about a restaurant: the place is the website\'s, without asking Claude for it', async () => {
    web[URL_] = html({ title: 'Bao Example, Soho', body: data(bao) });
    const claude = fakeClaude({ ...foodPlace, title: 'Bao Example' });
    const { first } = await save(URL_, claude);
    const by = (value: string) => ({ value, source: 'website' });
    expect(first).toMatchObject({ category: 'food_place', title: by('Bao Example'), places: [{ name: 'Bao Example', source: 'website', address: by('1 Fake Street'), city: by('London'), country: by('United Kingdom') }] });
    expect(first.places[0]!.area).toBeUndefined(); // a street isn't a neighbourhood
    expect((await searchSaves(t.asDb, me, { words: 'fake street' })).saves).toHaveLength(1);
    expect(claude.requests).toHaveLength(1);
    expect((await searchSaves(t.asDb, me, { city: 'london' })).saves).toHaveLength(1);
    expect((await searchSaves(t.asDb, me, { words: 'fakekitchen.com' })).saves).toHaveLength(1);
    expect(await overview(t.asDb, me)).toMatchObject({ cities: [{ count: 1 }] });
  });

  it('about a restaurant in the City of London is found in London, and still says the City', async () => {
    web[URL_] = html({ title: 'Bao Example', body: data({ ...bao, address: { ...bao.address, addressLocality: 'City of London' } }) });
    await save(URL_, fakeClaude({ ...foodPlace, title: 'Bao Example' }));
    for (const search of [{ city: 'London' }, { city: 'City of London' }, { words: 'bao greater london' }]) {
      expect((await searchSaves(t.asDb, me, search)).saves.map((s) => s.places[0]!.city), JSON.stringify(search)).toEqual([{ value: 'City of London', source: 'website' }]);
    }
    expect((await searchSaves(t.asDb, me, { city: 'Leeds' })).saves).toEqual([]);
  });

  it('about a restaurant: its address stays while they put the city right, and goes when it is another place', async () => {
    web[URL_] = html({ title: 'Bao Example, Soho', body: data(bao) });
    const { first: { id } } = await save(URL_, fakeClaude({ ...foodPlace, title: 'Bao Example' }));
    const after = async (place: object) => { await changeSave(t.asDb, me, id, { place: { found_name: 'Bao Example', ...place } }); return (await listSaves(t.asDb, me)).saves[0]!.places[0]!; };
    expect(await after({ city: 'Leeds' })).toMatchObject({ address: { value: '1 Fake Street' }, city: { value: 'Leeds', source: 'user' } });
    expect(await after({ name: 'bao example', city: 'London', apple_place_id: 'FAKE' })).toMatchObject({ address: { value: '1 Fake Street' } });
    expect((await after({ name: 'Another Bao', city: 'London', apple_place_id: 'FAKE' })).address).toBeUndefined();
  });

  it.each([
    ['a branch gets the name of the site in front', 'Soho', 'Fake Kitchen Soho', 'Fake Kitchen Soho'], ['anything else in front of it does not count', 'Soho', 'Dinner in Soho', 'Soho'],
    ['a whole title is cut', 'Bao Example | Restaurants in Soho', 'Bao Example', 'Bao Example'],
  ])('about a restaurant: %s', async (_what, name, title, want) => {
    web[URL_] = html({ title, body: data({ ...bao, name }) });
    expect((await save(URL_, fakeClaude({ ...foodPlace, title }))).first.places).toMatchObject([{ name: want }]);
  });

  it('with the site\'s own shop in its data stays what it is', async () => {
    web[URL_] = html({ title: 'How to mend a chair', body: data({ ...bao, '@type': 'LocalBusiness', name: 'FAKE Tools Ltd' }) });
    expect((await save(URL_, fakeClaude({ ...other, category: 'home_tech' }))).first).toMatchObject({ category: 'home_tech', places: [] });
  });

  it('of any other kind goes by its title and description, as a caption does', async () => {
    web[URL_] = html({ title: 'Three days in Lisbon', description: 'Time Out Market and more' });
    const claude = fakeClaude({ ...foodPlace, category: 'travel_spot', title: 'Three days in Lisbon' }, { places: [placeClaim({ name: 'Time Out Market', evidence: 'Time Out Market', city: { value: 'Lisbon', source: 'creator' }, area_hint: null })] });
    const { first } = await save(URL_, claude);
    expect(first).toMatchObject({ category: 'travel_spot', title: { source: 'website' }, places: [{ name: 'Time Out Market', source: 'website', city: { value: 'Lisbon', source: 'website' }, country: { source: 'estimated' } }] });
    expect(claude.requests.every((r) => r.system.includes('it is a web page and not a post'))).toBe(true);
  });

  it('with a character in it that Postgres refuses is read like any other', async () => {
    web[URL_] = `<title>FAKE\0 orzo</title><meta name="description" content="a\0b">${data({ ...orzo, name: 'Lemon\0 orzo' }).replaceAll('\\u0000', '\0')}`;
    expect((await save(URL_, fakeClaude({ ...foodPlace, category: 'recipe' }, claimedRecipe({})))).first).toMatchObject({ state: 'read', title: { value: 'Lemon orzo' } });
    web[URL_ + '2'] = '<title>FAKE\0page</title>';
    expect((await save(URL_ + '2', fakeClaude(other))).first).toMatchObject({ state: 'read', title: { value: 'FAKE page' } });
  });

  it('that asks more than its room is not opened again and again', async () => {
    let opened = 0;
    const fetchPage = pageFetcher(async (url) => {
      if (!url.endsWith('/robots.txt')) opened++;
      return { status: url.endsWith('/robots.txt') ? 404 : 200, headers: { 'content-type': 'text/html' }, body: (await import('node:stream')).Readable.from([Buffer.from(html({}))]) };
    }, (text, url, signal) => readPageApart(text, url, signal, { timeoutMs: 5, memoryMb: 256 }));
    const { first, kept } = await save(URL_, fakeClaude(), { fetchPage });
    expect(first.state).toBe('unreadable');
    expect((await kept()).error).toBe('Could not read the page: it takes too much to read');
    expect(opened).toBe(1);
  });

  it('that Claude cannot sort still has its name', async () => {
    web[URL_] = html({ title: 'FAKE article' });
    expect((await save(URL_, fakeClaude({ stop: 'refusal', text: '' }))).first).toMatchObject({ category: 'other', state: 'read', title: { value: 'FAKE article', source: 'website' } });
  });

  it('that is too much for one request to Claude keeps what the other steps found', async () => {
    web[URL_] = html({ title: 'FAKE orzo', body: data(orzo) });
    const { first, kept } = await save(URL_, fakeClaude({ ...foodPlace, category: 'recipe', summary: 'FAKE summary' }, { status: 413, message: 'FAKE' }));
    expect(first).toMatchObject({ category: 'recipe', title: { value: 'Lemon orzo' } });
    expect(await kept()).toMatchObject({ summary: 'FAKE summary', error: 'Too much to send to Claude in recipe' });
  });

  // The real reader, with the answers of a made-up site.
  const reader = (status: number, body: string, robots = '') => pageFetcher(async (url) => ({ status: url.endsWith('/robots.txt') ? 200 : status, headers: { 'content-type': 'text/html' }, body: (await import('node:stream')).Readable.from([Buffer.from(url.endsWith('/robots.txt') ? robots : body)]) }));
  it.each([
    ['robots.txt says no', URL_, reader(200, 'x', 'User-agent: *\nDisallow: /')], ['an error', URL_, reader(500, 'x')], ['too big', URL_, reader(200, 'x'.repeat(2 * 1024 * 1024 + 1))],
    ['nothing in it', URL_, reader(200, '<html></html>')], ['a private address', 'https://192.168.1.1/orzo', reader(200, html({}))], ['a blocked site', 'https://www.facebook.com/fake', reader(200, html({}))],
  ])('that cannot be read (%s) is kept, says so, and costs nothing', async (_what, link, fetchPage) => {
    const { first, kept } = await save(link, fakeClaude(), { fetchPage });
    expect(first).toMatchObject({ category: 'other', state: 'unreadable', url: link, website: { site: new URL(link).hostname.replace('www.', '') } });
    expect(first.title).toBeUndefined();
    expect((await kept()).error).not.toContain(new URL(link).hostname);
  });

  it('that could not be read is tried again when it is saved again', async () => {
    await save(URL_);
    web[URL_] = html({ title: 'Back again' });
    const again = await save(URL_, fakeClaude(other));
    expect(again.isNew).toBe(false);
    expect(again.first).toMatchObject({ state: 'read', title: { value: 'Back again' } });
  });
});

describe('a page that nobody has saved any more', () => {
  it('is not opened, and is when someone saves it again', async () => {
    web[URL_] = html({ title: 'Orzo' });
    const claude = fakeClaude(other);
    const add = async () => (await saveLink(t.asDb, t.queue, me, URL_)) as { save: { id: string } };
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
    t.setExtractor(postExtractor({ ask, askAboutVideo: ask, pages: { fetchPage: fromWeb } }).run, 'FAKE-1');
    await deleteSave(t.asDb, me, (await add()).save.id);
    await t.drain();
    expect(asked).toEqual([]);
    expect(await t.db.select().from(extractions)).toEqual([]);
    await add();
    await t.drain();
    expect((await listSaves(t.asDb, me)).saves).toMatchObject([{ state: 'read', title: { value: 'Orzo' } }]);
  });
});

describe('a place in a page that was put right', () => {
  const at = (streetAddress: string, addressLocality = 'London') => ({ ...bao, address: { ...bao.address, streetAddress, addressLocality } });
  /** The page as it is now, read again. */
  const readAgain = async (...branches: object[]) => {
    await t.db.update(extractions).set({ contentVersion: 0 });
    web[URL_] = html({ title: 'Bao Example', body: data(...branches) });
    return (await save(URL_, fakeClaude({ ...foodPlace, title: 'Bao Example' }))).first;
  };
  const right = (id: string, found_name: string, place: object) => changeSave(t.asDb, me, id, { place: { found_name, ...place } });
  const told = async () => (await listSaves(t.asDb, me)).saves[0]!.places.map((p) => [p.name, p.address?.value, p.apple_place_id]);

  it('stays that branch when the page has them in another order', async () => {
    const { id, places } = await readAgain(at('1 Fake Street'), at('2 Fake Street'));
    await right(id, places[1]!.found_name!, { name: 'Bao Example', city: 'London', apple_place_id: 'FAKE_TWO' });
    const both = [['Bao Example', '1 Fake Street', undefined], ['Bao Example', '2 Fake Street', 'FAKE_TWO']];
    expect(await told()).toEqual(both);
    await readAgain(at('2 Fake Street'), at('1 Fake Street'));
    expect(await told()).toEqual(both.toReversed());
    await readAgain(at('2 Fake Street'));
    expect(await told()).toEqual([both[1]]);
  });

  it('gets no address when nobody knows which branch they meant', async () => {
    const { id } = await readAgain(at('1 Fake Street'));
    await right(id, 'Bao Example', { name: 'Bao Example', city: 'London', apple_place_id: 'FAKE_ONE' });
    expect(await told()).toEqual([['Bao Example', '1 Fake Street', 'FAKE_ONE']]);
    await readAgain(at('3 Fake Street'), at('1 Fake Street'));
    expect(await told()).toEqual([['Bao Example', undefined, 'FAKE_ONE'], ['Bao Example', '1 Fake Street', undefined]]);
    await readAgain(at('3 Fake Street', 'Leeds'), at('1 Fake Street'));
    expect(await told()).toEqual([['Bao Example', '3 Fake Street', undefined], ['Bao Example', '1 Fake Street', 'FAKE_ONE']]);
  });
});

describe('the same page', () => {
  const pages = () => t.db.select().from(posts);

  it('saved twice, or by two people, is one post and read once', async () => {
    web[URL_] = html({ title: 'Orzo' });
    const { save: first } = await save(URL_, fakeClaude(other));
    for (const link of ['http://www.fakekitchen.com/orzo/?utm_source=x&fbclid=1#top', 'fakekitchen.com/orzo']) expect(await save(link)).toMatchObject({ isNew: false, save: { id: first.id, state: 'read' } });
    const bob = await person('FAKE_BOB');
    expect(await save(URL_, fakeClaude(), { user: bob })).toMatchObject({ isNew: true, save: { state: 'read', title: { value: 'Orzo' } } });
    expect(await pages()).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it('under the address the site prefers is joined with it, and has that address from then on', async () => {
    web[URL_] = html({ title: 'Orzo', canonical: '/orzo' });
    web[`${URL_}?ref=FAKE_ANN`] = web[URL_];
    await save(URL_, fakeClaude(other));
    const bob = await person('FAKE_BOB');
    const { first } = await save(`${URL_}?ref=FAKE_ANN`, fakeClaude(other), { user: bob });
    expect(first).toMatchObject({ url: URL_, state: 'read' });
    expect(await pages()).toHaveLength(1);
    expect(await save(`${URL_}?ref=FAKE_ANN`, fakeClaude(), { user: bob })).toMatchObject({ isNew: false });
  });

  it.each([
    ['another site', 'https://evil.com/orzo', 'Orzo'], ['the front page', 'https://fakekitchen.com/', 'Orzo'], ['a page about something else', 'https://fakekitchen.com/beans', 'Beans'], ['a page that is not there', 'https://fakekitchen.com/gone', null],
    ['Instagram', 'https://www.instagram.com/p/FAKE/', 'Orzo'],
  ])('is not what a page says when it names %s', async (_what, canonical, title) => {
    if (title) web[canonical] = html({ title });
    web[URL_] = html({ title: 'Orzo', canonical });
    const { first } = await save(URL_, fakeClaude(other));
    expect(first).toMatchObject({ url: URL_, title: { value: 'Orzo' } });
    if (canonical.includes('evil') || canonical.includes('instagram')) expect(asked).toEqual([URL_]);
  });

  it('is not the page for signing in that several lead to', async () => {
    web['https://fakekitchen.com/login'] = html({ title: 'Sign in', canonical: 'https://fakekitchen.com/login' });
    web[URL_] = web['https://fakekitchen.com/beans'] = '-> https://fakekitchen.com/login';
    await save(URL_, fakeClaude(other));
    await save('https://fakekitchen.com/beans', fakeClaude(other));
    expect((await pages()).map((p) => p.url).sort()).toEqual(['https://fakekitchen.com/beans', URL_]);
  });
});

describe('adding a link', () => {
  const add = (words: string) => saveLink(t.asDb, t.queue, me, words);

  it.each([
    ['https://www.instagram.com/reel/FAKE/', 'from_instagram'], ['Look https://instagram.com/fake.kitchen', 'from_instagram'], ['https://vm.tiktok.com/FAKE/', 'from_tiktok'], ['https://www.tiktok.com/@fake/video/1', 'from_tiktok'],
    ['', 'not_a_link'], ['lemon orzo', 'not_a_link'], ['me@example.com', 'not_a_link'], ['javascript:alert(1)', 'not_a_link'], ['file:///etc/passwd', 'not_a_link'], ['http://localhost/x', 'not_a_link'],
  ])('%s is not a page to save', async (words, why) => {
    expect(await add(words)).toBe(why);
    expect(await t.db.select().from(posts)).toEqual([]);
  });

  it('answers at once, before the page is read', async () => {
    expect(await add(URL_)).toMatchObject({ isNew: true, save: { state: 'reading', category: 'other', url: URL_, website: { site: 'fakekitchen.com' } } });
    expect(asked).toEqual([]);
  });

  it('brings back one that was deleted, as new', async () => {
    web[URL_] = html({ title: 'Orzo' });
    const { save: { id } } = await save(URL_, fakeClaude(other));
    await deleteSave(t.asDb, me, id);
    expect((await listSaves(t.asDb, me)).saves).toEqual([]);
    expect(await save(URL_)).toMatchObject({ isNew: true, save: { id, state: 'read' } });
  });

  it('saves nothing when the job cannot be added', async () => {
    await expect(saveLink(t.asDb, { extractPost: async () => { throw new Error('no queue'); } }, me, URL_)).rejects.toThrow('no queue');
    expect(await t.db.select().from(saves)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import type { ExtractionJob, ExtractionResult, Extractor } from '../src/jobs/extractPost.ts';
import { askClaude, type Usage } from '../src/pipeline/claude.ts';
import { checkDetails, fullerDetails, type ClaimedDetails, type FoundPlaces, type Tip } from '../src/pipeline/details.ts';
import { postExtractor, type PostData } from '../src/pipeline/postExtractor.ts';
import { fakeClaude, foodPlace, placeClaim, textOf } from './helpers.ts';

type ClaimedTip = ClaimedDetails['tips'][number];
const tip = (over: Partial<ClaimedTip> = {}): ClaimedTip => ({ kind: 'get', text: 'The pork bun', place: null, evidence: 'the pork bun', ...over });
const place = (name: string, source: 'creator' | 'estimated' = 'creator') => ({ name, source });
const nowhere: FoundPlaces = { places: null, possible: [] };

function check(caption: string, claimed: Partial<ClaimedDetails>, found = nowhere, isPage = false) {
  return checkDetails({ caption, screen: '', speech: '' }, { line: null, about: null, tips: [], ...claimed }, found, isPage);
}
const texts = (tips: Tip[]) => tips.map((t) => t.text);

describe('a tip', () => {
  const caption = 'BAO, Soho. Order the pork bun, £5.50. Go before 7pm. Kolm next door: cardamom buns';
  it('is kept when the post says it, without the words that say so', () => {
    expect(check(caption, { tips: [tip()] }).tips).toEqual([{ kind: 'get', text: 'The pork bun', place: null, source: 'creator', from: 'caption' }]);
  });
  it('says where it was said', () => {
    const words = { caption: 'Best bao', screen: 'Park at LS29 9HE', speech: 'order the pork bun' };
    const claimed = { line: null, about: null, tips: [tip(), tip({ kind: 'getting_there', text: 'Park at LS29 9HE', evidence: 'Park at LS29 9HE' })] };
    expect(checkDetails(words, claimed, nowhere).tips.map((t) => t.from)).toEqual(['speech', 'screen']);
  });
  it("on a web page is the website's", () => {
    expect(check(caption, { tips: [tip()] }, nowhere, true).tips).toMatchObject([{ source: 'website', from: 'website' }]);
  });
  it.each([
    ['its quote is not in the post', tip({ evidence: 'the pork buns are great' })],
    ['a price is not in its quote', tip({ kind: 'price', text: 'About £9', evidence: '£5.50' })],
    ['a price is somewhere else in the post', tip({ kind: 'price', text: '£5.50', evidence: 'Go before 7pm' })],
    ['it names what the post does not', tip({ text: 'The pork bun with Kewpie mayonnaise' })],
    ['it is empty', tip({ text: ' ' })],
    ['it talks about the post', tip({ text: 'The post recommends the pork bun' })],
    ['it says why one place is worth it, and there is only one', tip({ kind: 'why', place: 'BAO' })],
  ])('is left out when %s', (_what, claimed) => {
    expect(check(caption, { tips: [claimed] }, { places: [place('BAO')], possible: [] }).tips).toEqual([]);
  });
  it('is about one place only when there are several, and is told once for each', () => {
    const several = { places: [place('BAO'), place('Kolm')], possible: [] };
    const claimed = [tip({ place: 'bao' }), tip({ place: 'BAO' }), tip({ place: 'Kolm', text: 'Cardamom buns', evidence: 'cardamom buns' }), tip({ place: 'Elsewhere', text: 'Go before 7pm', kind: 'when', evidence: 'Go before 7pm' })];
    expect(check(caption, { tips: claimed }, several).tips.map((t) => [t.text, t.place])).toEqual([['The pork bun', 'BAO'], ['Cardamom buns', 'Kolm'], ['Go before 7pm', null]]);
    expect(check(caption, { tips: claimed.slice(0, 1) }, { places: [place('BAO')], possible: [] }).tips[0]!.place).toBeNull();
  });
  it('comes in the order people need them, and is short', () => {
    const claimed = [tip({ kind: 'when', text: 'Go before 7pm.', evidence: 'Go before 7pm' }), tip({ text: `The pork bun ${'and more '.repeat(40)}` })];
    const { tips } = check(caption, { tips: claimed });
    expect(tips.map((t) => t.kind)).toEqual(['get', 'when']);
    expect(tips[0]!.text.length).toBeLessThanOrEqual(140);
    expect(tips[1]!.text).toBe('Go before 7pm');
  });
});

describe('the line and the description', () => {
  it.each([
    ['a sentence with a number the post does not have', 'Pork buns. Open since 1987.', 'Pork buns.'],
    ['a name the post does not have', 'Pork buns. Sold with Kewpie mayonnaise.', 'Pork buns.'],
    ['a name with letters English does not have, also at the start', 'Pastéis to take away. Pork buns.', 'Pork buns.'],
    ['what is about the post itself', "Pork buns. The words don't name a price.", 'Pork buns.'],
    ['all of it when nothing is left', 'The post recommends pork buns.', null],
  ])('lose %s', (_what, about, left) => {
    expect(check('Pork buns at BAO', { about })).toMatchObject({ about: left });
  });
  it('keep a name that the post writes a little differently', () => {
    const said = 'Pizza in Tallinn, near Telliskivi.';
    expect(check('Parim pitsa Tallinnas, Telliskivis', { about: said }).about).toBe(said);
  });
  it('keep names from a post in other letters, which cannot be compared', () => {
    expect(check('渋谷のラーメン', { about: 'Ramen in Shibuya.' }).about).toBe('Ramen in Shibuya.');
  });
  it('never say a name that only we thought of', () => {
    const found = { places: [place('Pena Palace', 'estimated')], possible: [{ name: 'Regaleira' }] };
    expect(check('pena palace, regaleira', { line: 'Walk up to Pena Palace', about: 'A palace on a hill. Near Regaleira.' }, found)).toMatchObject({ line: null, about: 'A palace on a hill.' });
  });
  it('the line ends without a full stop', () => {
    expect(check('Pork buns', { line: 'Pork buns.' }).line).toBe('Pork buns');
  });
});

it('of two readings, the one that found more is kept', () => {
  const some = check('the pork bun', { about: 'Buns.', tips: [tip()] }), none = check('', {});
  expect([fullerDetails(none, some), fullerDetails(some, none), fullerDetails(some, undefined), fullerDetails(undefined, some)]).toEqual([some, some, some, some]);
});

describe('in the reading of a post', () => {
  async function extract(claude: ReturnType<typeof fakeClaude>, earlier: ExtractionResult | null = null) {
    const usage: Usage[] = [], kept: ExtractionResult[] = [];
    const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
    const post = { id: 'p1', platform: 'instagram', authorHandle: null, caption: 'Order the pork bun at Bao, Soho', mediaUrl: null } as Parameters<Extractor['run']>[0];
    const job: ExtractionJob = { signal: new AbortController().signal, mayPay: async () => {}, recordUsage: async (u) => { usage.push(u); }, earlier, fromVideo: null, mayReadVideo: false, keep: async (p) => { kept.push(p); } };
    const result = await postExtractor({ ask, askAboutVideo: ask }).run(post, job).catch(() => null);
    return { result, data: result?.data as PostData | undefined, usage: usage.map((u) => u.step), kept };
  }
  const found = { line: 'The pork bun', about: 'Buns in Soho.', tips: [tip()] };

  it('comes last, knows the places that were named, and gets no pictures', async () => {
    const claude = fakeClaude(foodPlace, { places: [placeClaim()] });
    claude.details.replies.push(found);
    const { data, usage } = await extract(claude);
    expect(usage).toEqual(['categorise', 'places', 'details']);
    expect(textOf(claude.details.requests[0]!)).toMatch(/<places>\s*Bao\s*<\/places>/);
    expect(data!.details).toMatchObject({ line: 'The pork bun', about: 'Buns in Soho.' });
    expect(texts(data!.details!.tips)).toEqual(['The pork bun']);
  });

  it('is the only step that is tried again when it failed', async () => {
    const claude = fakeClaude(foodPlace, { places: [placeClaim()] });
    claude.details.replies.push({ status: 400, message: 'FAKE' });
    const { result, kept } = await extract(claude);
    expect(result).toBeNull();
    const again = fakeClaude();
    again.details.replies.push(found);
    const { data, usage } = await extract(again, kept.at(-1)!);
    expect(usage).toEqual(['details']);
    expect(data).toMatchObject({ places: [{ name: 'Bao' }], details: { about: 'Buns in Soho.' } });
  });

  it('without a usable answer, the rest stays', async () => {
    const claude = fakeClaude(foodPlace, { places: [placeClaim()] });
    claude.details.replies.push({ stop: 'refusal', text: '' });
    const { result, data } = await extract(claude);
    expect(result!.error).toBe('Claude stopped early in details: refusal');
    expect(data!.places).toHaveLength(1);
    expect(data).not.toHaveProperty('details');
  });
});

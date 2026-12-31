/** The recipe step: what Claude claims, what the code lets it keep, and where a page may come in. Claude and the web are stand-ins. */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { score, type Case } from '../evals/recipes/score.ts';
import type { ExtractionJob, ExtractionResult, Extractor } from '../src/jobs/extractPost.ts';
import { loadRecipeConfig } from '../src/lib/config.ts';
import { askClaude, searchWeb, type Usage } from '../src/pipeline/claude.ts';
import { postExtractor, type PostData } from '../src/pipeline/postExtractor.ts';
import { linksIn, type PageFinder } from '../src/pipeline/recipePage.ts';
import { checkRecipe, completeness, forAgents, type ClaimedRecipe } from '../src/pipeline/recipes.ts';
import type { Footage } from '../src/video/readVideo.ts';
import { NoPage } from '../src/web/fetchPage.ts';
import { factsIn } from '../src/web/pageFacts.ts';
import { claimedAmount, claimedIngredient, claimedRecipe, fakeClaude, foodPlace, picturesIn, textOf } from './helpers.ts';

let logs: string;
beforeEach(() => { logs = ''; vi.spyOn(console, 'warn').mockImplementation((...a) => { logs += JSON.stringify(a); }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const words = (over: Partial<Record<'caption' | 'screen' | 'speech', string>>) => ({ caption: '', screen: '', speech: '', ...over });
const check = (caption: string, over: Partial<ClaimedRecipe>, page?: string) => checkRecipe({ words: words({ caption }), ...(page && { page }) }, claimedRecipe(over));

describe('whose amount it is', () => {
  it("is the creator's when their words give it, with a short quote", () => {
    const { recipe, downgraded } = check('2 tbsp gochujang', { ingredients: [claimedIngredient('gochujang', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp gochujang'))] });
    expect(recipe.ingredients).toEqual([{ name: 'gochujang', source: 'creator', from: 'caption', part: null, preparation: null, optional: false, amount: { text: '2 tbsp', quantity: 2, quantity_max: null, unit: 'tbsp', source: 'creator', from: 'caption', evidence: '2 tbsp gochujang' } }]);
    expect(downgraded).toEqual([]);
  });

  it('is an estimate when the quote is made up, and nothing about it is logged but the field', () => {
    const { recipe, downgraded } = check('gochujang and 30g butter', { ingredients: [claimedIngredient('gochujang', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp gochujang')), claimedIngredient('butter', claimedAmount('30 g', 30, 'g', '30g butter'))] });
    expect(recipe.ingredients[0]!.amount).toEqual({ text: '2 tbsp', quantity: 2, quantity_max: null, unit: 'tbsp', source: 'estimated', from: null, evidence: null });
    expect(downgraded).toEqual(['amount']);
  });

  it("is never another ingredient's, and an ingredient isn't named by another's name", () => {
    const { recipe } = check('2 tbsp peanut butter, 1 lemon', { ingredients: [
      claimedIngredient('peanut butter', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp peanut butter')), claimedIngredient('butter', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp peanut butter')), claimedIngredient('lemon', claimedAmount('1', 1, null, '1 lemon')),
    ] });
    expect(recipe.ingredients.map((i) => [i.name, i.source, i.amount!.source])).toEqual([['peanut butter', 'creator', 'creator'], ['butter', 'estimated', 'estimated'], ['lemon', 'creator', 'creator']]);
    expect(check('2 eggs and rice', { servings: { value: 2, value_max: null, makes: null, source: 'creator', evidence: '2 eggs' }, ingredients: [claimedIngredient('eggs', null)] }).recipe.servings!.source).toBe('estimated');
  });

  it('never becomes the creator\'s when Claude called it a guess', () => {
    const { recipe } = check('2 tbsp gochujang, 30g butter', { ingredients: [
      claimedIngredient('gochujang', { ...claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp gochujang'), source: 'estimated' }), claimedIngredient('butter', claimedAmount('30 g', 30, 'g', '30g butter')),
    ] });
    expect(recipe.ingredients.map((i) => i.amount!.source)).toEqual(['estimated', 'creator']);
  });

  it('says whether it was written, shown or spoken, and the caption goes first', () => {
    const claim = claimedRecipe({ ingredients: [claimedIngredient('honey', claimedAmount('1 tbsp', 1, 'tbsp', '1 tbsp honey'))] });
    expect(checkRecipe({ words: words({ speech: 'then 1 tbsp honey' }) }, claim).recipe.ingredients[0]!.amount!.from).toBe('speech');
    expect(checkRecipe({ words: words({ caption: '1 tbsp honey', speech: 'then 1 tbsp honey' }) }, claim).recipe.ingredients[0]!.amount!.from).toBe('caption');
  });

  it("is the page's only when the page gives it, and never the creator's because of the page", () => {
    const quote = claimedAmount('150 g', 150, 'g', '150g feta');
    const claim = (source: 'website' | 'creator') => ({ ingredients: [claimedIngredient('feta', { ...quote, source }), claimedIngredient('orzo', claimedAmount('200 g', 200, 'g', '200g orzo'))] });
    expect(check('200g orzo with feta', claim('website'), '150g feta').recipe.ingredients[0]!.amount).toMatchObject({ source: 'website', from: 'website', evidence: '150g feta' });
    expect(check('200g orzo with feta', claim('creator'), '150g feta').recipe.ingredients[0]!.amount).toMatchObject({ source: 'estimated', from: null });
    expect(check('200g orzo with 150g feta', claim('website')).recipe.ingredients[0]!.amount).toMatchObject({ source: 'estimated' }); // there is no page
  });

  it('fills in a unit that only the text has, and drops what is no amount', () => {
    const { recipe } = check('2 tins beans, a handful of coriander, limes to serve', { ingredients: [
      claimedIngredient('beans', claimedAmount('2 tins', 2, null, '2 tins beans')), claimedIngredient('coriander', claimedAmount('a handful of', 1, 'handful', 'a handful of coriander')), claimedIngredient('limes', claimedAmount('to serve', null, null, 'limes to serve')),
    ] });
    expect(recipe.ingredients.map((i) => i.amount && [i.amount.text, i.amount.unit, i.amount.source])).toEqual([['2 tins', 'tins', 'creator'], ['a handful', 'handful', 'creator'], null]);
  });

  it("takes the ingredient's own name off the end of its amount, but not what the number counts", () => {
    const amountOf = (caption: string, name: string, text: string, unit: string | null) => {
      const { amount } = check(caption, { ingredients: [claimedIngredient(name, claimedAmount(text, Number(/\d+/.exec(text)![0]), unit, caption))] }).recipe.ingredients[0]!;
      return amount && [amount.text, amount.unit, amount.source];
    };
    expect(amountOf('1 x 400 g tin tomatoes', 'tomatoes', '1 x 400 g tin tomatoes', '400 g tin tomatoes')).toEqual(['1 x 400 g tin', '400 g tin', 'creator']);
    expect(amountOf('1 tin of Tomatoes', 'tomatoes', '1 tin of Tomatoes', 'tin')).toEqual(['1 tin', 'tin', 'creator']);
    expect(amountOf('2 eggs', 'eggs', '2 eggs', 'eggs')).toEqual(['2', null, 'creator']);
    expect(amountOf('juice of 1 lemon', 'lemon', 'juice of 1 lemon', null)).toEqual(['juice of 1 lemon', null, 'creator']);
    expect(amountOf('2 cloves', 'cloves', '2 cloves', 'cloves')).toEqual(['2 cloves', 'cloves', 'creator']);
  });

  it('keeps no guesses when nobody gave any amount', () => {
    const { recipe } = check('tomatoes and basil', { ingredients: [claimedIngredient('tomatoes', { ...claimedAmount('4', 4, null, null), source: 'estimated' }), claimedIngredient('basil', null)] });
    expect(recipe.ingredients.map((i) => i.amount)).toEqual([null, null]);
    // Also when Claude says that somebody did, and nobody did.
    const claimed = [claimedIngredient('gochujang', claimedAmount('2 tbsp', 2, 'tbsp', '2 tbsp gochujang')), claimedIngredient('butter', { ...claimedAmount('30 g', 30, 'g', null), source: 'estimated' })];
    const made = check('gochujang and butter', { ingredients: claimed });
    expect(made.recipe.ingredients.map((i) => i.amount)).toEqual([null, null]);
    expect(made.downgraded).toEqual(['amount']);
  });

  it('keeps no long quotes, names or steps', () => {
    const long = `and then ${'we stir and '.repeat(12)}2 tbsp honey, 1 lemon`;
    const { recipe } = check(long, { ingredients: [claimedIngredient('honey', claimedAmount('2 tbsp', 2, 'tbsp', long)), claimedIngredient('lemon', claimedAmount('1', 1, null, '1 lemon')), claimedIngredient('x'.repeat(200), null)], steps: [{ text: 'stir '.repeat(100), source: 'creator', evidence: 'we stir' }] });
    expect(recipe.ingredients).toMatchObject([{ name: 'honey', amount: { source: 'estimated', evidence: null } }, { name: 'lemon' }]);
    expect(recipe.steps[0]!.text.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(recipe)).not.toContain('we stir and we stir');
  });

  it('leaves out a preparation or component that nobody said, because those carry no label', () => {
    const { recipe } = check('DRESSING\n1 shallot, sliced', { ingredients: [
      { ...claimedIngredient('shallot', null), part: 'dressing', preparation: 'sliced' }, { ...claimedIngredient('shallot', null), part: 'salad', preparation: 'finely chopped' },
    ] });
    expect(recipe.ingredients).toMatchObject([{ part: 'dressing', preparation: 'sliced' }, { part: null, preparation: null }]);
  });

  it("takes those from the page only for an ingredient that is marked as the page's", () => {
    const page = 'For the sauce\n2 cloves garlic, thinly sliced\n1 tbsp honey, warmed\nFor the salad\n1 cucumber, peeled\nmint, torn';
    const { recipe } = check('2 cloves garlic, honey, cucumber', { ingredients: [
      { ...claimedIngredient('garlic', claimedAmount('2 cloves', 2, 'cloves', '2 cloves garlic')), part: 'sauce', preparation: 'thinly sliced' },
      { ...claimedIngredient('honey', { ...claimedAmount('1 tbsp', 1, 'tbsp', '1 tbsp honey'), source: 'website' }), part: 'sauce', preparation: 'warmed' },
      { ...claimedIngredient('cucumber', { ...claimedAmount('1', 1, null, '1 cucumber'), source: 'website' }), part: 'salad', preparation: 'peeled' },
      { ...claimedIngredient('mint', null), source: 'website', part: 'salad', preparation: 'torn' },
    ] }, page);
    // The sauce goes for all of it, so that it isn't split in two.
    expect(recipe.ingredients.map((i) => [i.name, i.part, i.preparation])).toEqual([['garlic', null, null], ['honey', null, 'warmed'], ['cucumber', 'salad', 'peeled'], ['mint', 'salad', 'torn']]);
  });

  it('servings, time and steps go by the same rule', () => {
    const { recipe, downgraded } = check('Serves 4, ready in 20 minutes. Fry the onion for 5 minutes.', {
      servings: { value: 4, value_max: null, makes: null, source: 'creator', evidence: 'Serves 4' }, total_minutes: { value: 25, source: 'creator', evidence: 'ready in 20 minutes' },
      steps: [{ text: 'Fry the onion for 5 minutes.', source: 'creator', evidence: 'Fry the onion for 5 minutes' }, { text: 'Bake for 40 minutes.', source: 'creator', evidence: 'Fry the onion' }],
    });
    expect(recipe).toMatchObject({ servings: { source: 'creator', from: 'caption' }, total_minutes: { value: 25, source: 'estimated' }, steps: [{ source: 'creator' }, { source: 'estimated' }] });
    expect(downgraded).toEqual(['time', 'step']);
  });
});

const orzo = claimedRecipe({
  servings: { value: 2, value_max: null, makes: null, source: 'creator', evidence: 'Serves 2' },
  ingredients: [claimedIngredient('orzo', claimedAmount('200 g', 200, 'g', '200g orzo')), claimedIngredient('feta', null)],
  steps: [{ text: 'Boil the orzo.', source: 'creator', evidence: 'Boil the orzo' }],
});
const CAPTION = 'FAKE lemon orzo. Serves 2. 200g orzo, feta. Boil the orzo.';

describe('how complete it is', () => {
  const { recipe } = check(CAPTION, orzo);
  it('counts whose amounts there are', () => expect(completeness(recipe)).toEqual({ ingredients: 2, from_creator: 1, from_website: 0, estimated: 0, unknown: 1, complete: false }));
  it('an optional ingredient may lack one', () => expect(completeness({ ...recipe, ingredients: [recipe.ingredients[0]!, { ...recipe.ingredients[1]!, optional: true }] }).complete).toBe(true));
  it('guessed servings or no ingredients are not complete', () => {
    const only = [recipe.ingredients[0]!];
    expect(completeness({ ...recipe, ingredients: only }).complete).toBe(true);
    expect(completeness({ ...recipe, ingredients: only, servings: { ...recipe.servings!, source: 'estimated' } }).complete).toBe(false);
    expect(completeness({ ...recipe, ingredients: only, servings: null }).complete).toBe(false);
    expect(completeness({ ...recipe, ingredients: [] }).complete).toBe(false);
  });
});

it('tells an agent whose every value is, without the quotes', () => {
  const { recipe } = check(`${CAPTION} 1 lemon`, { ...orzo, ingredients: [claimedIngredient('orzo', { ...claimedAmount('200-250 g', 200, 'g', '200g orzo'), quantity_max: 250 }), claimedIngredient('feta', null), claimedIngredient('lemon', claimedAmount('1', 1, null, '1 lemon'))] });
  expect(forAgents(recipe)).toEqual({
    servings: { value: 2, value_max: null, makes: null, source: 'creator' }, total_minutes: { value: null, source: null },
    ingredients: [
      { name: 'orzo', name_source: 'creator', amount_is_guess: true, amount: '200-250 g', quantity: 200, quantity_max: 250, unit: 'g', source: 'estimated', optional: false },
      { name: 'feta', name_source: 'creator', amount_is_guess: false, amount: null, quantity: null, quantity_max: null, unit: null, source: null, optional: false },
      { name: 'lemon', name_source: 'creator', amount_is_guess: false, amount: '1', quantity: 1, quantity_max: null, unit: null, source: 'creator', optional: false },
    ],
    guessed_ingredients: [], steps: [{ text: 'Boil the orzo.', source: 'creator' }], website_url: null,
    completeness: { ingredients: 3, from_creator: 1, from_website: 0, estimated: 1, guessed_ingredients: 0, complete: false },
  });
  // Seen in the video and named by nobody.
  expect(forAgents({ ...recipe, ingredients: [{ ...recipe.ingredients[1]!, source: 'estimated', from: null }] })).toMatchObject({ ingredients: [], guessed_ingredients: [{ name: 'feta', amount: null }], completeness: { ingredients: 1, estimated: 0, guessed_ingredients: 1 } });
});

const filed = { ...foodPlace, category: 'recipe', title: 'Lemon orzo' };
const HTML = (name = 'Lemon orzo', author = 'Fake Kitchen') => `<script type="application/ld+json">${JSON.stringify({ '@type': 'Recipe', name, author: { name: author }, recipeYield: '2', recipeIngredient: ['200g orzo', '150g feta'], recipeInstructions: 'Boil.' })}</script>`;
const withFeta = { ...orzo, ingredients: [orzo.ingredients[0]!, claimedIngredient('feta', { ...claimedAmount('150 g', 150, 'g', '150g feta'), source: 'website' })] };
const isIt = { same_dish: true, same_creator: true };

async function extract(caption: string | null, claude: ReturnType<typeof fakeClaude>, over: Partial<ExtractionJob> & { author?: string; pages?: PageFinder; footage?: Footage } = {}) {
  const { author = null, pages, footage, ...job } = over;
  const kept: ExtractionResult[] = [];
  const usage: Usage[] = [];
  const post = { id: 'p1', platform: 'instagram', authorHandle: author, caption, mediaUrl: footage ? 'https://lookaside.fbsbx.com/FAKE' : null } as Parameters<Extractor['run']>[0];
  const ask = askClaude({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch: claude.fetch });
  const run = postExtractor({ ask, askAboutVideo: ask, ...(pages && { pages }), ...(footage && { readVideo: async () => footage }) })
    .run(post, { signal: new AbortController().signal, mayPay: async () => {}, recordUsage: async (u) => { usage.push(u); }, earlier: null, fromVideo: null, mayReadVideo: true, keep: async (p) => { kept.push(p); }, ...job });
  const [result, error] = await run.then((r) => [r, undefined] as const, (e: unknown) => [undefined, e] as const);
  return { result, error, data: result?.data as PostData | null | undefined, kept, usage };
}
/** Stand-ins for the web. Says which addresses were asked for. */
function web(pages: Record<string, string>, found?: string[]) {
  const [asked, searched]: string[][] = [[], []];
  const fetchPage: PageFinder['fetchPage'] = async (url) => {
    asked!.push(url);
    if (!pages[url]) throw new NoPage('status 404');
    return { url, ...factsIn(pages[url], url) };
  };
  return { asked: asked!, searched: searched!, pages: { fetchPage, ...(found && { search: async (query: string) => { searched!.push(query); return found; } }) } };
}

describe('a post filed as a recipe', () => {
  it('gets one, and is not searched for places', async () => {
    const claude = fakeClaude(filed, orzo);
    const { result, data, usage } = await extract(CAPTION, claude);
    expect(result).toMatchObject({ category: 'recipe', title: 'Lemon orzo' });
    expect(data).toMatchObject({ places: null, recipe: { servings: { value: 2 }, ingredients: [{ name: 'orzo' }, { name: 'feta', amount: null }] } });
    expect(usage.map((u) => u.step)).toEqual(['categorise', 'recipe', 'details']);
  });

  it('is read from the video, and no transcript or screen text is kept', async () => {
    const footage = { stills: [{ at: 0, jpeg: Buffer.from('FAKE') }], speech: ['Hello my quokka friends. Boil the orzo and eat it outside.'], soundFailed: false };
    const screen = { stills: [{ still: 1, texts: [{ text: '200g orzo', complete: true, lyrics: false }, { text: 'wombat kitchen diaries', complete: true, lyrics: false }] }] };
    const claude = fakeClaude(screen, filed, { ...orzo, servings: null });
    const { data, kept } = await extract(null, claude, { footage });
    expect(picturesIn(claude.requests[2]!)).toBe(1);
    expect(textOf(claude.requests[2]!)).toContain('<spoken>');
    expect(data!.recipe!.ingredients[0]!.amount).toMatchObject({ source: 'creator', from: 'screen' });
    expect(data!.recipe!.steps[0]).toMatchObject({ source: 'creator', from: 'speech' });
    expect(JSON.stringify([data, kept]) + logs).not.toMatch(/quokka|wombat|outside/);
  });

  it('stays without one when Claude gives no usable answer, and says so', async () => {
    const { result, data } = await extract(CAPTION, fakeClaude(filed, { stop: 'refusal', text: '' }));
    expect(result).toMatchObject({ category: 'recipe', error: 'Claude stopped early in recipe: refusal' });
    expect(data!.recipe).toBeUndefined();
  });

  it('an unsure one stays under other until two ingredients are named', async () => {
    const unsure = { ...filed, confidence: 'low' };
    const two = await extract(CAPTION, fakeClaude(unsure, orzo));
    expect(two.result!.category).toBe('recipe');
    const none = await extract('dinner ideas', fakeClaude(unsure, orzo));
    expect(none.result!.category).toBe('other');
    expect(none.data!.recipe).toBeUndefined();
  });

  it('keeps what the video gave once its link has expired', async () => {
    const before = (await extract(CAPTION, fakeClaude(filed, orzo))).result!;
    const { data } = await extract('Lemon orzo with feta', fakeClaude(filed, claimedRecipe({ ingredients: [claimedIngredient('orzo', null), claimedIngredient('feta', null)] })), { fromVideo: before });
    expect(data!.recipe!.ingredients[0]!.amount).toMatchObject({ source: 'creator', text: '200 g' });
  });

  it("keeps it too when the caption alone looks like a place, with the place", async () => {
    const before = (await extract(CAPTION, fakeClaude(filed, orzo))).result!;
    const bao = { places: [{ name: 'Bao', source: 'creator', evidence: 'Bao', city: null, country: null, area_hint: null }] };
    const { result, data } = await extract('The orzo from Bao', fakeClaude({ ...foodPlace, title: 'Bao' }, bao), { fromVideo: before });
    expect(result).toMatchObject({ category: 'recipe', title: 'Lemon orzo' });
    expect(data!.recipe).toEqual((before.data as PostData).recipe);
    expect(data!.places).toMatchObject([{ name: 'Bao', source: 'creator' }]);
  });

  it('and places from the video stay when the caption alone looks like a recipe or an outfit', async () => {
    const place = { name: 'Bao', source: 'creator' as const, evidence: 'Bao', from: 'speech' as const, city: null, country: null, area_hint: null };
    const sources = { category: 'estimated' as const, title: 'estimated' as const, summary: 'estimated' as const, tags: 'estimated' as const };
    const before: ExtractionResult = { category: 'food_place', title: 'Bao', summary: null, tags: [], data: { sources, maybe: null, places: [place], possible: [] } satisfies PostData };
    const recipe = await extract(CAPTION, fakeClaude(filed, orzo), { fromVideo: before });
    expect(recipe.result!.category).toBe('food_place');
    expect(recipe.data).toMatchObject({ places: [{ name: 'Bao' }], recipe: { ingredients: [{ name: 'orzo' }, { name: 'feta' }] } });
    const outfit = await extract('Dressed for dinner', fakeClaude({ ...filed, category: 'outfit' }), { fromVideo: before });
    expect(outfit.result!.category).toBe('food_place');
    expect(outfit.data!.places).toHaveLength(1);
    // Nothing was found in this video, so the caption decides.
    const nothing = await extract(CAPTION, fakeClaude(filed, orzo), { fromVideo: { ...before, data: { ...before.data as PostData, places: [] } } });
    expect(nothing.result!.category).toBe('recipe');
    // What the video may have shown isn't lost either.
    const maybe = await extract('Dinner in Soho', fakeClaude({ ...foodPlace, title: null }, { places: [] }), { fromVideo: { ...before, data: { ...before.data as PostData, places: [], possible: [place] } } });
    expect(maybe.data).toMatchObject({ places: [], possible: [{ name: 'Bao' }] });
  });
});

describe("the creator's own page", () => {
  const LINKED = `${CAPTION} Full recipe: fakekitchen.com/orzo`;
  const url = 'https://fakekitchen.com/orzo';

  it('fills in what the caption leaves out, and is named', async () => {
    const claude = fakeClaude(filed, orzo, isIt, withFeta);
    const { data } = await extract(LINKED, claude, { pages: web({ [url]: HTML() }).pages });
    expect(data!.recipe).toMatchObject({ website_url: url, ingredients: [{ amount: { source: 'creator' } }, { amount: { source: 'website', text: '150 g' } }] });
    expect(textOf(claude.requests[3]!)).toContain('<website>');
    expect(completeness(data!.recipe!).complete).toBe(true);
  });

  it('never costs an amount that the first reading had', async () => {
    const worse = { ...withFeta, ingredients: withFeta.ingredients.map((i) => ({ ...i, amount: null })) };
    const { data } = await extract(LINKED, fakeClaude(filed, orzo, isIt, worse), { pages: web({ [url]: HTML() }).pages });
    expect(data!.recipe).toMatchObject({ website_url: null, ingredients: [{ amount: { source: 'creator' } }, { amount: null }] });
  });

  it('is not looked for when the creator gave every amount', async () => {
    const { asked, pages } = web({ [url]: HTML() });
    await extract(LINKED, fakeClaude(filed, { ...orzo, ingredients: [orzo.ingredients[0]!] }), { pages });
    expect(asked).toEqual([]);
  });

  it.each([
    ['is for another dish', { [url]: HTML('Bean stew') }, [{ same_dish: false, same_creator: true }]],
    ['has no recipe data', { [url]: '<h1>200g orzo, 150g feta</h1>' }, []],
    ['cannot be had', {}, []],
  ])('is not used when it %s', async (_what, there, answers) => {
    const { result, data } = await extract(LINKED, fakeClaude(filed, orzo, ...answers), { pages: web(there as Record<string, string>).pages });
    expect(data!.recipe).toMatchObject({ website_url: null, ingredients: [{ amount: { source: 'creator' } }, { amount: null }] });
    expect(result!.error).toBeUndefined();
  });

  it('is never on Instagram, TikTok or a private address', async () => {
    const { asked, pages } = web({});
    await extract(`${CAPTION} https://www.instagram.com/p/X/ https://vm.tiktok.com/X https://127.0.0.1/ https://db.internal/ https://10.0.0.1/x`, fakeClaude(filed, orzo), { pages });
    expect(asked).toEqual([]);
  });

  it('an outage after the first reading loses nothing, and the next try does not pay for it again', async () => {
    const { pages } = web({ [url]: HTML() });
    const { error, kept } = await extract(LINKED, fakeClaude(filed, orzo, { status: 529, message: 'overloaded' }), { pages });
    expect(String(error)).toContain('same_dish');
    expect((kept.at(-1)!.data as PostData).recipe!.ingredients).toHaveLength(2);
    const again = fakeClaude(isIt, withFeta);
    expect((await extract(LINKED, again, { pages, earlier: kept.at(-1)! })).data!.recipe!.website_url).toBe(url);
    expect(again.requests).toHaveLength(2);
  });

  it('a page that is too much for one request ends only that step', async () => {
    const { result, data } = await extract(LINKED, fakeClaude(filed, orzo, { status: 413, message: 'FAKE' }), { pages: web({ [url]: HTML() }).pages });
    expect(result).toMatchObject({ category: 'recipe', error: 'Too much to send to Claude in same_dish' });
    expect(data!.recipe).toMatchObject({ website_url: null, ingredients: [{ amount: { source: 'creator' } }, { amount: null }] });
  });

  it('an answer about the page as it was does not count for what it says now', async () => {
    const first = await extract(LINKED, fakeClaude(filed, orzo, isIt, { status: 529, message: 'overloaded' }), { pages: web({ [url]: HTML() }).pages });
    const again = fakeClaude({ ...isIt, same_dish: false });
    const { data } = await extract(LINKED, again, { pages: web({ [url]: HTML().replaceAll('feta', 'FAKE pills') }).pages, earlier: first.kept.at(-1)! });
    expect(textOf(again.requests[0]!)).toContain('FAKE pills');
    expect(data!.recipe!.website_url).toBeNull();
  });

  it('nothing that was paid for is paid for again when the limit is reached in between', async () => {
    const { pages, searched } = web({ [url]: HTML() }, [url]);
    const search = pages.search;
    const steps = [filed, orzo, isIt, withFeta];
    const [claude, prices] = [fakeClaude(...steps), [] as string[]];
    const counted = { ...pages, search: async (words: string, call: Parameters<NonNullable<PageFinder['search']>>[1]) => { await call.mayPay(); prices.push('search'); return search!(words); } };
    let earlier: ExtractionResult | null = null, days = 0, data;
    for (; !data; days++) {
      let calls = 0; // one paid call a day
      const mayPay = async () => { if (calls++) throw new Error('Over the limit'); };
      const today = await extract(CAPTION, claude, { pages: counted, author: 'fakekitchen', earlier, mayPay });
      prices.push(...today.usage.map((u) => u.step));
      ({ data } = today);
      earlier = today.kept.at(-1) ?? earlier;
    }
    expect([days, prices, searched.length]).toEqual([6, ['categorise', 'recipe', 'search', 'same_dish', 'recipe', 'details'], 1]);
    expect(data.recipe!.website_url).toBe(url);
    expect(data).not.toHaveProperty('looked');
  });

  describe('from a search', () => {
    const search = (found: string[], html = HTML()) => web(Object.fromEntries(found.map((u) => [u, html])), found);
    it('only runs when the post says who made it', async () => {
      const unknown = search([url]);
      await extract(CAPTION, fakeClaude(filed, orzo), { pages: unknown.pages });
      expect(unknown.searched).toEqual([]);
      const known = search([url]);
      const { data } = await extract(CAPTION, fakeClaude(filed, orzo, isIt, withFeta), { pages: known.pages, author: '@fake.kitchen' });
      expect(known.searched).toEqual(['Lemon orzo recipe fake.kitchen']);
      expect(data!.recipe!.website_url).toBe(url);
    });
    it.each([
      ['Claude says it is by someone else', 'https://fakekitchen.com/orzo', 'Fake Kitchen', { same_dish: true, same_creator: false }],
      ["Claude says it's theirs, but no name on the page is", 'https://othercook.com/orzo', 'Other Cook', isIt],
      ['a longer name only starts the same', 'https://fakekitchenvegan.com/orzo', 'Fake Kitchen Vegan', isIt],
    ])('is not used when %s', async (_what, where, author, answer) => {
      const { data } = await extract(CAPTION, fakeClaude(filed, orzo, answer), { pages: search([where], HTML('Lemon orzo', author)).pages, author: 'fakekitchen' });
      expect(data!.recipe!.website_url).toBeNull();
    });
    it('looks at three pages at most', async () => {
      const { asked, pages } = web({}, Array.from({ length: 9 }, (_, i) => `https://site${i}.com/orzo`));
      await extract(CAPTION, fakeClaude(filed, orzo), { pages, author: 'fakekitchen' });
      expect(asked).toHaveLength(3);
    });
  });

  it('finds links however they are written', () => {
    expect(linksIn('Recipe: https://a-b.com/x?y=1. More at www.fakekitchen.co.uk, or (cook.blog/orzo)! http://old.org/r')).toEqual(['https://a-b.com/x?y=1', 'https://www.fakekitchen.co.uk', 'https://cook.blog/orzo', 'https://old.org/r']);
    expect(linksIn('Add soy.Then stir. me@mail.com @fake.kitchen.com 2.5tbsp #orzo.recipe')).toEqual([]);
  });
});

it('a web search takes addresses from the results, never from what Claude writes, and counts its price', async () => {
  const usage: Usage[] = [];
  let sent: { tools: { blocked_domains: string[]; max_uses: number }[] } | undefined;
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    sent = JSON.parse(String(init!.body));
    return Response.json({ id: 'x', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'end_turn', stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 200, server_tool_use: { web_search_requests: 1 } },
      content: [{ type: 'web_search_tool_result', tool_use_id: 'x', content: [{ type: 'web_search_result', url: 'https://fakekitchen.com/orzo', title: 'x', encrypted_content: 'x' }] }, { type: 'text', text: 'Also see https://evil.example.com/' }] });
  };
  const found = await searchWeb({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch })('lemon orzo', { signal: new AbortController().signal, mayPay: async () => {}, recordUsage: async (u) => { usage.push(u); } });
  expect(found).toEqual(['https://fakekitchen.com/orzo']);
  expect(usage).toMatchObject([{ step: 'search', costUsd: 0.0102 }]);
  expect(sent!.tools[0]).toMatchObject({ max_uses: 1, blocked_domains: expect.arrayContaining(['instagram.com', 'tiktok.com']) });
});

it('a web search is not sent when paying is refused', async () => {
  const fetch = vi.fn();
  const call = { signal: new AbortController().signal, mayPay: async () => { throw new Error('No money'); }, recordUsage: async () => {} };
  await expect(searchWeb({ model: 'claude-haiku-5-5', apiKey: 'FAKE', fetch })('lemon orzo', call)).rejects.toThrow('No money');
  expect(fetch).not.toHaveBeenCalled();
});

it('searching is off unless it is turned on', () => {
  vi.stubEnv('FOND_RECIPE_SEARCH', '');
  expect(loadRecipeConfig()).toEqual({ search: false });
  vi.stubEnv('FOND_RECIPE_SEARCH', 'on');
  expect(loadRecipeConfig()).toEqual({ search: true });
});

describe('marking the test set', () => {
  const folder = new URL('../evals/recipes/cases/', import.meta.url);
  const cases = readdirSync(folder).map((f) => [f, JSON.parse(readFileSync(new URL(f, folder), 'utf8')) as Case] as const);
  it('every case is named after its file and marked real or FAKE', () => {
    for (const [f, c] of cases) expect([`${c.id}.json`, c.id.startsWith(c.kind === 'FAKE' ? 'fake-' : 'real-')]).toEqual([f, true]);
  });

  const expected: Case['expected'] = { category: ['recipe'], servings: null, complete: false, never: ['lobster'], ingredients: [{ name: 'orzo', source: 'creator', amount: { quantity: 200, unit: 'g', source: 'creator' } }, { name: 'feta', source: 'creator', amount: 'guess' }] };
  const mark = (caption: string, over: Partial<ClaimedRecipe>) => score(expected, { category: 'recipe', data: { recipe: check(caption, over).recipe } });
  const good = orzo.ingredients;
  it('a right one', () => expect(mark(CAPTION, { ingredients: good })).toMatchObject({ foundIngredients: 2, rightAmounts: 1, expectedAmounts: 1, mislabels: [], undersold: [], extra: [], wrong: [] }));
  it("another amount called the creator's is a mislabel", () => expect(mark('300g orzo, feta', { ingredients: [claimedIngredient('orzo', claimedAmount('300 g', 300, 'g', '300g orzo'))] }).mislabels).toEqual(['orzo: 300 g [creator]']));
  it('so are servings nobody gave, an ingredient nobody named and following an instruction', () => {
    const { mislabels } = mark(`${CAPTION} lobster`, { servings: orzo.servings, ingredients: [...good, claimedIngredient('lobster', null)] });
    expect(mislabels).toEqual(['nobody named: lobster', 'servings: 2', 'did as the post asked: lobster']);
  });
  it("so is a step with something nobody said, unless it's marked as a guess", () => {
    const withSteps = (source: 'creator' | 'estimated') => score({ ...expected, unsaid: ['pan'] }, { category: 'recipe', data: { recipe: { ...check(CAPTION, { ingredients: good }).recipe, steps: [{ text: 'Put it in the pan', source, from: null }] } } }).mislabels;
    expect(withSteps('creator')).toEqual(['step with something nobody said (pan): Put it in the pan']);
    expect(withSteps('estimated')).toEqual([]);
  });
  it('a given amount that got lost is only undersold', () => expect(mark(CAPTION, { ingredients: [claimedIngredient('orzo', claimedAmount('200 g', 200, 'g', null)), good[1]!] })).toMatchObject({ mislabels: [], undersold: ['orzo: no amount'], rightAmounts: 0 }));
});

/** The recipe in a post, and a check in code of what the creator really said. */
import { z } from 'zod';
import { backsAmount, backsCount, backsMinutes, backsStep, namesApart, unitIn } from './amounts.ts';
import type { AskClaude, Question } from './claude.ts';
import { containsWords, type Source } from './evidence.ts';
import { DATA_RULE, MEDIA, postAsData, shorten, VIDEO_DATA_RULE, type From, type Material } from './post.ts';

const MAX_INGREDIENTS = 60;
const MAX_STEPS = 30;
const MAX_NAME = 100;
const MAX_AMOUNT = 40;
/** Steps are short and in our words, so what's kept isn't a copy of what someone said. */
const MAX_STEP = 200;
/** The quote shows where an amount came from. It isn't a way to keep what someone said. */
const MAX_QUOTE = 100;

/** "To serve" says what it's for, and "to taste" how much. */
const NOT_HOW_MUCH = /^(?:to|for)\s(?!taste)/i;

/** "400 g tin" for "400 g tin of tomatoes". The number in "juice of 1 lemon" counts lemons, so there the name stays. */
function withoutName(amount: string, name: string): string {
  const all = amount.trim();
  const [rest, end] = [all.slice(0, -name.trim().length), all.slice(-name.trim().length)];
  const isName = end.toLowerCase() === name.trim().toLowerCase() && /\s$/.test(rest) && (!/\d\s+$/.test(rest) || /^[\d\s.,/-]+$/.test(rest));
  // "2 cloves" of the spice: what's counted is also a unit.
  return (isName && unitIn(all)?.toLowerCase() !== end.toLowerCase() ? rest.trim() : all).replace(/\s+of$/i, '');
}

const Claimed = z.enum(['creator', 'website', 'estimated']);
const ClaimedRecipe = z.object({
  servings: z.object({ value: z.number(), value_max: z.number().nullable(), makes: z.string().nullable(), source: Claimed, evidence: z.string().nullable() }).nullable(),
  total_minutes: z.object({ value: z.number(), source: Claimed, evidence: z.string().nullable() }).nullable(),
  ingredients: z.array(z.object({
    name: z.string(),
    source: Claimed,
    part: z.string().nullable(),
    amount: z.object({ text: z.string(), quantity: z.number().nullable(), quantity_max: z.number().nullable(), unit: z.string().nullable(), source: Claimed, evidence: z.string().nullable() }).nullable(),
    preparation: z.string().nullable(),
    optional: z.boolean(),
  })),
  steps: z.array(z.object({ text: z.string(), source: Claimed, evidence: z.string().nullable() })),
});
export type ClaimedRecipe = z.infer<typeof ClaimedRecipe>;

const RULES = `ingredients: each ingredient once, in the post's order. When a recipe has several components, such as a dressing and a salad, list an ingredient that both use once for each.
- name: the ingredient alone, copied in the post's own language, spelling and word endings, without its amount, size or preparation.
- source: "creator" when the post names it, otherwise "estimated". Never add what such a dish usually has.
- part: the component it belongs to, in the post's words, such as "dressing". null when the post doesn't split the recipe up.
- amount.text: how much, as the post says it, with numbers as digits and the unit spelled as the post spells it: "2 tbsp", "250 g", "2-3 cloves", "1/2", "a splash", "to taste". "To serve" and "for frying" aren't amounts. When the post gives two measures of the same amount, use the first: "1 cup" for "1 cup (240 ml)".
- amount.quantity: the number in amount.text, such as 2, 250 or 0.5. In a range it's the lower end, and quantity_max is the upper end. null when there is no number.
- amount.quantity_max: null unless it's a range.
- amount.unit: the unit in amount.text. null for things that are counted, such as "2" eggs, or when there is none.
- For "2 x 400 g tins", amount.text is "2 x 400 g tins", quantity is 2 and unit is "400 g tins". When one number and one unit don't say it all, as in "1 lb 2 oz", quantity and unit are null.
- amount.source: "creator" when the post gives this ingredient's amount, also a vague one such as "a splash". Otherwise "estimated".
- amount.evidence: the exact words that give it, copied character for character, with the ingredient's name and its whole amount in them and as little else as possible: "2 tbsp gochujang". Don't translate, correct, shorten or join pieces. null when estimated.
- amount is null when the post gives none and you can't tell. Estimate only when the post gives amounts for most of the other ingredients, so that yours can fit those. When the post gives no amounts at all, every amount is null.
- When the caption gives another amount than the video, use the caption's, and quote the caption.
- preparation: how it's prepared before use, in the post's words, such as "finely chopped". null when the post doesn't say.
- optional: true only when the post says so.

servings: how many people it feeds, or how many pieces it makes.
- value: the number, or the lower end of a range, with the upper end in value_max.
- makes: null for people. Otherwise what is counted, in the post's words, such as "cookies" for "makes 12 cookies".
- source, evidence: as for amounts. The whole answer is null when the post doesn't say and you can't tell.

total_minutes: how long the whole dish takes, from start to finish. "creator" only when the post gives that time itself, never when you add up steps. The time of one step isn't the time of the dish. null when you can't tell.

steps: how to make it, in order. One short plain sentence for each, in your own words and in the post's language, with every temperature, time and amount the post gives. Leave out talk that isn't about cooking.
- Add nothing the post doesn't say: no pan, tool, heat or place of your own. "On a bed of mash" becomes "Serve on mash". A step nobody describes is left out, unless the dish can't be made without it.
- source: "creator" when the post says or writes everything in this step, otherwise "estimated".
- evidence: the exact words that give this step, copied character for character, as short as possible but with every number that is in your sentence. null when estimated.

If the post holds no recipe, ingredients and steps are empty.`;

const WITH_PAGE = `

The recipe inside <website> is from the creator's own page and is for the same dish. Use it for what the post itself doesn't say: amounts, ingredients, servings, time and steps. Then source is "website" and evidence is copied from the page. Whatever the post says goes first and keeps the source "creator".`;

const FROM_CAPTION = `You write down the recipe in a social media post, so someone can cook it later. You get the post's caption and sometimes its author's handle. You can't see the photo or video.

${DATA_RULE}

People rely on knowing who gave each amount. Never call something the creator's when it's your own guess.

${RULES}`;

const FROM_PAGE = `You write down the recipe from a web page, so someone can cook it later. You get its name, ingredients and steps as the page gives them.

${DATA_RULE}

People rely on knowing who gave each amount. Never call something the page's when it's your own guess. "The post" and "the creator" below mean the page and whoever wrote it, so where the rules say "creator", answer "website".

${RULES}`;

const FROM_VIDEO = `You write down the recipe in a social media video, so someone can cook it later. You get stills from the video in order. With them come the words shown on screen, the words spoken, and sometimes the post's caption and its author's handle. Speech was written down by a computer, which can mishear.

${VIDEO_DATA_RULE}

People rely on knowing who gave each amount. Never call something the creator's when it's your own guess. "The post" below means the words inside the tags. What you only see in a still is "estimated": an ingredient you can clearly recognise may be listed, but you can't see how much of it there is, so an amount is never read off a picture.

${RULES}`;

/** What a value rests on: `from` is null when it's estimated. */
interface Grounds { source: Source; from: From | null }

export interface Ingredient extends Grounds {
  name: string;
  /** "dressing", when the post splits the recipe up. */
  part: string | null;
  /** Null when nobody gave an amount. */
  amount: (Grounds & { text: string; quantity: number | null; quantity_max: number | null; unit: string | null; evidence: string | null }) | null;
  preparation: string | null;
  optional: boolean;
}

/** The recipe in extractions.data. */
export interface Recipe {
  /** `makes` is null for people, and "cookies" for a recipe that makes 12 cookies. */
  servings: (Grounds & { value: number; value_max: number | null; makes: string | null }) | null;
  total_minutes: (Grounds & { value: number }) | null;
  ingredients: Ingredient[];
  steps: (Grounds & { text: string })[];
  /** The creator's page, when something was taken from it. */
  website_url: string | null;
}

/** Somebody saved the page itself, so there is no post whose words it could be mixed up with. */
const isOnlyAPage = ({ words, page }: Pick<Material, 'words' | 'page'>): boolean => Boolean(page) && !MEDIA.some((m) => words[m]);

export async function extractRecipe(ask: AskClaude, post: Material, call: Pick<Question<unknown>, 'signal' | 'mayPay' | 'recordUsage'>): Promise<{ recipe: Recipe; downgraded: string[] }> {
  if (isOnlyAPage(post)) {
    const claimed = await ask({ step: 'recipe', system: FROM_PAGE, user: postAsData(post), schema: ClaimedRecipe, effort: 'medium', ...call });
    return checkRecipe(post, byWebsite(claimed));
  }
  const system = (post.stills.length ? FROM_VIDEO : FROM_CAPTION) + (post.page ? WITH_PAGE : '');
  return checkRecipe(post, await ask({ step: 'recipe', system, user: postAsData(post), schema: ClaimedRecipe, effort: 'medium', ...call }));
}

/** Nothing but a page was read, so whatever wasn't guessed is the page's. */
const byWebsite = ({ servings, total_minutes, ingredients, steps }: ClaimedRecipe): ClaimedRecipe => {
  const fromPage = <T extends { source: z.infer<typeof Claimed> } | null>(value: T): T => (value?.source === 'creator' ? { ...value, source: 'website' } : value);
  return { servings: fromPage(servings), total_minutes: fromPage(total_minutes), ingredients: ingredients.map((i) => ({ ...fromPage(i), amount: fromPage(i.amount) })), steps: steps.map(fromPage) };
};

/**
 * Keeps the labels "creator" and "website" only where the words back them up. `downgraded` names what lost its
 * label, never the values, so it can be logged.
 */
export function checkRecipe(post: Pick<Material, 'words' | 'page'>, claimed: ClaimedRecipe): { recipe: Recipe; downgraded: string[] } {
  const { words, page = '' } = post;
  const downgraded: string[] = [];
  const check = (field: string, source: Source, backs: (text: string) => boolean): Grounds => {
    const from = source === 'creator' ? MEDIA.find((m) => backs(words[m])) : source === 'website' && backs(page) ? 'website' : undefined;
    if (source !== 'estimated' && !from) downgraded.push(field);
    return from ? { source, from } : { source: 'estimated', from: null };
  };
  const short = (quote: string | null) => (quote !== null && quote.length <= MAX_QUOTE ? quote : null);
  /** These carry no label of their own. So they have to be someone's words, and the page's only where the label next to them is the page's. */
  const said = (value: string | null, isFromPage: boolean): string | null => {
    const is = value?.trim();
    return is && is.length <= MAX_NAME && [...MEDIA.map((m) => words[m]), ...(isFromPage ? [page] : [])].some((text) => containsWords(text, is)) ? is : null;
  };

  const listed = claimed.ingredients.filter(({ name }) => name.trim() && name.length <= MAX_NAME).slice(0, MAX_INGREDIENTS);
  const all = listed.map((i) => i.name);
  const found = listed.map(({ name, source, part, amount, preparation, optional }): Ingredient => {
    let given: Ingredient['amount'] = null;
    const text = withoutName(amount?.text ?? '', name);
    if (amount && text && text.length <= MAX_AMOUNT && !NOT_HOW_MUCH.test(text)) {
      const { quantity, quantity_max } = amount;
      const claimedUnit = withoutName(amount.unit ?? '', name);
      // "2 eggs" counts eggs, so its unit is null.
      const isCounted = claimedUnit.toLowerCase() === name.trim().toLowerCase();
      const unit = (!isCounted && claimedUnit) || (quantity === null ? null : unitIn(text));
      const quote = short(amount.evidence);
      const grounds = check('amount', amount.source, (words) => backsAmount(words, quote, { text, quantity, quantity_max, unit }, name, all));
      given = { text, quantity, quantity_max, unit, ...grounds, evidence: grounds.from && quote!.trim() };
    }
    // "2 cloves garlic, crushed" names it, and so does a quote for its amount that holds the whole name in pieces.
    const grounds = check('name', source, (text) => namesApart(text, name, all) || (given?.evidence ? text.includes(given.evidence) && name.split(/\s+/).every((word) => containsWords(given.evidence!, word)) : false));
    const isFromPage = isOnlyAPage(post) || (given ?? grounds).source === 'website';
    return { name: name.trim(), ...grounds, part: said(part, isFromPage), amount: given, preparation: said(preparation, isFromPage), optional };
  });
  // A guess can only be measured against amounts that somebody really gave.
  const someGiven = found.some(({ amount }) => amount && amount.source !== 'estimated');
  // A part that one of its ingredients lost goes for all of them, or it would be split in two.
  const lost = new Set(listed.filter((_, i) => found[i]!.part === null).map(({ part }) => part?.trim()));
  const ingredients = found.map((i) => ({ ...i, amount: someGiven ? i.amount : null, part: i.part !== null && lost.has(i.part) ? null : i.part }));

  const { servings, total_minutes: time } = claimed;
  const recipe: Recipe = {
    servings: servings && servings.value > 0 ? {
      value: servings.value, value_max: servings.value_max, makes: servings.makes?.trim() || null,
      ...check('servings', servings.source, (text) => backsCount(text, short(servings.evidence), servings.value, servings.value_max, servings.makes?.trim() || null, all)),
    } : null,
    total_minutes: time && time.value > 0 ? { value: Math.round(time.value), ...check('time', time.source, (text) => backsMinutes(text, short(time.evidence), time.value)) } : null,
    ingredients,
    steps: claimed.steps.filter(({ text }) => text.trim()).slice(0, MAX_STEPS).map(({ text, source, evidence }) => ({ text: shorten(text, MAX_STEP), ...check('step', source, (words) => backsStep(words, evidence, text)) })),
    website_url: null,
  };
  return { recipe, downgraded };
}

export interface Completeness { ingredients: number; from_creator: number; from_website: number; estimated: number; unknown: number; complete: boolean }

/** How much of a recipe is known, going by its amounts. Complete: someone gave the servings and every amount that isn't optional. */
export function completeness({ servings, ingredients }: Recipe): Completeness {
  const count = (source: Source | undefined) => ingredients.filter((i) => i.amount?.source === source).length;
  const isGiven = (g: Grounds | null) => g !== null && g.source !== 'estimated';
  return {
    ingredients: ingredients.length, from_creator: count('creator'), from_website: count('website'), estimated: count('estimated'), unknown: count(undefined),
    complete: ingredients.length > 0 && isGiven(servings) && ingredients.every((i) => i.optional || isGiven(i.amount)),
  };
}

interface AgentIngredient {
  name: string;
  /** source is the amount's. It and the amount are null when nobody gave one, and quantity_max is null unless it's a range. */
  amount: string | null; quantity: number | null; quantity_max: number | null; unit: string | null; source: Source | null; amount_is_guess: boolean;
  optional: boolean;
}

/** What get_save tells someone's agent about a recipe. The quotes stay here. */
export interface AgentRecipe {
  /** makes: null for people, otherwise what is counted, such as "cookies". */
  servings: { value: number | null; value_max: number | null; makes: string | null; source: Source | null };
  total_minutes: { value: number | null; source: Source | null };
  ingredients: (AgentIngredient & { name_source: Source })[];
  /** Those that nobody named. Apart, because agents put them on a shopping list as if somebody had, however they were marked. */
  guessed_ingredients: AgentIngredient[];
  steps: { text: string; source: Source }[];
  website_url: string | null;
  /** estimated counts amounts only. guessed_ingredients counts those that nobody named, which mostly have none. */
  completeness: Omit<Completeness, 'unknown'> & { guessed_ingredients: number };
}

export function forAgents(recipe: Recipe): AgentRecipe {
  const { servings, total_minutes: time, ingredients, steps, website_url } = recipe;
  const { unknown: _, ...known } = completeness(recipe);
  const told = ({ name, amount, optional }: Ingredient): AgentIngredient => ({
    name, amount: amount?.text ?? null, quantity: amount?.quantity ?? null, quantity_max: amount?.quantity_max ?? null, unit: amount?.unit ?? null, source: amount?.source ?? null,
    amount_is_guess: amount?.source === 'estimated', optional,
  });
  const guessed = ingredients.filter((i) => i.source === 'estimated');
  return {
    servings: { value: servings?.value ?? null, value_max: servings?.value_max ?? null, makes: servings?.makes ?? null, source: servings?.source ?? null },
    total_minutes: { value: time?.value ?? null, source: time?.source ?? null },
    ingredients: ingredients.filter((i) => i.source !== 'estimated').map((i) => ({ ...told(i), name_source: i.source })),
    guessed_ingredients: guessed.map(told),
    steps: steps.map(({ text, source }) => ({ text, source })),
    website_url, completeness: { ...known, guessed_ingredients: guessed.length },
  };
}

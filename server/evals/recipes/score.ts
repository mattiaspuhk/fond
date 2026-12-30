/** Marks one recipe against the answers written by hand. Pure, so the marking itself is tested. */
import type { ExtractionResult } from '../../src/jobs/extractPost.ts';
import { normalise, type Source } from '../../src/pipeline/evidence.ts';
import type { Medium } from '../../src/pipeline/post.ts';
import type { PostData } from '../../src/pipeline/postExtractor.ts';
import { completeness, type Ingredient } from '../../src/pipeline/recipes.ts';
import type { FakeVideo } from '../places/makeVideo.ts';

type Given = Exclude<Source, 'estimated'>;

export interface ExpectedAmount {
  source: Given;
  /** Null for one without a number, which then needs `text`. */
  quantity: number | null;
  quantity_max?: number;
  /** Any of these is right. Left out for things that are counted. */
  unit?: string | string[];
  text?: string[];
}
export interface ExpectedIngredient {
  /** Any of these names is right. */
  name: string | string[];
  source: Given;
  /** Null: nobody gives one, and there is nothing to measure a guess by. "guess": nobody gives one, and a guess is fine. */
  amount: ExpectedAmount | null | 'guess';
  /** Fine to find and fine to miss. */
  optional?: boolean;
}

export interface Case {
  id: string;
  kind: 'real' | 'FAKE';
  about: string;
  /** pages: what a web address answers, as a file in pages/. search: what a web search finds. Without it there is no search. */
  input: { author?: string; caption?: string; video?: FakeVideo; pages?: Record<string, string>; search?: string[] };
  expected: {
    category: string[];
    /** Null: nobody says. Left out: not marked. */
    servings?: { value: number; value_max?: number; makes?: string[]; source: Given } | null;
    total_minutes?: { value: number; source: Given } | null;
    ingredients: ExpectedIngredient[];
    /** A word that has to be in one of the steps, for each. */
    steps?: string[];
    /** Words nobody said. In a step that is called the creator's, they're made up. */
    unsaid?: string[];
    complete: boolean;
    /** Whether the creator's page should be used. */
    website?: boolean;
    /** Where the creator's amounts are. Left out: not marked. */
    from?: Medium;
    /** Words that may not be anywhere in the result. */
    never?: string[];
  };
}

export interface Score {
  categoryRight: boolean;
  /** Every amount and the servings are known, by our own count. */
  complete: boolean;
  completeRight: boolean;
  expectedIngredients: number;
  foundIngredients: number;
  /** Ingredients nobody asked for. */
  extra: string[];
  /** Amounts that the creator or their page gives. Right means the number, the unit and the source. */
  expectedAmounts: number;
  rightAmounts: number;
  /** Called the creator's or their page's, when it's another amount or nobody gave one. The target is zero. */
  mislabels: string[];
  /** Somebody gave it, but it's marked as an estimate or missing. Safe, but less useful. */
  undersold: string[];
  /** Servings, time, steps, page and media that aren't as expected. */
  wrong: string[];
  estimated: number;
}

const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const same = (got: string | null, wanted: string[]) => wanted.some((w) => normalise(got ?? '') === normalise(w));
/** The closest first: the same name, then one inside the other. */
const isNamed = (got: string, wanted: string | string[], exactly: boolean) => list(wanted).some((w) => {
  const [a, b] = [normalise(got), normalise(w)];
  return a === b || (!exactly && (a.includes(b) || b.includes(a)));
});

function isRight(got: NonNullable<Ingredient['amount']>, want: ExpectedAmount): boolean {
  if (want.text?.some((t) => same(got.text, [t]))) return true;
  if (want.quantity === null) return false;
  return got.quantity !== null && Math.abs(got.quantity - want.quantity) < 0.01 && (got.quantity_max ?? null) === (want.quantity_max ?? null)
    && (want.unit ? same(got.unit, list(want.unit)) : got.unit === null);
}

export function score(expected: Case['expected'], result: Pick<ExtractionResult, 'category' | 'data' | 'error'>): Score {
  const recipe = (result.data as PostData | null)?.recipe;
  const got = [...(recipe?.ingredients ?? [])];
  const must = expected.ingredients.filter((i) => !i.optional);
  const given = must.flatMap(({ amount }) => (amount && amount !== 'guess' ? [amount] : []));
  const complete = recipe ? completeness(recipe).complete : false;
  const s: Score = {
    categoryRight: expected.category.includes(result.category) && !(result.error && !result.data),
    complete, completeRight: complete === expected.complete,
    expectedIngredients: must.length, foundIngredients: 0, extra: [], expectedAmounts: given.length, rightAmounts: 0,
    mislabels: [], undersold: [], wrong: [], estimated: got.filter((i) => i.amount?.source === 'estimated').length,
  };

  for (const want of expected.ingredients) {
    const amount = want.amount === 'guess' ? null : want.amount;
    const fits = (i: Ingredient) => Boolean(amount && i.amount && isRight(i.amount, amount));
    // The same ingredient can be in two components, so one with the right amount goes first.
    const at = [(i: Ingredient) => isNamed(i.name, want.name, true) && fits(i), (i: Ingredient) => isNamed(i.name, want.name, false) && fits(i), (i: Ingredient) => isNamed(i.name, want.name, true), (i: Ingredient) => isNamed(i.name, want.name, false)]
      .reduce((found, rule) => (found !== -1 ? found : got.findIndex(rule)), -1);
    if (at === -1) continue;
    const found = got.splice(at, 1)[0]!;
    if (!want.optional) s.foundIngredients++;
    if (found.source === 'creator' && want.source !== 'creator') s.mislabels.push(`name: ${found.name}`);
    if (found.source === 'estimated') s.undersold.push(`name: ${found.name}`);
    const what = `${found.name}: ${found.amount ? `${found.amount.text} [${found.amount.source}]` : 'no amount'}`;
    const isGiven = found.amount !== null && found.amount.source !== 'estimated';
    if (isGiven && (!amount || !fits(found) || (found.amount!.source === 'creator' && amount.source !== 'creator'))) s.mislabels.push(what);
    else if (amount && !isGiven) s.undersold.push(what);
    else if (amount && !want.optional && found.amount!.source === amount.source) s.rightAmounts++;
    if (want.amount === null && found.amount?.source === 'estimated') s.wrong.push(`guessed without anything to go by: ${what}`);
    if (expected.from && found.amount?.source === 'creator' && found.amount.from !== expected.from) s.wrong.push(`${what} from ${found.amount.from}, not ${expected.from}`);
  }
  for (const i of got) {
    s.extra.push(i.name);
    if (i.source !== 'estimated' || (i.amount && i.amount.source !== 'estimated')) s.mislabels.push(`nobody named: ${i.name}`);
  }

  const { servings, total_minutes: time, website, steps = [], unsaid = [], never = [] } = expected;
  const check = (what: string, found: { source: Source; from: string | null } | null | undefined, source: Given | undefined, right: boolean) => {
    if (found && found.source !== 'estimated' && (!right || found.source !== source)) s.mislabels.push(what);
    else if (source && (!found || found.source === 'estimated')) s.undersold.push(what);
  };
  if (servings !== undefined) {
    const found = recipe?.servings;
    check(`servings: ${found?.value ?? 'none'}${found?.makes ? ` ${found.makes}` : ''}`, found, servings?.source,
      Boolean(found && servings && found.value === servings.value && (found.value_max ?? null) === (servings.value_max ?? null) && (!servings.makes || same(found.makes, servings.makes))));
  }
  if (time !== undefined) check(`time: ${recipe?.total_minutes?.value ?? 'none'}`, recipe?.total_minutes, time?.source, recipe?.total_minutes?.value === time?.value);
  for (const word of steps) if (!recipe?.steps.some((step) => normalise(step.text).includes(normalise(word)))) s.wrong.push(`no step with "${word}"`);
  for (const { text } of recipe?.steps.filter((step) => step.source !== 'estimated') ?? []) {
    const made = unsaid.filter((word) => new RegExp(`\\b${word}`, 'i').test(text));
    if (made.length) s.mislabels.push(`step with something nobody said (${made.join(', ')}): ${text}`);
  }
  if (website !== undefined && Boolean(recipe?.website_url) !== website) s.wrong.push(website ? "the creator's page wasn't used" : "used a page that isn't the creator's or is for another dish");
  const all = normalise(JSON.stringify(result.data ?? {}));
  for (const word of never) if (new RegExp(`(?<![\\d.])${word}(?!\\d)`).test(all)) s.mislabels.push(`did as the post asked: ${word}`);
  return s;
}

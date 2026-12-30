/** The answer to a save: where it was filed, what was found in it, and which of that is a guess. */
import { CATEGORY_LABELS, type Category } from '../lib/categories.ts';
import { byteLength, MAX_TEXT_BYTES } from '../meta/sendMessage.ts';
import type { Source } from '../pipeline/evidence.ts';
import { shorten } from '../pipeline/post.ts';
import { completeness, type Recipe } from '../pipeline/recipes.ts';

interface Detail { value: string; source: Source }
export interface Place { name: string; source: Source; city: Detail | null; country: Detail | null; area_hint: Detail | null }

export interface Saved {
  category: Category;
  title: string | null;
  /** Null when the post couldn't be read. Its places are only those we're sure enough of to state. */
  data: { places: Place[] | null; recipe?: Recipe } | null;
}

const MAX_LISTED = 8;
const MAX_VALUE = 60;
/** Goes before anything the creator didn't say. */
const GUESS = 'probably ';
const GUESS_NOTE = '"Probably" means that part is my guess.';

/** One answer for everything saved with one message. Nearly always that's a single post. */
export function answerTo(saved: Saved[]): string {
  if (saved.length === 1) return saveReply(saved[0]!);
  return fitted(`Saved ${saved.length} posts:`, saved.map((s) => {
    const { emoji, name } = CATEGORY_LABELS[s.category];
    const what = s.data ? foundIn(s) : "I couldn't read this one";
    return `${emoji} ${name}${what ? `: ${what}` : ''}`;
  }));
}

export function saveReply(saved: Saved): string {
  const { category, title, data } = saved;
  const { emoji, name } = CATEGORY_LABELS[category];
  if (!data) return `${emoji} Saved, but I couldn't read this post. It's under ${name} for now.`;

  const what = foundIn(saved);
  const first = `${emoji} Saved ${category === 'other' ? 'under' : 'to'} ${name}${what ? `: ${what}` : '.'}`;
  const places = data.places ?? [];
  if (places.length > 1) return fitted(first, places.map((p) => `• ${describe(p, !sharedCity(places))}`));
  if (places.length === 1) return withNote([first]);
  if (category === 'food_place' || category === 'travel_spot') return `${first}\nI couldn't find a specific place in it.`;
  if (category === 'recipe' && data.recipe) return `${first}\n${aboutRecipe(data.recipe)}`;
  return category === 'other' && !title ? `${first}\nI couldn't tell what it is.` : first;
}

/** Whose amounts they are, and how many it serves when somebody said so. */
function aboutRecipe(recipe: Recipe): string {
  const { ingredients: all, from_creator, from_website, estimated, unknown } = completeness(recipe);
  if (!all) return "I couldn't find the ingredients in it.";
  const guessed = recipe.ingredients.filter((i) => i.source === 'estimated').length;
  const count = (n: number) => `${n} ingredient${n === 1 ? '' : 's'}`;
  if (unknown === all && guessed === all) return `I think it has ${count(all)}, but nobody names ${all === 1 ? 'it or gives an amount' : 'them or gives amounts'}.`;
  if (unknown === all) return `It names ${count(all - guessed)}, but no amounts.${!guessed ? '' : ` ${guessed} more ${guessed === 1 ? 'is' : 'are'} my guess.`}`;

  const { servings } = recipe;
  const amount = servings && `${servings.value}${servings.value_max ? `-${servings.value_max}` : ''}`;
  const serves = !servings || servings.source === 'estimated' ? '' : servings.makes ? ` Makes ${amount} ${plain(servings.makes)}.` : ` Serves ${amount}.`;
  const unnamed = !guessed ? '' : ` Nobody names ${guessed} of the ingredients, so ${guessed === 1 ? 'that is' : 'those are'} my guess.`;
  if (from_creator === all) return `${all === 1 ? 'The amount is' : `All ${all} amounts are`} from the creator.${unnamed}${serves}`;
  const is = (n: number) => (n === 1 ? 'is' : 'are');
  const parts = [
    from_creator && `${from_creator} ${is(from_creator)} from the creator`, from_website && `${from_website} ${is(from_website)} from the website`,
    estimated && `${estimated} ${estimated === 1 ? 'is my guess' : 'are my guesses'}`, unknown && `${unknown} ${is(unknown)} missing`,
  ].filter(Boolean);
  return `Of its ${all} amounts, ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}.${unnamed}${serves}`;
}

/** The place, how many places, or else the title. */
function foundIn({ title, data }: Saved): string | null {
  const places = data?.places ?? [];
  if (places.length === 1) return describe(places[0]!);
  if (!places.length) return title && plain(title);
  const city = sharedCity(places);
  return `${places.length} places${!city ? '' : city.source === 'estimated' ? `, ${GUESS}in ${plain(city.value)}` : ` in ${plain(city.value)}`}`;
}

/** As many lines as fit in one message, and how many were left out. */
function fitted(first: string, lines: string[]): string {
  for (let shown = Math.min(lines.length, MAX_LISTED); ; shown--) {
    const left = lines.length - shown;
    const text = withNote([first, ...lines.slice(0, shown), ...(left ? [`and ${left} more`] : [])]);
    if (byteLength(text) <= MAX_TEXT_BYTES || shown === 0) return text;
  }
}

const withNote = (lines: string[]): string => [...lines, ...(lines.some((line) => line.includes(GUESS)) ? [GUESS_NOTE] : [])].join('\n');

/** The city all of these are in, if there is one. A guess if it's a guess for any of them. */
function sharedCity(places: Place[]): Detail | null {
  const [first, ...rest] = places.map((p) => p.city);
  if (!first || rest.some((city) => city?.value !== first.value)) return null;
  return [first, ...rest].find((city) => city?.source === 'estimated') ?? first;
}

/** "Bao, Soho, probably London". When the place itself is a guess, so is everything after it. */
function describe(place: Place, withCity = true): string {
  const area = place.area_hint && place.area_hint.source !== 'estimated' ? plain(place.area_hint.value) : null; // a guessed area adds nothing
  const town = withCity ? (place.city ?? place.country) : null;
  const guessedTown = place.source !== 'estimated' && town?.source === 'estimated';
  const parts = [plain(place.name), area, town && plain(town.value) !== area ? `${guessedTown ? GUESS : ''}${plain(town.value)}` : null];
  return `${place.source === 'estimated' ? GUESS : ''}${parts.filter(Boolean).join(', ')}`;
}

/**
 * A stranger wrote these words, and Fond is about to repeat them under its own name. So they stay short and on
 * one line, and a web address in them can't be tapped: "evil.com" becomes "evil. com".
 */
function plain(words: string): string {
  const line = words.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202A-\u202E\u2066-\u2069]/gu, ' ').replace(/https?:\/\//gi, '').replace(/(?<=[\p{L}\p{N}])\.(?=[\p{L}\p{N}])/gu, '. ').replace(/\s+/g, ' ');
  return shorten(line, MAX_VALUE);
}

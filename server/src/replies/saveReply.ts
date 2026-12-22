/** The answer to a save: where it was filed, what was found in it, and which of that is a guess. */
import { CATEGORY_LABELS, type Category } from '../lib/categories.ts';
import { byteLength, MAX_TEXT_BYTES } from '../meta/sendMessage.ts';
import type { Source } from '../pipeline/evidence.ts';
import { shorten } from '../pipeline/post.ts';

interface Detail { value: string; source: Source }
export interface Place { name: string; source: Source; city: Detail | null; country: Detail | null; area_hint: Detail | null }

export interface Saved {
  category: Category;
  title: string | null;
  /** Null when the post couldn't be read. Its places are only those we're sure enough of to state. */
  data: { places: Place[] | null } | null;
}

const MAX_LISTED = 8;
const MAX_VALUE = 60;
/** Goes before anything the creator didn't say. */
const GUESS = 'probably ';
const GUESS_NOTE = '"Probably" means that part is my guess.';

export function saveReply({ category, title, data }: Saved): string {
  const { emoji, name } = CATEGORY_LABELS[category];
  if (!data) return `${emoji} Saved, but I couldn't read this post. It's under ${name} for now.`;

  const saved = `${emoji} Saved ${category === 'other' ? 'under' : 'to'} ${name}`;
  const places = data.places ?? [];
  if (places.length > 1) return listed(saved, places);
  if (places[0]) return withNote([`${saved}: ${describe(places[0])}`]);

  const what = title ? `${saved}: ${plain(title)}` : `${saved}.`;
  if (category === 'food_place' || category === 'travel_spot') return `${what}\nI couldn't find a specific place in it.`;
  return category === 'other' && !title ? `${what}\nI couldn't tell what it is.` : what;
}

/** As many places as fit in one message, and how many were left out. */
function listed(saved: string, places: Place[]): string {
  const city = sharedCity(places);
  const where = !city ? '' : city.source === 'estimated' ? `, ${GUESS}in ${plain(city.value)}` : ` in ${plain(city.value)}`;
  for (let shown = Math.min(places.length, MAX_LISTED); ; shown--) {
    const left = places.length - shown;
    const text = withNote([`${saved}: ${places.length} places${where}`, ...places.slice(0, shown).map((p) => `• ${describe(p, !city)}`), ...(left ? [`and ${left} more`] : [])]);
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
  const area = place.area_hint?.source === 'creator' ? plain(place.area_hint.value) : null; // a guessed area adds nothing
  const town = withCity ? (place.city ?? place.country) : null;
  const guessedTown = place.source === 'creator' && town?.source === 'estimated';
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

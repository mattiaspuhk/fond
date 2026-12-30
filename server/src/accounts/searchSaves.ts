/**
 * Finding saves again: by words, category and city, and what there is to pick from before anything is typed.
 * It reads all of one person's saves each time and compares them here. That's at most a few thousand short rows, and
 * it lets accents and languages without spaces work the same way as in evidence.ts.
 */
import { and, eq, not } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { saves } from '../db/schema.ts';
import { CATEGORIES, CATEGORY_LABELS, type Category } from '../lib/categories.ts';
import { cityNames, isInCity, usualCity } from '../lib/cities.ts';
import { NO_EDGES, normalise } from '../pipeline/evidence.ts';
import { isLoose, isLooseLink, listed, pageOf, saveRows, type ListedSave, type SaveRow, type SavesPage } from './savesList.ts';

export interface Search {
  /** Every word has to be in the save, at the start of a word: "nood lon" finds noodles in London. */
  words?: string | undefined;
  category?: Category | undefined;
  city?: string | undefined;
  /** For agents. The app doesn't offer these two. */
  tag?: string | undefined;
  done?: boolean | undefined;
  /** true: only the old saves of which nothing but the link is known. Otherwise those are found by words only. */
  links?: boolean | undefined;
  /** The ID of the last save on the page before. */
  after?: string | undefined;
}

export const searchSaves = async (db: Db, userId: string, search: Search): Promise<SavesPage> => pageOf((await findSaves(db, userId, search)).map((s) => s.save));

/** A save as it's shown, and the row it was made from. */
export interface FoundSave { row: SaveRow; save: ListedSave }

/**
 * Every save this search finds, after the one it goes on from. Saves that carry the words in their name come first,
 * then the rest, each newest first. Those still being read aren't in it.
 */
export async function findSaves(db: Db, userId: string, { words = '', category, city, tag, done, links, after }: Search): Promise<FoundSave[]> {
  const wanted = wordsIn(words);
  if (!wanted.length && words.trim()) return []; // only punctuation or emoji
  const all = (await saveRows(db, eq(saves.userId, userId))).map((row) => {
    const save = listed(row);
    const name = wordsIn([save.title?.value, ...save.places.map((p) => p.name)].join(' '));
    return { row, save, name, inName: holds(name, wanted) };
  });
  const ranked = [...all.filter((s) => s.inName), ...all.filter((s) => !s.inName)];
  // Looked up before anything is left out, so that paging goes on when that save has just been moved or deleted.
  const start = after ? ranked.findIndex((s) => s.save.id === after) + 1 : 0;
  if (after && !start) return [];
  return ranked.slice(start).filter(({ row, save, name, inName }) => isThere(row, save)
    && (links ? save.state === 'link_only' : !isLooseLink(save) || (wanted.length > 0 && !category))
    && (!category || save.category === category)
    && (!city || save.places.some((p) => isInCity(p, city)))
    && (!tag || row.found?.tags.some((t) => normalise(t) === normalise(tag)))
    && (done === undefined || save.done === done)
    && (inName || holds([...name, ...otherWords(row, save)], wanted)));
}

export interface Overview {
  categories: { category: Category; count: number }[];
  /** probably: in how many of these saves the city is only a guess. */
  cities: { name: string; count: number; probably: number }[];
}

/** How many saves there are in each category and city that has any, cities with the most first. */
export async function overview(db: Db, userId: string): Promise<Overview> {
  const all = (await saveRows(db, and(eq(saves.userId, userId), not(isLoose)))).map((row) => ({ row, save: listed(row) })).filter(({ row, save }) => isThere(row, save)).map(({ save }) => save);
  const cities = new Map<string, { usual: string; said: Map<string, string>; count: number; probably: number }>();
  for (const save of all) {
    const here = new Map<string, boolean>();
    for (const place of save.places) {
      const usual = usualCity(place);
      if (!place.city || !usual) continue;
      const key = normalise(usual);
      const city = cities.get(key) ?? { usual, said: new Map(), count: 0, probably: 0 };
      const said = normalise(place.city.value);
      if (!city.said.has(said)) city.said.set(said, place.city.value);
      cities.set(key, city);
      here.set(key, place.city.source === 'estimated' && !place.confirmed && (here.get(key) ?? true));
    }
    for (const [key, isGuess] of here) {
      const city = cities.get(key)!;
      city.count += 1;
      if (isGuess) city.probably += 1;
    }
  }
  return {
    categories: CATEGORIES.map((category) => ({ category, count: all.filter((s) => s.category === category).length })).filter((c) => c.count),
    // By the name it has in the saves, and by its usual one when they say different ones.
    cities: [...cities.values()].map(({ usual, said, count, probably }) => ({ name: said.size === 1 ? [...said.values()][0]! : usual, count, probably })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

const isThere = (row: SaveRow, save: ListedSave): boolean => !row.save.deletedAt && save.state !== 'reading';

/** Never data.possible: those places aren't sure enough to show, so finding a save by one would make no sense. */
const otherWords = (row: SaveRow, save: ListedSave): string[] => wordsIn([
  isLooseLink(save) ? undefined : CATEGORY_LABELS[save.category].name, save.author, save.website?.site, ...save.places.flatMap((p) => [p.address?.value, p.area?.value, p.city?.value, ...cityNames(p), p.country?.value]),
  ...(save.recipe?.ingredients.map((i) => i.name) ?? []), save.note, row.found?.summary, ...(row.found?.tags ?? []),
].join(' '));

const wordsIn = (text: string): string[] => normalise(text).replaceAll("'", '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

const holds = (words: string[], wanted: string[]): boolean => wanted.every((want) => {
  // "viewpoints" also finds "viewpoint". The other way round works anyway.
  const starts = /^[a-z]{4,}s$/.test(want) ? want.slice(0, -1) : want;
  return words.some((word) => word.startsWith(starts) || (NO_EDGES.test(want) && word.includes(want)));
});

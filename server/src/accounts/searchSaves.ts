/**
 * Finding saves again: by words, category and city, and what there is to pick from before anything is typed.
 * It reads all of one person's saves each time and compares them here. That's at most a few thousand short rows, and
 * it lets accents and languages without spaces work the same way as in evidence.ts.
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { saves } from '../db/schema.ts';
import { CATEGORIES, CATEGORY_LABELS, type Category } from '../lib/categories.ts';
import { NO_EDGES, normalise } from '../pipeline/evidence.ts';
import { listed, pageOf, saveRows, type ListedSave, type SaveRow, type SavesPage } from './savesList.ts';

export interface Search {
  /** Every word has to be in the save, at the start of a word: "nood lon" finds noodles in London. */
  words?: string | undefined;
  category?: Category | undefined;
  city?: string | undefined;
  /** The ID of the last save on the page before. */
  after?: string | undefined;
}

/** Saves that carry the words in their name come first, then the rest, each newest first. Those still being read aren't in it. */
export async function searchSaves(db: Db, userId: string, { words = '', category, city, after }: Search): Promise<SavesPage> {
  const wanted = wordsIn(words);
  if (!wanted.length && words.trim()) return { saves: [] }; // only punctuation or emoji
  const all = (await saveRows(db, eq(saves.userId, userId))).map((row) => {
    const save = listed(row);
    const name = wordsIn([save.title?.value, ...save.places.map((p) => p.name)].join(' '));
    return { row, save, name, inName: holds(name, wanted) };
  });
  const ranked = [...all.filter((s) => s.inName), ...all.filter((s) => !s.inName)];
  // Looked up before anything is left out, so that paging goes on when that save has just been moved or deleted.
  const start = after ? ranked.findIndex((s) => s.save.id === after) + 1 : 0;
  if (after && !start) return { saves: [] };
  return pageOf(ranked.slice(start).filter(({ row, save, name, inName }) => isThere(row, save)
    && (!category || save.category === category)
    && (!city || save.places.some((p) => p.city && normalise(p.city.value) === normalise(city)))
    && (inName || holds([...name, ...otherWords(row, save)], wanted))).map((s) => s.save));
}

export interface Overview {
  categories: { category: Category; count: number }[];
  /** probably: in how many of these saves the city is only a guess. */
  cities: { name: string; count: number; probably: number }[];
}

/** How many saves there are in each category and city that has any, cities with the most first. */
export async function overview(db: Db, userId: string): Promise<Overview> {
  const all = (await saveRows(db, eq(saves.userId, userId))).map((row) => ({ row, save: listed(row) })).filter(({ row, save }) => isThere(row, save)).map(({ save }) => save);
  const cities = new Map<string, Overview['cities'][number]>();
  for (const save of all) {
    const here = new Map<string, { name: string; isGuess: boolean }>();
    for (const { city, confirmed } of save.places) {
      if (!city) continue;
      const key = normalise(city.value);
      const isGuess = city.source === 'estimated' && !confirmed && (here.get(key)?.isGuess ?? true);
      here.set(key, { name: here.get(key)?.name ?? city.value, isGuess });
    }
    for (const [key, { name, isGuess }] of here) {
      const city = cities.get(key) ?? { name, count: 0, probably: 0 };
      cities.set(key, { ...city, count: city.count + 1, probably: city.probably + (isGuess ? 1 : 0) });
    }
  }
  return {
    categories: CATEGORIES.map((category) => ({ category, count: all.filter((s) => s.category === category).length })).filter((c) => c.count),
    cities: [...cities.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

const isThere = (row: SaveRow, save: ListedSave): boolean => !row.save.deletedAt && save.state !== 'reading';

/** Never data.possible: those places aren't sure enough to show, so finding a save by one would make no sense. */
const otherWords = (row: SaveRow, save: ListedSave): string[] => wordsIn([
  CATEGORY_LABELS[save.category].name, ...save.places.flatMap((p) => [p.area?.value, p.city?.value, p.country?.value]),
  save.note, row.found?.summary, ...(row.found?.tags ?? []),
].join(' '));

const wordsIn = (text: string): string[] => normalise(text).replaceAll("'", '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

const holds = (words: string[], wanted: string[]): boolean => wanted.every((want) => {
  // "viewpoints" also finds "viewpoint". The other way round works anyway.
  const starts = /^[a-z]{4,}s$/.test(want) ? want.slice(0, -1) : want;
  return words.some((word) => word.startsWith(starts) || (NO_EDGES.test(want) && word.includes(want)));
});

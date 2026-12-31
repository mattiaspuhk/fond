/**
 * Finding saves again: by words, category and city, and what there is to pick from before anything is typed.
 * It reads one person's saves each time and compares them here. That's at most a few thousand short rows, and it lets
 * accents and languages without spaces work the same way as in evidence.ts. Old saves with only a link can be many
 * times more, so Postgres leaves out those that can't match. While we compare, nobody else gets an answer.
 */
import { and, desc, eq, inArray, not, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, posts, saves } from '../db/schema.ts';
import { CATEGORIES, CATEGORY_LABELS, type Category } from '../lib/categories.ts';
import { cityNames, isInCity, usualCity } from '../lib/cities.ts';
import { NO_EDGES, normalise } from '../pipeline/evidence.ts';
import { isLoose, isLooseLink, listed, pageOf, saveRows, type ListedSave, type SaveRow, type SavesPage } from './savesList.ts';

/** Of the old saves that can match, the newest. Comparing this many takes a tenth of a second. What Fond has read is always compared. */
const MOST_LINKS = 20_000;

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

export const searchSaves = async (db: Db, userId: string, search: Search): Promise<SavesPage> => pageOf((await findSaves(db, userId, search)).found.map((s) => s.save));

/** A save as it's shown, and the row it was made from. */
export interface FoundSave { row: SaveRow; save: ListedSave }

/**
 * Every save this search finds, after the one it goes on from. Saves that carry the words in their name come first,
 * then the rest, each newest first. Those still being read aren't in it. isCut: there were more old saves with only a
 * link than we compare, so an older one can be missing.
 */
export async function findSaves(db: Db, userId: string, { words = '', category, city, tag, done, links, after }: Search): Promise<{ found: FoundSave[]; isCut: boolean }> {
  const wanted = wordsIn(words);
  if (!wanted.length && words.trim()) return { found: [], isCut: false }; // only punctuation or emoji
  // The save to go on after is always read, also when it has been changed since.
  const last = after ? sql`${saves.id}::text = ${after}` : undefined; // an agent can send anything
  // Without words they are in the order of their dates, so what comes before it isn't read at all.
  const further = after && !wanted.length ? sql`(${saves.savedAt}, ${saves.id}) <= (select s.saved_at, s.id from ${saves} s where s.id::text = ${after} and s.user_id = ${userId})` : undefined;
  const newestLinks = db.select({ id: saves.id }).from(saves).innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    .where(and(eq(saves.userId, userId), isLoose, wanted.length ? mayHold(wanted) : undefined, further)).orderBy(desc(saves.savedAt), desc(saves.id)).limit(MOST_LINKS + 1);
  const linksToo = links || (wanted.length > 0 && !category) ? inArray(saves.id, newestLinks) : undefined;
  const all = (await saveRows(db, and(eq(saves.userId, userId), or(not(isLoose), last, linksToo), further))).map((row) => {
    const save = listed(row);
    const name = wordsIn([save.title?.value, ...save.places.map((p) => p.name)].join(' '));
    return { row, save, name, inName: holds(name, wanted) };
  });
  const ranked = [...all.filter((s) => s.inName), ...all.filter((s) => !s.inName)];
  // Looked up before anything is left out, so that paging goes on when that save has just been moved or deleted.
  const start = after ? ranked.findIndex((s) => s.save.id === after) + 1 : 0;
  if (after && !start) return { found: [], isCut: false };
  const isCut = all.filter(({ save }) => isLooseLink(save) && save.id !== after).length > MOST_LINKS;
  const found = ranked.slice(start).filter(({ row, save, name, inName }) => isThere(row, save)
    && (links ? save.state === 'link_only' : !isLooseLink(save) || (wanted.length > 0 && !category))
    && (!category || save.category === category)
    && (!city || save.places.some((p) => isInCity(p, city)))
    && (!tag || row.found?.tags.some((t) => normalise(t) === normalise(tag)))
    && (done === undefined || save.done === done)
    && (inName || holds([...name, ...otherWords(row, save)], wanted)));
  return { found, isCut };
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
  ...(save.recipe?.ingredients.map((i) => i.name) ?? []), save.note, save.line, save.about, ...save.tips.map((t) => t.text), row.found?.summary, ...(row.found?.tags ?? []),
].join(' '));

/** Whether an old save's author or note can hold these words. A note in other letters than plain ones is always compared here. */
const mayHold = (wanted: string[]): SQL => sql`(${saves.note} ~ '[^ -&(-~]' or ${and(...wanted.slice(0, 5).map((want) =>
  sql`lower(concat_ws(' ', ${posts.authorHandle}, ${saves.authorHandle}, ${saves.note})) like ${`%${startOf(want)}%`}`))})`;

const wordsIn = (text: string): string[] => normalise(text).replaceAll("'", '').match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];

/** "viewpoints" also finds "viewpoint". The other way round works anyway. */
const startOf = (want: string): string => (/^[a-z]{4,}s$/.test(want) ? want.slice(0, -1) : want);

const holds = (words: string[], wanted: string[]): boolean => wanted.every((want) => {
  const starts = startOf(want);
  return words.some((word) => word.startsWith(starts) || (NO_EDGES.test(want) && word.includes(want)));
});

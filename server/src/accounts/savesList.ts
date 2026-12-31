/** What the app shows of someone's saves, newest first. */
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, placeCorrections, posts, saves } from '../db/schema.ts';
import { effectiveCategory, type Category } from '../lib/categories.ts';
import type { Source } from '../pipeline/evidence.ts';
import type { PostData } from '../pipeline/postExtractor.ts';
import type { Recipe } from '../pipeline/recipes.ts';
import { corrected, type Correction } from './corrections.ts';

export const PAGE_SIZE = 50;

/** user: they said so themselves, in the app. */
export interface Detail { value: string; source: Source | 'user' }
export interface ListedPlace {
  name: string;
  source: Detail['source'];
  confirmed?: true | undefined;
  area?: Detail | undefined;
  city?: Detail | undefined;
  country?: Detail | undefined;
  /** What a change goes by. Left out when that's just the name. */
  found_name?: string | undefined;
  apple_place_id?: string | undefined;
}
export interface ListedRecipe {
  /** makes: what is counted when it isn't people, such as "cookies". */
  servings?: { value: number; up_to?: number | undefined; makes?: string | undefined; source: Source } | undefined;
  minutes?: { value: number; source: Source } | undefined;
  ingredients: { name: string; source: Source; part?: string | undefined; amount?: Detail | undefined; preparation?: string | undefined; optional: boolean }[];
  steps: Detail[];
  /** The creator's own page, when something came from it. */
  website_url?: string | undefined;
}
export interface ListedSave {
  id: string;
  savedAt: Date;
  category: Category;
  title?: Detail | undefined;
  /** Only those we're sure enough of to state. data.possible stays on the server. */
  places: ListedPlace[];
  /** Left out when Fond didn't look for one. Its ingredients are [] when it did, and there is none. */
  recipe?: ListedRecipe | undefined;
  /** reading: something may still be added. unreadable: nothing could be read, for now. */
  state: 'reading' | 'read' | 'unreadable';
  /** Only while reading, when it has stopped for today because the day's limit is reached. When it goes on. */
  pausedUntil?: Date | undefined;
  /** The post on Instagram. Missing after a collection save, which doesn't say. */
  url?: string | undefined;
  note?: string | undefined;
  /** "Been there", or "Cooked it". */
  done: boolean;
}

/** The page after `after`, which is the ID of the last save on the page before. */
export async function listSaves(db: Db, userId: string, after?: string): Promise<SavesPage> {
  const rows = await saveRows(db, and(eq(saves.userId, userId), isNull(saves.deletedAt),
    after ? sql`(${saves.savedAt}, ${saves.id}) < (select s.saved_at, s.id from ${saves} s where s.id = ${after} and s.user_id = ${userId})` : undefined)).limit(PAGE_SIZE + 1);
  return pageOf(rows.map(listed));
}

export interface SavesPage { saves: ListedSave[]; next?: string | undefined }

/** The first page of these. */
export const pageOf = (all: ListedSave[]): SavesPage => ({ saves: all.slice(0, PAGE_SIZE), next: nextAfter(all, PAGE_SIZE) });
/** What to go on after when there are more than fit on a page. */
export const nextAfter = (all: ListedSave[], size: number): string | undefined => (all.length > size ? all[size - 1]!.id : undefined);

/** Saves with what was found in their posts, newest first. */
export function saveRows(db: Db, which: SQL | undefined) {
  const gaveUp = sql<boolean>`exists (select 1 from ${extractions} e where e.post_id = ${posts.id} and e.status = 'failed')`;
  const { foundName, name, city, applePlaceId, saveId, createdAt } = placeCorrections;
  const corrections = sql<Correction[]>`(select coalesce(json_agg(json_build_object('foundName', ${foundName}, 'name', ${name}, 'city', ${city}, 'applePlaceId', ${applePlaceId}) order by ${createdAt}), '[]') from ${placeCorrections} where ${saveId} = ${saves.id})`;
  const { status, category, title, summary, tags, data } = extractions;
  return db.select({ save: saves, url: posts.url, waitsUntil: posts.waitsUntil, platform: posts.platform, author: posts.authorHandle, found: { status, category, title, summary, tags, data }, gaveUp, corrections }).from(saves)
    .innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    .where(which).orderBy(desc(saves.savedAt), desc(saves.id));
}
export type SaveRow = Awaited<ReturnType<typeof saveRows>>[number];

export function listed({ save, url, waitsUntil, found, gaveUp, corrections }: SaveRow): ListedSave {
  const data = found?.data as PostData | null | undefined;
  const isReading = found?.status === 'pending' || (!found && !gaveUp);
  return {
    id: save.id, savedAt: save.savedAt, url: url ?? undefined, category: effectiveCategory(save.category, found?.category),
    title: found?.title ? { value: found.title, source: data?.sources.title ?? 'estimated' } : undefined,
    places: corrected((data?.places ?? []).map(({ name, source, area_hint, city, country }) => ({ name, source, confirmed: (source === 'estimated' && name === save.confirmedPlace) || undefined, area: detail(area_hint), city: detail(city), country: detail(country) })), corrections),
    recipe: data?.recipe && listedRecipe(data.recipe),
    note: save.note ?? undefined, done: save.doneAt !== null,
    state: isReading ? 'reading' : data ? 'read' : 'unreadable',
    pausedUntil: isReading && waitsUntil && waitsUntil > new Date() ? waitsUntil : undefined,
  };
}

/** Without the quotes, which only show where an amount came from. */
const listedRecipe = ({ servings, total_minutes, ingredients, steps, website_url }: Recipe): ListedRecipe => ({
  servings: servings ? { value: servings.value, up_to: servings.value_max ?? undefined, makes: servings.makes ?? undefined, source: servings.source } : undefined,
  minutes: total_minutes ? { value: total_minutes.value, source: total_minutes.source } : undefined,
  ingredients: ingredients.map(({ name, source, part, amount, preparation, optional }) => ({
    name, source, part: part ?? undefined, amount: amount ? { value: amount.text, source: amount.source } : undefined, preparation: preparation ?? undefined, optional,
  })),
  steps: steps.map(({ text, source }) => ({ value: text, source })),
  website_url: website_url ?? undefined,
});

const detail = (d: Detail | null): Detail | undefined => (d ? { value: d.value, source: d.source } : undefined);

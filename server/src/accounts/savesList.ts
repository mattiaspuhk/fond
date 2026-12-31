/** What the app shows of someone's saves, newest first. */
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { extractions, placeCorrections, posts, saves } from '../db/schema.ts';
import { effectiveCategory, type Category } from '../lib/categories.ts';
import type { Source } from '../pipeline/evidence.ts';
import type { PostData } from '../pipeline/postExtractor.ts';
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
  /** The name Fond found. Only there when the person put something right. */
  found_name?: string | undefined;
  apple_place_id?: string | undefined;
}
export interface ListedSave {
  id: string;
  savedAt: Date;
  category: Category;
  title?: Detail | undefined;
  /** Only those we're sure enough of to state. data.possible stays on the server. */
  places: ListedPlace[];
  /** reading: something may still be added. unreadable: nothing could be read, for now. */
  state: 'reading' | 'read' | 'unreadable';
  /** The post on Instagram. Missing after a collection save, which doesn't say. */
  url?: string | undefined;
  note?: string | undefined;
  /** "Been there". */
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
  return db.select({ save: saves, url: posts.url, platform: posts.platform, author: posts.authorHandle, found: { status, category, title, summary, tags, data }, gaveUp, corrections }).from(saves)
    .innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    .where(which).orderBy(desc(saves.savedAt), desc(saves.id));
}
export type SaveRow = Awaited<ReturnType<typeof saveRows>>[number];

export function listed({ save, url, found, gaveUp, corrections }: SaveRow): ListedSave {
  const data = found?.data as PostData | null | undefined;
  return {
    id: save.id, savedAt: save.savedAt, url: url ?? undefined, category: effectiveCategory(save.category, found?.category),
    title: found?.title ? { value: found.title, source: data?.sources.title ?? 'estimated' } : undefined,
    places: corrected((data?.places ?? []).map(({ name, source, area_hint, city, country }) => ({ name, source, confirmed: (source === 'estimated' && name === save.confirmedPlace) || undefined, area: detail(area_hint), city: detail(city), country: detail(country) })), corrections),
    note: save.note ?? undefined, done: save.doneAt !== null,
    state: found?.status === 'pending' || (!found && !gaveUp) ? 'reading' : data ? 'read' : 'unreadable',
  };
}

const detail = (d: Detail | null): Detail | undefined => (d ? { value: d.value, source: d.source } : undefined);

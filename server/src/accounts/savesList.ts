/** What the app shows of someone's saves, newest first. */
import { and, count, desc, eq, isNull, not, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { creatorAccounts, creatorPosts, extractions, placeCorrections, posts, saves } from '../db/schema.ts';
import { effectiveCategory, type Category } from '../lib/categories.ts';
import type { TipKind } from '../pipeline/details.ts';
import type { Source } from '../pipeline/evidence.ts';
import type { PostData } from '../pipeline/postExtractor.ts';
import type { Recipe } from '../pipeline/recipes.ts';
import { siteOf } from '../pipeline/webPage.ts';
import { corrected, type Correction } from './corrections.ts';

export const PAGE_SIZE = 50;

/** user: they said so themselves, in the app. */
export interface Detail { value: string; source: Source | 'user' }
export interface ListedPlace {
  name: string;
  source: Detail['source'];
  confirmed?: true | undefined;
  /** Street and number. */
  address?: Detail | undefined;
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
export interface ListedTip { kind: TipKind; text: string; source: Source; place?: string | undefined }
export interface ListedSave {
  id: string;
  savedAt: Date;
  category: Category;
  title?: Detail | undefined;
  /** Why it's worth coming back to, for its card. */
  line?: string | undefined;
  /** What it is, in a few sentences. Both are in Fond's words, and say only what the post says. */
  about?: string | undefined;
  /** What to order, when to go and so on, as the post says. place: which one it's about when there are several, by the name it was found by. */
  tips: ListedTip[];
  /** Only those we're sure enough of to state. data.possible stays on the server. */
  places: ListedPlace[];
  /** Left out when Fond didn't look for one. Its ingredients are [] when it did, and there is none. */
  recipe?: ListedRecipe | undefined;
  /**
   * reading: something may still be added. unreadable: nothing could be read, for now. link_only: an old save from
   * Instagram's export. There is nothing to read, because Fond never opens Instagram's links.
   */
  state: 'reading' | 'read' | 'unreadable' | 'link_only';
  /** Only while reading, when it has stopped for today because the day's limit is reached. When it goes on. */
  pausedUntil?: Date | undefined;
  /** The post on Instagram, or the page. Missing after a collection save, which doesn't say. */
  url?: string | undefined;
  /** Who made the post, when that's known. */
  author?: string | undefined;
  /** Only for a web page: its site, such as "example.com", and the address of its picture. */
  website?: { site: string; image?: string | undefined } | undefined;
  note?: string | undefined;
  /** "Been there", or "Cooked it". */
  done: boolean;
}

/**
 * The page after `after`, which is the ID of the last save on the page before. Old saves of which nothing but the link
 * is known would bury the rest, so they are a list of their own: `only` asks for that one.
 */
export async function listSaves(db: Db, userId: string, { after, only }: { after?: string | undefined; only?: 'links' | undefined } = {}): Promise<SavesPage> {
  const theirs = and(eq(saves.userId, userId), isNull(saves.deletedAt));
  const rows = await saveRows(db, and(theirs, only === 'links' ? isLoose : not(isLoose),
    after ? sql`(${saves.savedAt}, ${saves.id}) < (select s.saved_at, s.id from ${saves} s where s.id = ${after} and s.user_id = ${userId})` : undefined)).limit(PAGE_SIZE + 1);
  const page = pageOf(rows.map(listed));
  if (after) return page;
  return { ...page, link_count: await countLinks(db, userId) };
}

/** How many old saves there are of which nothing but the link is known. */
export async function countLinks(db: Db, userId: string): Promise<number> {
  const [loose] = await db.select({ n: count() }).from(saves).innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true))).where(and(eq(saves.userId, userId), isNull(saves.deletedAt), isLoose));
  return loose!.n;
}

/** link_count: how many saves are only a link. Only on the first page. */
export interface SavesPage { saves: ListedSave[]; next?: string | undefined; link_count?: number | undefined }

const gaveUp = sql<boolean>`exists (select 1 from ${extractions} e where e.post_id = ${posts.id} and e.status = 'failed')`;
const isPaused = sql<boolean>`(${extractions.data} is null and ${posts.waitsUntil} > now())`;
const isReading = sql<boolean>`(${extractions.id} is null and (${posts.caption} is not null or ${posts.mediaUrl} is not null) and not ${gaveUp})`;
const isLinkOnly = sql<boolean>`(${saves.source} = 'import' and ${extractions.data} is null and not ${isReading} and ${isPaused} is not true)`;
/** Someone who moves one to a category wants to see it there. */
export const isLoose = sql<boolean>`(${isLinkOnly} and coalesce(${saves.category}, 'other') = 'other')`;
/** The same, for a save that was read already. */
export const isLooseLink = (save: ListedSave): boolean => save.state === 'link_only' && save.category === 'other';

/** The first page of these. */
export const pageOf = (all: ListedSave[]): SavesPage => ({ saves: all.slice(0, PAGE_SIZE), next: nextAfter(all, PAGE_SIZE) });
/** What to go on after when there are more than fit on a page. */
export const nextAfter = (all: ListedSave[], size: number): string | undefined => (all.length > size ? all[size - 1]!.id : undefined);

/** Saves with what was found in their posts, newest first. */
export function saveRows(db: Db, which: SQL | undefined) {
  const { foundName, name, city, applePlaceId, saveId, createdAt } = placeCorrections;
  const corrections = sql<Correction[]>`(select coalesce(json_agg(json_build_object('foundName', ${foundName}, 'name', ${name}, 'city', ${city}, 'applePlaceId', ${applePlaceId}) order by ${createdAt}), '[]') from ${placeCorrections} where ${saveId} = ${saves.id})`;
  const { status, category, title, summary, tags, data } = extractions;
  return db.select({ save: saves, url: sql<string | null>`coalesce(${posts.url}, ${creatorPosts.url})`, waitsUntil: posts.waitsUntil, platform: posts.platform, author: sql<string | null>`coalesce(${posts.authorHandle}, ${creatorAccounts.username}, ${saves.authorHandle})`, found: { status, category, title, summary, tags, data }, gaveUp, isLinkOnly, corrections }).from(saves)
    .innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    // Once the creator has connected, a post from a collection save has a link and a name after all.
    .leftJoin(creatorPosts, eq(creatorPosts.postId, posts.id)).leftJoin(creatorAccounts, eq(creatorAccounts.id, creatorPosts.creatorAccountId))
    .where(which).orderBy(desc(saves.savedAt), desc(saves.id));
}
export type SaveRow = Awaited<ReturnType<typeof saveRows>>[number];

export function listed({ save, url, waitsUntil, platform, author, found, gaveUp, isLinkOnly, corrections }: SaveRow): ListedSave {
  const data = found?.data as PostData | null | undefined;
  const pausedUntil = waitsUntil && waitsUntil > new Date() ? waitsUntil : undefined;
  // Also while a new try is paused, when the one before found nothing.
  const isReading = found?.status === 'pending' || (!found && !gaveUp) || (!data && pausedUntil !== undefined);
  // They said yes to a name. When there are two of that name, nobody knows which one they meant.
  const places = data?.places ?? [];
  const isConfirmed = places.filter((p) => p.name === save.confirmedPlace).length === 1;
  return {
    id: save.id, savedAt: save.savedAt, url: url ?? undefined, category: effectiveCategory(save.category, found?.category),
    title: found?.title ? { value: found.title, source: data?.sources.title ?? 'estimated' } : undefined,
    places: corrected(places.map(({ name, source, address, area_hint, city, country }) => ({ name, source, confirmed: (isConfirmed && source === 'estimated' && name === save.confirmedPlace) || undefined, address: detail(address ?? null), area: detail(area_hint), city: detail(city), country: detail(country) })), corrections),
    // Posts without words have only the summary, and so do those read before Fond wrote the rest down.
    line: data?.details?.line ?? data?.details?.tips[0]?.text ?? found?.summary ?? undefined, about: data?.details?.about ?? found?.summary ?? undefined,
    tips: (data?.details?.tips ?? []).map(({ kind, text, source, place }) => ({ kind, text, source, place: place ?? undefined })),
    recipe: data?.recipe && listedRecipe(data.recipe),
    note: save.note ?? undefined, done: save.doneAt !== null,
    author: author ?? undefined, website: platform === 'web' && url ? { site: siteOf(data?.page?.url ?? url), image: data?.page?.image ?? undefined } : undefined,
    state: isLinkOnly ? 'link_only' : isReading ? 'reading' : data ? 'read' : 'unreadable',
    pausedUntil: isReading ? pausedUntil : undefined,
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

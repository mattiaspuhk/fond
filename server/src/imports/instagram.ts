/**
 * Reads saved_posts.json from Instagram's export. Pure: nothing is asked of Instagram, and no link is opened.
 *
 * Meta doesn't describe the file. These two layouts come from open-source readers of real exports, checked 30 December 2026:
 *   - older:   { saved_saved_media: [{ title: <creator>, string_map_data: { "Saved on": { href, timestamp } } }] }
 *   - current: [{ timestamp, label_values: [{ label: "URL", value, href }, …, { title: "Owner", dict: [{ dict: [{ label: "Username", value }] }] }] }]
 * Labels are in the language of the account, so a link is known by its shape and never by its label. Anything else is
 * refused. The current layout also holds captions, which are not read: only the link, the creator's name and the date are.
 */
import { isTooDeep } from '../lib/json.ts';
import { identifyLink, type PostLink } from '../lib/postKeys.ts';

export interface ExportedSave {
  url: string;
  savedAt: string;
  author: string | null;
}

export interface ReadExport { saves: ExportedSave[]; skipped: number }

/** collections: it's the list of collections, which doesn't say when a post was saved. */
export type NotAnExport = 'unknown_file' | 'collections_file' | 'too_many_posts';

/** More than anyone saves by hand. Saving and searching them takes everybody's time. */
export const MAX_POSTS = 50_000;
/** Longer than any link to a post, and more of them than one entry has. */
const MAX_LINK = 2000;
const MAX_FIELDS = 100;

/** Call it through src/apart/apart.ts: the file can be anything. */
export function readExport(file: string): ReadExport | NotAnExport {
  if (isTooDeep(file)) return 'unknown_file';
  let json: unknown;
  try {
    json = JSON.parse(file.replace(/^\uFEFF/, ''));
  } catch {
    return 'unknown_file';
  }
  if (isObject(json) && (Array.isArray(json.saved_saved_collections) || Array.isArray(json.saved_collections))) return 'collections_file';
  const [entries, read] = isObject(json) ? [json.saved_saved_media, olderEntry] : [json, currentEntry];
  if (!Array.isArray(entries)) return 'unknown_file';
  if (entries.length > MAX_POSTS) return 'too_many_posts';
  if (read === currentEntry && entries.some(isCollection)) return 'collections_file';

  const found = entries.map((entry) => (isObject(entry) ? read(entry) : null));
  // One odd entry is skipped, but a file full of them is another kind of file.
  if (found.filter((f) => f === null).length * 2 > entries.length) return 'unknown_file';
  const saves = new Map<string, ExportedSave>();
  let skipped = 0;
  for (const entry of found) {
    if (!entry || entry === 'not_a_post') skipped++;
    else if (!saves.has(entry.key)) saves.set(entry.key, entry.save);
  }
  return { saves: [...saves.values()], skipped };
}

type Entry = Record<string, unknown>;
/** Null for an entry that isn't laid out as we know it. */
type Found = { key: string; save: ExportedSave } | 'not_a_post' | null;

function olderEntry({ title, string_map_data: map, string_list_data: list }: Entry): Found {
  const values = (isObject(map) ? Object.values(map) : Array.isArray(list) ? list : null)?.slice(0, MAX_FIELDS);
  if (!values?.every(isObject)) return null;
  const [linked] = (values as Entry[]).filter((v) => typeof v.href === 'string');
  if (!linked) return null;
  return found(linked.href, linked.timestamp ?? (values as Entry[]).find((v) => v.timestamp !== undefined)?.timestamp, title);
}

function currentEntry({ timestamp, label_values: all }: Entry): Found {
  const fields = Array.isArray(all) ? all.slice(0, MAX_FIELDS) : null;
  if (!fields?.every(isObject) || timestamp === undefined) return null;
  const links = fields.flatMap((f) => [f.href, f.value]).filter((v) => typeof v === 'string' && /^https?:\/\//.test(v));
  const post = links.find((v) => postAt(v)) ?? links[0];
  return post === undefined ? 'not_a_post' : found(post, timestamp, ownerIn(fields));
}

/** The groups are the owner and the hashtags. Only the owner has a link, a name and a username, in that order in every language. */
function ownerIn(fields: Entry[]): unknown {
  for (const { dict } of fields) {
    for (const group of Array.isArray(dict) ? dict : []) {
      const inside = isObject(group) && Array.isArray(group.dict) ? group.dict.filter(isObject) : [];
      const named = inside.find((f) => f.label === 'Username') ?? (inside.length === 3 ? inside[2] : undefined);
      if (named) return named.value;
    }
  }
  return null;
}

/** A collection holds its posts in a group, each with a link of its own. */
const isCollection = (entry: unknown): boolean =>
  isObject(entry) && Array.isArray(entry.label_values) && entry.label_values.some((field) => isObject(field) && Array.isArray(field.dict)
    && field.dict.some((item) => isObject(item) && Array.isArray(item.dict) && item.dict.some((f) => isObject(f) && postAt(f.href ?? f.value))));

function found(link: unknown, timestamp: unknown, author: unknown): Found {
  const savedAt = dateOf(timestamp);
  if (!savedAt) return null;
  const post = postAt(link);
  return post ? { key: post.key, save: { url: post.url, savedAt: savedAt.toISOString(), author: usernameIn(author) } } : 'not_a_post';
}

function postAt(link: unknown): PostLink | null {
  const post = typeof link === 'string' && link.length <= MAX_LINK && /^https?:\/\/[^/]*instagr/i.test(link) ? identifyLink(link) : null;
  return post?.platform === 'instagram' && post.shortcode && post.shortcode.length <= 100 ? post : null;
}

/** Seconds, and in some exports text or milliseconds. Null for a time when there was no Instagram yet, or one still to come. */
function dateOf(value: unknown): Date | null {
  const number = Number(typeof value === 'string' && value ? value : typeof value === 'number' ? value : NaN);
  const ms = number > 1e11 ? number : number * 1000;
  return ms > Date.UTC(2010, 0) && ms < Date.now() + 86_400_000 ? new Date(ms) : null;
}

/** Instagram writes each byte of a letter as a letter of its own, so é comes as Ã©. A username has no such letters, so whatever does isn't one. */
const usernameIn = (value: unknown): string | null => /^@?([a-z0-9._]{1,30})$/i.exec(typeof value === 'string' ? value.trim() : '')?.[1]?.toLowerCase() ?? null;

const isObject = (v: unknown): v is Entry => typeof v === 'object' && v !== null && !Array.isArray(v);

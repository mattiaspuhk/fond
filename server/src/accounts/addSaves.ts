/** What someone saves in the app itself: a link to a web page, and old Instagram saves from a file. */
import { and, eq, getTableColumns, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { recordSave } from '../db/saves.ts';
import { imports, saves } from '../db/schema.ts';
import { readExport, type NotAnExport } from '../imports/instagram.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { newId } from '../lib/ids.ts';
import { identifyLink, type PostLink } from '../lib/postKeys.ts';
import { findUrls } from '../tiktok/links.ts';
import { listed, saveRows, type ListedSave } from './savesList.ts';

export type LinkRefused =
  /** No web address in it. */
  | 'not_a_link'
  /** There is one way to save from Instagram, the shared collection, and none from TikTok yet. */
  | 'from_instagram' | 'from_tiktok';

/** Takes what a person pasted or a share sheet passes on: a link, or words with one in them. */
export async function saveLink(db: Db, queue: Pick<JobQueue, 'extractPost'>, userId: string, words: string): Promise<{ save: ListedSave; isNew: boolean } | LinkRefused> {
  const link = linkIn(words);
  if (!link) return 'not_a_link';
  if (link.platform !== 'web') return link.platform === 'instagram' ? 'from_instagram' : 'from_tiktok';
  const { key, ...rest } = link;
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const { postId, isNew } = await recordSave(tx, userId, { ...rest, keys: [key], caption: null, mediaUrl: null, payload: null }, new Date(), 'share_sheet');
    await queue.extractPost(postId, tx); // does nothing when the page has been read
    const [row] = await saveRows(tx, and(eq(saves.userId, userId), eq(saves.postId, postId)));
    return { save: listed(row!), isNew };
  });
}

function linkIn(words: string): PostLink | null {
  const text = words.replaceAll('\0', '').trim();
  const [first] = findUrls(text);
  // "example.com/soup", as people type it.
  const typed = !first && /^[^\s/@:]+\.[^\s/@:]{2,}(?:[/?#]\S*)?$/.test(text) ? `https://${text}` : null;
  const link = identifyLink(first ?? typed ?? '');
  return link && new URL(link.url).hostname.includes('.') ? link : null;
}

/** Null when it isn't theirs. */
export async function oneSave(db: Db, userId: string, saveId: string): Promise<ListedSave | null> {
  const [row] = await saveRows(db, and(eq(saves.id, saveId), eq(saves.userId, userId), isNull(saves.deletedAt)));
  return row ? listed(row) : null;
}

/** Without the links, which can be thousands. */
export const { links: _links, ...importColumns } = getTableColumns(imports);
export type Import = Omit<typeof imports.$inferSelect, 'links'>;

/** Reads the file at once, so that a wrong one is refused at once. The worker does the saving. */
export async function startImport(db: Db, queue: Pick<JobQueue, 'runImport'>, userId: string, file: string): Promise<Import | NotAnExport> {
  const read = readExport(file);
  if (typeof read === 'string') return read;
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const [made] = await tx.insert(imports).values({ id: newId(), userId, status: 'saving', links: read.saves, total: read.saves.length, skipped: read.skipped }).returning();
    await queue.runImport(made!.id, tx);
    return made!;
  });
}

/** Null when it isn't theirs. */
export async function importOf(db: Db, userId: string, id: string): Promise<Import | null> {
  const [found] = await db.select(importColumns).from(imports).where(and(eq(imports.id, id), eq(imports.userId, userId)));
  return found ?? null;
}

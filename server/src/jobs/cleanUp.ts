/** Once a day: what we said we'd forget. */
import { and, eq, isNotNull, lt, ne, or, sql } from 'drizzle-orm';
import { letGoOfPosts, unsavedPosts } from '../accounts/deletePerson.ts';
import type { Db } from '../db/client.ts';
import { deletions, webhookEvents } from '../db/schema.ts';
import { forgetOldConnections } from '../oauth/connections.ts';

/** The privacy page promises this. */
export const KEEP_MESSAGES_DAYS = 30;
/** Meta sends a delivery again for up to 36 hours when we didn't answer. */
export const KEEP_SENDER_HASH_DAYS = 2;

export async function cleanUp(db: Db, now = new Date()): Promise<void> {
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86_400_000);
  // From before these were only counted.
  await db.delete(webhookEvents).where(eq(webhookEvents.signatureValid, false));
  // Emptied, not deleted: the row's ID keeps a delivery from being copied twice. One that is still to be handled is
  // left alone, because the sweeper picks it up within minutes.
  const handled = or(isNotNull(webhookEvents.processedAt), isNotNull(webhookEvents.processError));
  await db.update(webhookEvents).set({ payload: {}, headers: {}, rawBody: '', senderIds: [] })
    .where(and(lt(webhookEvents.receivedAt, daysAgo(KEEP_MESSAGES_DAYS)), handled, ne(webhookEvents.payload, sql`'{}'::jsonb`)));
  await db.update(deletions).set({ senderHash: null }).where(and(isNotNull(deletions.senderHash), lt(deletions.deletedAt, daysAgo(KEEP_SENDER_HASH_DAYS))));
  await letGoOfPosts(db, await unsavedPosts(db));
  await forgetOldConnections(db, now);
}

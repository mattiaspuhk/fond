/** Once a day: what we said we'd forget, and one more try for what failed. */
import { and, asc, eq, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { letGoOfPosts, unsavedPosts } from '../accounts/deletePerson.ts';
import type { Db } from '../db/client.ts';
import { creatorSessions, deletions, webhookEvents } from '../db/schema.ts';
import { reportError } from '../lib/errors.ts';
import { forgetOldConnections } from '../oauth/connections.ts';
import type { JobQueue } from './queue.ts';

/** The privacy page promises this. */
export const KEEP_MESSAGES_DAYS = 30;
/** How long before that someone hears of messages that still fail. Enough to find the cause and deploy. */
const WARN_DAYS = 7;
/** Meta sends a delivery again for up to 36 hours when we didn't answer. */
export const KEEP_SENDER_HASH_DAYS = 2;

const daysFrom = (from: Date, days: number) => new Date(from.getTime() + days * 86_400_000);
/** Deliveries that failed on every try and haven't been emptied. */
const failed = and(eq(webhookEvents.signatureValid, true), isNull(webhookEvents.processedAt), isNotNull(webhookEvents.processError), ne(webhookEvents.payload, sql`'{}'::jsonb`));

export async function cleanUp(db: Db, now = new Date()): Promise<void> {
  const daysAgo = (days: number) => daysFrom(now, -days);
  // From before these were only counted.
  await db.delete(webhookEvents).where(eq(webhookEvents.signatureValid, false));
  // Emptied, not deleted: the row's ID keeps a delivery from being copied twice. One that is still to be handled is
  // left alone, because the sweeper picks it up within minutes.
  const handled = or(isNotNull(webhookEvents.processedAt), isNotNull(webhookEvents.processError));
  const emptied = await db.update(webhookEvents).set({ payload: {}, headers: {}, rawBody: '', senderIds: [] })
    .where(and(lt(webhookEvents.receivedAt, daysAgo(KEEP_MESSAGES_DAYS)), handled, ne(webhookEvents.payload, sql`'{}'::jsonb`)))
    .returning({ handledAt: webhookEvents.processedAt });
  const lost = emptied.filter((event) => !event.handledAt).length;
  if (lost) reportError(new Error('Emptied messages that never got handled'), { count: lost });
  await db.update(deletions).set({ senderHash: null }).where(and(isNotNull(deletions.senderHash), lt(deletions.deletedAt, daysAgo(KEEP_SENDER_HASH_DAYS))));
  await db.delete(creatorSessions).where(lt(creatorSessions.expiresAt, now));
  await letGoOfPosts(db, await unsavedPosts(db));
  await forgetOldConnections(db, now);
}

/**
 * A new day may bring a fix. Handles again what failed on every try before, and says how many are about to be emptied,
 * every day for a week. Run it after cleanUp.
 */
export async function tryFailedAgain(db: Db, queue: Pick<JobQueue, 'processWebhook'>, now = new Date()): Promise<void> {
  const again = await db.select({ id: webhookEvents.id, receivedAt: webhookEvents.receivedAt }).from(webhookEvents).where(failed).orderBy(asc(webhookEvents.receivedAt));
  for (const { id } of again) await queue.processWebhook(id);
  const soon = again.filter((event) => event.receivedAt < daysFrom(now, WARN_DAYS - KEEP_MESSAGES_DAYS));
  if (soon.length) reportError(new Error('Messages that still fail will be emptied soon'), { count: soon.length, firstEmptiedOn: daysFrom(soon[0]!.receivedAt, KEEP_MESSAGES_DAYS).toISOString().slice(0, 10) });
}

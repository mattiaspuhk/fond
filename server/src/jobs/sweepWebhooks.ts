import { and, asc, eq, isNull, lt } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { webhookEvents } from '../db/schema.ts';
import type { JobQueue } from './queue.ts';

/** Picks up deliveries that were stored but never queued, for example because the queue was down. */
export async function sweepWebhooks(db: Db, queue: Pick<JobQueue, 'processWebhook'>, now = new Date()): Promise<number> {
  const missed = await db.select({ id: webhookEvents.id }).from(webhookEvents).where(and(
    eq(webhookEvents.signatureValid, true), isNull(webhookEvents.processedAt), isNull(webhookEvents.processError),
    lt(webhookEvents.receivedAt, new Date(now.getTime() - 60_000)),
  )).orderBy(asc(webhookEvents.receivedAt)).limit(500);
  for (const { id } of missed) await queue.processWebhook(id);
  return missed.length;
}

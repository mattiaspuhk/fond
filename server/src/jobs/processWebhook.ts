import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { recordShare } from '../db/saves.ts';
import { webhookEvents } from '../db/schema.ts';
import { parseDelivery } from '../instagram/shares.ts';
import { reportError } from '../lib/errors.ts';
import { needsExtraction, type Extractor } from './extractPost.ts';
import type { JobQueue } from './queue.ts';

/**
 * Turns one stored delivery into saves. Everything happens in one transaction, so a delivery is
 * either fully handled or not at all, and handling it twice changes nothing.
 */
export async function processWebhook(db: Db, queue: Pick<JobQueue, 'extractPost'>, eventId: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<{ saves: number }> {
  return db.transaction(async (tx) => {
    const [event] = await tx.select().from(webhookEvents).where(eq(webhookEvents.id, eventId)).for('update');
    if (!event || !event.signatureValid || event.processedAt) return { saves: 0 };

    const { shares, unidentified } = parseDelivery(event);
    // The raw delivery is kept, so nothing is lost, but someone should look at it.
    if (unidentified.length) reportError(new Error('Shared post with nothing to identify it by'), { eventId, types: unidentified.join(',') });

    for (const share of shares) {
      const { postId } = await recordShare(tx as unknown as Db, share, 'ig_dm');
      if (await needsExtraction(tx as unknown as Db, postId, extractor)) await queue.extractPost(postId, tx as unknown as Db);
    }
    await tx.update(webhookEvents).set({ processedAt: new Date(), processError: null }).where(eq(webhookEvents.id, eventId));
    return { saves: shares.length };
  });
}

export async function markWebhookFailed(db: Db, eventId: string, error: string): Promise<void> {
  await db.update(webhookEvents).set({ processError: error }).where(and(eq(webhookEvents.id, eventId), isNull(webhookEvents.processedAt)));
}

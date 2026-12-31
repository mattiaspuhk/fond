import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import { takeDelivery } from '../accounts/deletePerson.ts';
import type { Db } from '../db/client.ts';
import { recordShare, upsertUser } from '../db/saves.ts';
import { inboundMessages, saves, users, webhookEvents } from '../db/schema.ts';
import { readMessages, type InboundMessage } from '../instagram/messages.ts';
import { peopleIn } from '../instagram/people.ts';
import { reportError } from '../lib/errors.ts';
import { needsExtraction, type Extractor } from './extractPost.ts';
import type { JobQueue } from './queue.ts';
import { noReplies, type Replies } from './sendReply.ts';

/**
 * Turns one stored delivery into saves, and queues the answers. Everything happens in one transaction, so a
 * delivery is either fully handled or not at all, and handling it twice changes nothing.
 */
export async function processWebhook(
  db: Db, queue: Pick<JobQueue, 'extractPost' | 'sendReply'>, eventId: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>, replies: Pick<Replies, 'mayAnswer'> = noReplies,
): Promise<{ saves: number }> {
  return db.transaction(async (transaction) => {
    const tx = transaction as unknown as Db;
    const event = await takeDelivery(tx, eventId);
    if (!event || !event.signatureValid || event.processedAt) return { saves: 0 };

    const messages = readMessages(event);
    // The raw delivery is kept, so nothing is lost, but someone should look at it.
    const unidentified = messages.flatMap((m) => m.unidentified);
    if (unidentified.length) reportError(new Error('Shared post with nothing to identify it by'), { eventId, types: unidentified.join(',') });

    for (const message of messages) {
      const wantsAnswer = (await isNews(tx, eventId, message)) && replies.mayAnswer(message.senderId);
      let toRead = 0;
      for (const share of message.shares) {
        const { userId, postId } = await recordShare(tx, share, 'ig_dm');
        if (wantsAnswer) await tx.update(saves).set({ replyTo: message.mid }).where(and(eq(saves.userId, userId), eq(saves.postId, postId)));
        if (!(await needsExtraction(tx, postId, extractor))) continue;
        toRead++;
        await queue.extractPost(postId, tx);
      }
      // Otherwise the answer waits until the posts have been read. See queueReplies.
      if (wantsAnswer && toRead === 0) await queue.sendReply(message.mid!, tx);
    }
    await tx.update(webhookEvents).set({ processedAt: new Date(), processError: null, senderIds: peopleIn(event.payload) }).where(eq(webhookEvents.id, eventId));
    return { saves: messages.reduce((n, m) => n + m.shares.length, 0) };
  });
}

/**
 * Notes a message, and turns messages from Fond off or on when that's what it asks. False when there is nothing
 * to answer: Meta sent it before, or it says "stop" again.
 */
async function isNews(tx: Db, eventId: string, { mid, senderId, sentAt, kind }: InboundMessage): Promise<boolean> {
  if (!mid) return false;
  const userId = await upsertUser(tx, senderId);
  const added = await tx.insert(inboundMessages).values({ mid, eventId, userId, kind, sentAt, readAt: new Date() }).onConflictDoNothing().returning({ mid: inboundMessages.mid });
  if (!added.length) return false;
  if (kind === 'opt_out') {
    // Handled late, for example a day after it failed. The "start" that came after it counts.
    const [later] = await tx.select({ mid: inboundMessages.mid }).from(inboundMessages)
      .where(and(eq(inboundMessages.userId, userId), eq(inboundMessages.kind, 'opt_in'), gt(inboundMessages.sentAt, sentAt))).limit(1);
    if (later) return false;
    return (await tx.update(users).set({ dmOptedOutAt: sentAt }).where(and(eq(users.id, userId), isNull(users.dmOptedOutAt))).returning({ id: users.id })).length > 0;
  }
  // An old "start" that arrives late must not undo a newer "stop".
  if (kind === 'opt_in') await tx.update(users).set({ dmOptedOutAt: null }).where(and(eq(users.id, userId), lt(users.dmOptedOutAt, sentAt)));
  return true;
}

export async function markWebhookFailed(db: Db, eventId: string, error: string): Promise<void> {
  await db.update(webhookEvents).set({ processError: error }).where(and(eq(webhookEvents.id, eventId), isNull(webhookEvents.processedAt)));
}

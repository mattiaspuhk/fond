/** Answers one message: a save once its posts have been read, and anything else at once. */
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, notExists, or, sql } from 'drizzle-orm';
import { LINK_CODE_MINUTES, newLinkCode } from '../accounts/accounts.ts';
import type { Db } from '../db/client.ts';
import { extractions, inboundMessages, outboundMessages, posts, saves, users } from '../db/schema.ts';
import { effectiveCategory } from '../lib/categories.ts';
import { reportError } from '../lib/errors.ts';
import { newId } from '../lib/ids.ts';
import { sendText, type Sender, type SendResult } from '../meta/sendMessage.ts';
import { usernameOf } from '../meta/username.ts';
import { CONNECTED, connectWith, HELP, HELP_CONNECT, OPTED_IN, OPTED_OUT, UNSUPPORTED, WELCOME } from '../replies/messages.ts';
import { answerTo, type Saved } from '../replies/saveReply.ts';
import { needsExtraction, type Extractor } from './extractPost.ts';
import type { JobQueue } from './queue.ts';

export interface Replies {
  mayAnswer(senderId: string): boolean;
  send(recipientId: string, text: string): Promise<SendResult>;
  /** Null when there is no app to connect to. */
  app: { linkFor(code: string): string; usernameOf(senderId: string): Promise<string | null> } | null;
}

/** The default: Fond never writes to anyone. */
export const noReplies: Replies = {
  mayAnswer: () => false,
  send: async () => { throw new Error('Replies are off'); },
  app: null,
};

export const repliesTo = ({ senders, from, appUrl }: { senders: readonly string[]; from: Sender; appUrl?: string | undefined }): Replies => ({
  mayAnswer: (senderId) => senders.includes('everyone') || senders.includes(senderId),
  send: (recipientId, text) => sendText(from, recipientId, text),
  app: appUrl ? { linkFor: (code) => `${appUrl}/l/${code}`, usernameOf: (senderId) => usernameOf(from, senderId) } : null,
});

const DAY = 86_400_000;

type User = typeof users.$inferSelect;
type Kind = (typeof outboundMessages.$inferInsert)['kind'];
type Text = string | (() => Promise<string>);

/** Call when a post has been read, or given up on. Adds a job for every message that was waiting for it. */
export async function queueReplies(db: Db, queue: Pick<JobQueue, 'sendReply'>, postId: string): Promise<void> {
  const answered = db.select({ one: sql`1` }).from(outboundMessages).where(and(eq(outboundMessages.inboundMid, saves.replyTo), eq(outboundMessages.kind, 'save_reply')));
  const waiting = await db.selectDistinct({ mid: saves.replyTo }).from(saves).where(and(eq(saves.postId, postId), isNotNull(saves.replyTo), isNull(saves.deletedAt), notExists(answered)));
  for (const { mid } of waiting) await queue.sendReply(mid!, db);
}

export async function sendReply(db: Db, replies: Replies, mid: string, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<void> {
  const [row] = await db.select({ message: inboundMessages, user: users }).from(inboundMessages).innerJoin(users, eq(users.id, inboundMessages.userId)).where(eq(inboundMessages.mid, mid));
  if (!row) return;
  const { message, user } = row;
  // Meta only allows an answer within a day. Later, one would be odd anyway.
  if (!user.igSenderId || !replies.mayAnswer(user.igSenderId) || message.sentAt.getTime() < Date.now() - DAY) return;

  const say = (kind: Kind, text: Text) => sendOnce(db, replies, user, mid, kind, text);
  /** The first message to someone says Fond is a bot. If it can't be sent, nothing else is. */
  const welcome = async (): Promise<'before' | 'now' | 'not_sent'> => {
    if (user.welcomedAt) return 'before';
    if (!(await say('welcome', WELCOME))) return 'not_sent';
    await db.update(users).set({ welcomedAt: new Date() }).where(eq(users.id, user.id));
    return 'now';
  };

  // Without an app, "connect" is a word like any other.
  const { app } = replies;
  const kind = message.kind === 'connect' && !app ? 'text' : message.kind;
  switch (kind) {
    case 'opt_out':
      await say('opt_out', OPTED_OUT);
      return;
    case 'shared_post':
    case 'link': {
      const found = await whatWasFound(db, message, extractor);
      if (!found) return; // still being read, or deleted meanwhile
      if ((await welcome()) !== 'not_sent') await say('save_reply', answerTo(found));
      return;
    }
    case 'connect':
      if ((await welcome()) === 'not_sent') return;
      await say('connect', user.appleSub ? CONNECTED : async () => {
        // The app shows this name and asks, so nobody links a stranger's account by opening their link.
        await db.update(users).set({ igUsername: (await app!.usernameOf(user.igSenderId!)) ?? user.igUsername }).where(eq(users.id, user.id));
        return connectWith(app!.linkFor(await newLinkCode(db, user.id)), LINK_CODE_MINUTES);
      });
      return;
    default: {
      if ((await welcome()) !== 'before') return; // it says all that the others would
      if (kind === 'opt_in') await say('opt_in', OPTED_IN);
      // Not to every "thanks" and every photo.
      else if (!(await saidToday(db, user.id, kind))) await say(kind === 'text' ? 'help' : 'unsupported', kind !== 'text' ? UNSUPPORTED : app && !user.appleSub ? `${HELP}\n${HELP_CONNECT}` : HELP);
    }
  }
}

/**
 * Sends one message, once. True when it's out, or may be. The row is written before Meta is asked, so if the
 * worker dies halfway, the next try finds it and leaves it alone. Text that takes work to write is only written
 * once it's sure to be sent.
 */
async function sendOnce(db: Db, replies: Replies, user: User, inboundMid: string, kind: Kind, text: Text): Promise<boolean> {
  // Asked again before every message, because "stop" may have come in since the job started.
  const [now] = await db.select({ optedOutAt: users.dmOptedOutAt }).from(users).where(eq(users.id, user.id));
  if (!now || (now.optedOutAt === null) === (kind === 'opt_out')) return false;

  const [row] = await db.insert(outboundMessages).values({ id: newId(), userId: user.id, inboundMid, kind, status: 'sending' }).onConflictDoUpdate({
    target: [outboundMessages.inboundMid, outboundMessages.kind], set: { status: 'sending', error: null }, setWhere: eq(outboundMessages.status, 'waiting'),
  }).returning({ id: outboundMessages.id });
  if (!row) return true;

  const result = await replies.send(user.igSenderId!, typeof text === 'string' ? text : await text());
  const error = 'error' in result ? result.error : null;
  await db.update(outboundMessages).set({
    status: result.outcome === 'try_again' ? 'waiting' : result.outcome, error, metaMessageId: result.outcome === 'sent' ? result.messageId : null,
  }).where(eq(outboundMessages.id, row.id));

  if (result.outcome === 'try_again') throw new Error(result.error);
  if (result.outcome === 'unknown' || (result.outcome === 'refused' && result.why === 'rejected')) reportError(new Error(`Reply not confirmed: ${result.error}`), { mid: inboundMid, kind });
  return result.outcome !== 'refused';
}

async function saidToday(db: Db, userId: string, kind: 'text' | 'unsupported'): Promise<boolean> {
  const [said] = await db.select({ id: outboundMessages.id }).from(outboundMessages).where(and(
    eq(outboundMessages.userId, userId), eq(outboundMessages.kind, kind === 'text' ? 'help' : 'unsupported'), gt(outboundMessages.createdAt, new Date(Date.now() - DAY)),
  )).limit(1);
  return said !== undefined;
}

/** What to say about the posts in a message. Null while one of them still has to be read, or when none is left. */
async function whatWasFound(db: Db, { mid, readAt }: typeof inboundMessages.$inferSelect, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<Saved[] | null> {
  const found = await db.select({ own: saves.category, post: { id: posts.id, contentVersion: posts.contentVersion }, extraction: extractions }).from(saves)
    .innerJoin(posts, eq(posts.id, saves.postId))
    .leftJoin(extractions, and(eq(extractions.postId, posts.id), eq(extractions.isCurrent, true)))
    .where(and(eq(saves.replyTo, mid), isNull(saves.deletedAt))).orderBy(asc(saves.id));
  for (const { post } of found) if (!(await wasRead(db, post, readAt, extractor))) return null;
  if (!found.length) return null;
  return found.map(({ own, extraction }) => ({ category: effectiveCategory(own, extraction?.category), title: extraction?.title ?? null, data: (extraction?.data ?? null) as Saved['data'] }));
}

/**
 * True when nothing more will be found for now: the post is up to date, or it was read since the message came in,
 * however that ended. Reading an older version of the post doesn't count, because another job will follow.
 */
async function wasRead(db: Db, post: { id: string; contentVersion: number }, since: Date, extractor: Pick<Extractor, 'version' | 'videoSenders'>): Promise<boolean> {
  if (!(await needsExtraction(db, post.id, extractor))) return true;
  const [ended] = await db.select({ id: extractions.id }).from(extractions).where(and(
    eq(extractions.postId, post.id), inArray(extractions.status, ['done', 'failed']), gte(extractions.completedAt, since),
    or(eq(extractions.contentVersion, 0), gte(extractions.contentVersion, post.contentVersion)), // 0: read, and worth another look at the next save
  )).limit(1);
  return ended !== undefined;
}

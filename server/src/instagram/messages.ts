/**
 * Splits a stored Instagram delivery into the messages people sent us, and says what each one is. Pure, like
 * shares.ts, which finds the posts in a message.
 */
import { extractItems } from './dmReport.ts';
import { readShares, sentAt, type Share } from './shares.ts';

/**
 *   shared_post  a post, from the shared collection or the share button
 *   link         a link to a post, typed or pasted
 *   opt_out      "stop"
 *   opt_in       "start"
 *   connect      "connect": they want their saves in the app
 *   text         any other words
 *   unsupported  a photo, voice note, sticker or story, or a post that can't be identified
 */
export type MessageKind = 'shared_post' | 'link' | 'opt_out' | 'opt_in' | 'connect' | 'text' | 'unsupported';

export interface InboundMessage {
  /** Meta's message ID. The same when Meta sends a message twice. Without one, a message can be saved but not answered. */
  mid: string | null;
  senderId: string;
  sentAt: Date;
  kind: MessageKind;
  /** The posts to save. Empty unless kind is shared_post or link. */
  shares: Share[];
  unidentified: string[];
}

/** Leaves out our own messages, deleted ones, and events that aren't messages, such as reads and reactions. */
export function readMessages(delivery: { id: string; receivedAt: Date; payload: unknown }): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const [messaging, items] of Map.groupBy(extractItems([delivery]), (item) => item.messaging)) {
    const { mid, senderId, entryId, flags, text } = items[0]!;
    if (!messaging.message || !senderId || senderId === entryId) continue;
    if (flags.includes('is_echo') || flags.includes('is_self') || flags.includes('is_deleted')) continue;

    const { shares, unidentified } = readShares(items);
    const attached = items.some((item) => item.attachmentIndex !== null);
    const kind = shares.length ? (attached ? 'shared_post' : 'link') : attached || !text?.trim() ? 'unsupported' : kindOfText(text);
    out.push({ mid, senderId, sentAt: sentAt(items[0]!), kind, shares, unidentified });
  }
  return out;
}

// Only when it's the whole message, so "don't stop" and "start with the pasta" are ordinary words. The list for
// stopping is the longer one: missing a "stop" is worse than stopping by mistake, which "start" undoes.
const STOP = new Set(['stop', 'stop it', 'stop please', 'please stop', 'stop all', 'stopall', 'stop messaging me', 'stop texting me', 'unsubscribe', 'opt out', 'optout', 'cancel', 'quit', 'end']);
const START = new Set(['start', 'unstop', 'resume', 'subscribe', 'opt in', 'optin']);
const CONNECT = new Set(['connect', 'connect app', 'connect the app', 'connect my account', 'link', 'link app', 'link my account']);

function kindOfText(text: string): MessageKind {
  const words = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return STOP.has(words) ? 'opt_out' : START.has(words) ? 'opt_in' : CONNECT.has(words) ? 'connect' : 'text';
}

/**
 * What each message in a delivery is, so Fond knows whether and how to answer it. Pure, like shares.ts, which
 * decides what counts as a save.
 */
import { extractItems } from './dmReport.ts';
import { parseDelivery, type Share } from './shares.ts';

/**
 *   shared_post  a post, from the shared collection or the share button
 *   link         a link to a post, typed or pasted
 *   opt_out      "stop"
 *   opt_in       "start"
 *   text         any other words
 *   unsupported  a photo, voice note, sticker or story, or a post that can't be identified
 */
export type MessageKind = 'shared_post' | 'link' | 'opt_out' | 'opt_in' | 'text' | 'unsupported';

export interface InboundMessage {
  /** Meta's message ID. The same when Meta sends a message twice. */
  mid: string;
  senderId: string;
  kind: MessageKind;
  /** The posts to save. Empty unless kind is shared_post or link. */
  shares: Share[];
}

/** Leaves out our own messages, deleted ones, and events that aren't messages, such as reads and reactions. */
export function readMessages(delivery: { id: string; receivedAt: Date; payload: unknown }): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const [messaging, items] of Map.groupBy(extractItems([delivery]), (item) => item.messaging)) {
    const { mid, senderId, entryId, flags, text } = items[0]!;
    if (!mid || !senderId || senderId === entryId) continue;
    if (flags.includes('is_echo') || flags.includes('is_self') || flags.includes('is_deleted')) continue;

    const { shares } = parseDelivery({ ...delivery, payload: { entry: [{ id: entryId, messaging: [messaging] }] } });
    const attached = items.some((item) => item.attachmentIndex !== null);
    out.push({ mid, senderId, shares, kind: shares.length ? (attached ? 'shared_post' : 'link') : attached || !text?.trim() ? 'unsupported' : kindOfText(text) });
  }
  return out;
}

// Only when it's the whole message, so "don't stop" and "start with the pasta" are ordinary words. The list for
// stopping is the longer one: missing a "stop" is worse than stopping by mistake, which "start" undoes.
const STOP = new Set(['stop', 'stop it', 'stop please', 'please stop', 'stop all', 'stopall', 'stop messaging me', 'stop texting me', 'unsubscribe', 'opt out', 'optout', 'cancel', 'quit', 'end']);
const START = new Set(['start', 'unstop', 'resume', 'subscribe', 'opt in', 'optin']);

function kindOfText(text: string): MessageKind {
  const words = text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return STOP.has(words) ? 'opt_out' : START.has(words) ? 'opt_in' : 'text';
}

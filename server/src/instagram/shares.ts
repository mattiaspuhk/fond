/**
 * Turns one stored Instagram delivery into the posts someone saved. Pure, so it can be tested
 * with recorded payloads.
 *
 * Posts arrive in three ways:
 *   - a DM share (ig_reel, ig_post): caption, media ID and, for reels, the link
 *   - a save to a shared collection: type "unsupported_type" with only a signed media link, whose
 *     asset_id is the same media ID a DM share carries. Meta doesn't document this
 *   - a link pasted as text
 */
import { extractItems, type SharedItem } from './dmReport.ts';
import { findUrls } from '../tiktok/links.ts';
import { assetIdFrom, isMediaHost } from '../lib/mediaLinks.ts';
import { identifyLink, instagramIdKey, type Platform } from '../lib/postKeys.ts';

export interface SharedPost {
  platform: Platform;
  /** At least one. See src/lib/postKeys.ts. */
  keys: string[];
  platformPostId: string | null;
  shortcode: string | null;
  url: string | null;
  authorHandle: string | null;
  caption: string | null;
  mediaKind: string | null;
  mediaUrl: string | null;
  payload: unknown;
}

export interface Share {
  senderId: string;
  sentAt: Date;
  post: SharedPost;
}

export interface ParsedDelivery {
  shares: Share[];
  /** Attachments that looked like a post but couldn't be read or identified. Worth reporting. */
  unidentified: string[];
}

/** Attachment types that can be a post. */
const POST_TYPES = new Set(['ig_reel', 'reel', 'ig_post', 'share', 'unsupported_type']);
const REEL_TYPES = new Set(['ig_reel', 'reel']);
/** Things from someone's phone, and stories. Never posts, and nothing to report. */
const NOT_POSTS = new Set(['image', 'video', 'audio', 'file', 'story_mention']);

export function parseDelivery(delivery: { id: string; receivedAt: Date; payload: unknown }): ParsedDelivery {
  const out: ParsedDelivery = { shares: [], unidentified: [] };
  for (const items of Map.groupBy(extractItems([delivery]), (item) => item.messaging).values()) {
    const message = items[0]!;
    const { senderId, flags } = message;
    if (!senderId || senderId === message.entryId) continue; // our own messages
    if (flags.includes('is_echo') || flags.includes('is_self') || flags.includes('is_deleted')) continue;

    // One unreadable message must not cost the others in the same delivery.
    try {
      const found: SharedPost[] = [];
      for (const item of items) {
        if (item.attachmentIndex === null || NOT_POSTS.has(item.kind)) continue;
        const post = POST_TYPES.has(item.kind) ? postFromAttachment(item) : null;
        if (post) found.push(post);
        else out.unidentified.push(item.kind);
      }
      // A link in the text only counts when no attachment is the post, because it's probably the same one.
      if (found.length === 0) found.push(...postsFromText(message.text));
      for (const post of found) out.shares.push({ senderId, sentAt: sentAt(message), post });
    } catch {
      out.unidentified.push(`${message.kind} (unreadable)`);
    }
  }
  return out;
}

/** Every post linked in a message. Other links only count when there is no post, because share texts carry adverts. */
function postsFromText(text: string | null): SharedPost[] {
  const links = new Map(findUrls(text ?? '').flatMap((url) => identifyLink(url) ?? []).map((link) => [link.key, link]));
  const all = [...links.values()];
  const known = all.filter((link) => !link.key.startsWith('url:'));
  // No payload: the rest of the message is private, and the post is shared by everyone who saves it.
  return (known.length ? known : all).map(({ key, ...link }) => ({ ...link, keys: [key], caption: null, mediaUrl: null, payload: null }));
}

/** Null when nothing in the attachment says which post it is. */
function postFromAttachment(item: SharedItem): SharedPost | null {
  const assetId = item.url ? assetIdFrom(item.url) : null;
  const mediaId = item.videoId || item.mediaId || assetId;
  const address = item.url && !onMediaHost(item.url) ? identifyLink(item.url) : null;
  // An Instagram link without a shortcode is a profile, a story or the front page, not this post.
  const link = address?.platform === 'instagram' && !address.shortcode ? null : address;
  const keys = [...(mediaId ? [instagramIdKey(mediaId)] : []), ...(link ? [link.key] : [])];
  if (keys.length === 0) return null;

  const attachments = (item.messaging.message as { attachments?: { payload?: unknown }[] } | undefined)?.attachments;
  return {
    platform: link?.platform ?? 'instagram',
    keys,
    platformPostId: mediaId || (link?.platformPostId ?? null),
    shortcode: link?.shortcode ?? null,
    url: link?.url ?? null,
    authorHandle: link?.authorHandle ?? null,
    caption: item.caption?.trim() ? item.caption : null,
    mediaKind: REEL_TYPES.has(item.kind) ? 'reel' : (link?.mediaKind ?? null),
    mediaUrl: assetId ? item.url : null,
    payload: attachments?.[item.attachmentIndex ?? 0]?.payload ?? null,
  };
}

/** A signed media link is never the address of a post. */
const onMediaHost = (raw: string): boolean => URL.canParse(raw) && isMediaHost(new URL(raw).hostname);

/** When it was sent, or when it reached us if Meta's time makes no sense. */
function sentAt(item: SharedItem): Date {
  const latest = item.received.getTime() + 86_400_000;
  return item.timestamp && item.timestamp > 0 && item.timestamp <= latest ? new Date(item.timestamp) : item.received;
}

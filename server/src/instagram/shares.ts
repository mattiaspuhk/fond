/**
 * The posts someone saved with one Instagram message. Pure, so it can be tested with recorded
 * payloads. messages.ts splits a delivery into messages.
 *
 * Posts arrive in three ways:
 *   - a DM share (ig_reel, ig_post): caption, media ID and, for reels, the link
 *   - a save to a shared collection: type "unsupported_type" with only a signed media link, whose
 *     asset_id is the same media ID a DM share carries. Meta doesn't document this
 *   - a link pasted as text
 */
import type { SharedItem } from './dmReport.ts';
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

/** Attachment types that can be a post. */
const POST_TYPES = new Set(['ig_reel', 'reel', 'ig_post', 'share', 'unsupported_type']);
const REEL_TYPES = new Set(['ig_reel', 'reel']);
/** More than anyone picks at once. Reading each costs money. */
const MAX_POSTS = 20;
/** Things from someone's phone, and stories. Never posts, and nothing to report. */
const NOT_POSTS = new Set(['image', 'video', 'audio', 'file', 'story_mention']);

/**
 * `unidentified` holds the types of attachments that looked like a post but couldn't be read or identified.
 * Worth reporting.
 */
export function readShares(items: SharedItem[]): { shares: Share[]; unidentified: string[] } {
  const [message] = items;
  if (!message?.senderId) return { shares: [], unidentified: [] };
  const { senderId } = message;
  const unidentified: string[] = [];
  // One unreadable message must not cost the others in the same delivery.
  try {
    const found: SharedPost[] = [];
    for (const item of items) {
      if (item.attachmentIndex === null || NOT_POSTS.has(item.kind)) continue;
      const post = POST_TYPES.has(item.kind) ? postFromAttachment(item) : null;
      if (post) found.push(post);
      else unidentified.push(item.kind);
    }
    // A link in the text only counts when no attachment is the post, because it's probably the same one.
    if (found.length === 0) found.push(...postsFromText(message.text));
    if (found.length > MAX_POSTS) console.warn(`[limit] a message held ${found.length} posts, and the first ${MAX_POSTS} are kept`);
    return { shares: found.slice(0, MAX_POSTS).map((post) => ({ senderId, sentAt: sentAt(message), post })), unidentified };
  } catch {
    return { shares: [], unidentified: [...unidentified, `${message.kind} (unreadable)`] };
  }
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
export function sentAt(item: SharedItem): Date {
  const latest = item.received.getTime() + 86_400_000;
  return item.timestamp && item.timestamp > 0 && item.timestamp <= latest ? new Date(item.timestamp) : item.received;
}

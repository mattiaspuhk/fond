/**
 * Turns stored Meta webhook deliveries into one row per shared item (specs/01-dm-test.md).
 * Pure functions, so they can be tested with fake payloads. The script in
 * scripts/report-dm.ts does the database reads, HEAD requests and file writing.
 */

export type Json = Record<string, unknown>;

export interface DeliveryRow {
  id: string;
  receivedAt: Date;
  payload: unknown;
}

export interface SharedItem {
  eventId: string;
  received: Date;
  entryId: string | null;
  senderId: string | null;
  recipientId: string | null;
  mid: string | null;
  timestamp: number | null;
  /** attachment type, 'text' for a text message, or the event kind (read, reaction...) */
  kind: string;
  flags: string[];
  videoId: string | null;
  mediaId: string | null;
  url: string | null;
  linkShape: string | null;
  shortcode: string | null;
  caption: string | null;
  text: string | null;
  thumbnailUrls: string[];
  extraFields: string[];
  /** The messaging object this item came from, for fixtures. */
  messaging: Json;
  attachmentIndex: number | null;
}

// Fields Meta documents for Instagram messaging webhooks (checked 16 Dec 2026).
const KNOWN_MESSAGING_KEYS = new Set(['sender', 'recipient', 'timestamp', 'message', 'read', 'reaction', 'postback', 'referral', 'message_edit', 'optin']);
const KNOWN_MESSAGE_KEYS = new Set(['mid', 'text', 'attachments', 'is_echo', 'is_deleted', 'is_unsupported', 'is_self', 'reply_to', 'quick_reply', 'referral']);
const KNOWN_ATTACHMENT_KEYS = new Set(['type', 'payload']);
const KNOWN_PAYLOAD_KEYS = new Set(['url', 'title', 'reel_video_id', 'ig_post_media_id', 'sticker_id']);

const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
/** Meta sends IDs as strings. One sent as a number this big has already lost its last digits, so it's no ID at all. */
const str = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : null);

export function extractItems(rows: DeliveryRow[]): SharedItem[] {
  const items: SharedItem[] = [];
  for (const row of rows) {
    const payload = row.payload;
    if (!isObj(payload) || !Array.isArray(payload.entry)) continue;
    for (const entry of payload.entry) {
      if (!isObj(entry)) continue;
      const messagings = Array.isArray(entry.messaging) ? entry.messaging : [];
      for (const m of messagings) {
        if (!isObj(m)) continue;
        const base = {
          eventId: row.id,
          received: row.receivedAt,
          entryId: str(entry.id),
          senderId: isObj(m.sender) ? str(m.sender.id) : null,
          recipientId: isObj(m.recipient) ? str(m.recipient.id) : null,
          timestamp: typeof m.timestamp === 'number' ? m.timestamp : null,
          messaging: m,
        };
        const extraMessaging = Object.keys(m).filter((k) => !KNOWN_MESSAGING_KEYS.has(k)).map((k) => `messaging.${k}`);

        if (!isObj(m.message)) {
          const kind = Object.keys(m).find((k) => !['sender', 'recipient', 'timestamp'].includes(k)) ?? 'unknown';
          items.push({ ...base, mid: null, kind, flags: [], videoId: null, mediaId: null, url: null, linkShape: null, shortcode: null, caption: null, text: null, thumbnailUrls: [], extraFields: extraMessaging, attachmentIndex: null });
          continue;
        }
        const msg = m.message;
        const flags = ['is_echo', 'is_deleted', 'is_unsupported', 'is_self'].filter((f) => msg[f] === true);
        const extraMessage = Object.keys(msg).filter((k) => !KNOWN_MESSAGE_KEYS.has(k)).map((k) => `message.${k}`);
        const mid = str(msg.mid);
        const text = str(msg.text);
        const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];

        if (attachments.length === 0) {
          const url = text ? (text.match(/https?:\/\/\S+/)?.[0] ?? null) : null;
          items.push({
            ...base, mid, kind: text !== null ? 'text' : 'no text or attachment', flags, videoId: null, mediaId: null, url,
            linkShape: url ? linkShape(url) : null, shortcode: url ? shortcodeFrom(url) : null,
            caption: null, text, thumbnailUrls: [], extraFields: [...extraMessaging, ...extraMessage], attachmentIndex: null,
          });
          continue;
        }
        attachments.forEach((a, i) => {
          if (!isObj(a)) return;
          const p = isObj(a.payload) ? a.payload : {};
          const url = str(p.url);
          const extra = [
            ...extraMessaging,
            ...extraMessage,
            ...Object.keys(a).filter((k) => !KNOWN_ATTACHMENT_KEYS.has(k)).map((k) => `attachment.${k}`),
            ...Object.keys(p).filter((k) => !KNOWN_PAYLOAD_KEYS.has(k)).map((k) => `payload.${k}`),
          ];
          items.push({
            ...base, mid, kind: str(a.type) ?? 'unknown', flags,
            videoId: str(p.reel_video_id), mediaId: str(p.ig_post_media_id),
            url, linkShape: url ? linkShape(url) : null, shortcode: url ? shortcodeFrom(url) : null,
            caption: str(p.title), text, thumbnailUrls: findImageUrls(p, url), extraFields: extra, attachmentIndex: i,
          });
        });
      }
    }
  }
  return items;
}

const INSTAGRAM_PAGE_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'instagr.am', 'm.instagram.com']);

export function shortcodeFrom(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!INSTAGRAM_PAGE_HOSTS.has(u.hostname.toLowerCase())) return null;
    // Not posts: /share/reel/<token> hides the real code behind a redirect, /reels/audio/<id> is a sound.
    if (/^\/(?:share|reels\/audio)\//.test(u.pathname)) return null;
    const m = /^\/(?:[^/]+\/)?(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/.exec(u.pathname);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/** Host and path pattern with IDs replaced, e.g. "www.instagram.com/reel/<shortcode>". */
export function linkShape(raw: string): string {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    const sc = shortcodeFrom(raw);
    let path = u.pathname;
    if (sc) path = path.replace(sc, '<shortcode>');
    path = path
      .replace(/\d{6,}/g, '<n>')
      .replace(/[A-Za-z0-9_-]{24,}/g, '<token>');
    const q = [...new Set([...u.searchParams.keys()])].sort();
    return `${host}${path}${q.length ? '?' + q.map((k) => `${k}=…`).join('&') : ''}`;
  } catch {
    return 'not a URL';
  }
}

export type LinkKind = 'page' | 'video' | 'image' | 'other' | 'unknown';

/** From host and path alone. CDN links need a HEAD request (see the script) to say video or image. */
export function linkKindFromShape(raw: string): { kind: LinkKind; needsHead: boolean } {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (INSTAGRAM_PAGE_HOSTS.has(host) || host.endsWith('facebook.com')) return { kind: 'page', needsHead: false };
    if (/\.(mp4|mov|m3u8|webm)$/i.test(u.pathname)) return { kind: 'video', needsHead: false };
    if (/\.(jpe?g|png|webp|heic|gif)$/i.test(u.pathname)) return { kind: 'image', needsHead: false };
    return { kind: 'unknown', needsHead: true };
  } catch {
    return { kind: 'unknown', needsHead: false };
  }
}

export function linkKindFromContentType(ct: string | null): LinkKind {
  if (!ct) return 'unknown';
  if (ct.startsWith('video/') || ct.includes('mpegurl')) return 'video';
  if (ct.startsWith('image/')) return 'image';
  if (ct.startsWith('text/html')) return 'page';
  return 'other';
}

function findImageUrls(p: Json, mainUrl: string | null): string[] {
  const out: string[] = [];
  const walk = (v: unknown, key: string) => {
    if (typeof v === 'string' && /^https?:\/\//.test(v) && v !== mainUrl) {
      if (/thumb|image|preview|cover|poster/i.test(key) || /\.(jpe?g|png|webp|heic)(\?|$)/i.test(v)) out.push(v);
    } else if (isObj(v)) Object.entries(v).forEach(([k, x]) => walk(x, k));
    else if (Array.isArray(v)) v.forEach((x) => walk(x, key));
  };
  walk(p, '');
  return out;
}

export function captionCut(caption: string | null, allLengths: number[]): string {
  if (caption === null) return 'no caption';
  const c = caption.trimEnd();
  if (/(\.\.\.|…)$/.test(c)) return 'yes: ends with an ellipsis';
  const len = [...caption].length;
  const near = allLengths.filter((l) => Math.abs(l - len) <= 3).length;
  const max = Math.max(...allLengths);
  if (near >= 3 && len >= max - 3) return `maybe: ${near} captions cluster at about ${len} characters`;
  if (/[A-Za-z0-9]$/.test(c) && !/#\w+$/.test(c) && len >= 200) return 'maybe: ends mid-word or mid-sentence';
  return 'no sign';
}

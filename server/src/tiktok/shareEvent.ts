import { findUrls, parseTikTokLink, type TikTokLink } from './links.ts';

/** What we can read from one share-sheet delivery, without requesting anything. */
export interface ShareReading {
  /** Every string the phone sent, joined (from the JSON body, or the raw body if not JSON). */
  allText: string;
  urls: string[];
  tiktok: TikTokLink | null;
  /** Words that came along with the link, with all URLs removed. */
  extraText: string;
  /** Can we name the creator and the video from what arrived? */
  handleAndId: 'yes' | 'id only' | 'no: short link' | 'no: no TikTok link';
}

/** Keys our Shortcut adds itself. They are not part of what the share sheet passed over. */
const OUR_KEYS = new Set(['sent_at', 'source', 'shortcut_version', 'input_type']);

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) if (!OUR_KEYS.has(k)) collectStrings(x, out);
  }
}

export function readShare(rawBody: string, parsed: unknown): ShareReading {
  const strings: string[] = [];
  if (parsed !== null && parsed !== undefined) collectStrings(parsed, strings);
  else strings.push(rawBody);
  // The same text often arrives twice (e.g. as "shared" and in "urls"), so dedupe.
  const allText = [...new Set(strings.map((s) => s.trim()).filter(Boolean))].join('\n');

  const urls = [...new Set(findUrls(allText))];
  const links = urls.map(parseTikTokLink).filter((l) => l.kind !== 'not_tiktok');
  const rank = (l: TikTokLink) => ({ video: 0, photo: 1, id_only: 2, short: 3, other_tiktok: 4, not_tiktok: 5 })[l.kind];
  const tiktok = links.sort((a, b) => rank(a) - rank(b))[0] ?? null;

  let extraText = allText;
  for (const u of urls) extraText = extraText.split(u).join(' ');
  extraText = [...new Set(extraText.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean))].join('\n');

  let handleAndId: ShareReading['handleAndId'];
  if (!tiktok) handleAndId = 'no: no TikTok link';
  else if (tiktok.handle && tiktok.videoId) handleAndId = 'yes';
  else if (tiktok.videoId) handleAndId = 'id only';
  else if (tiktok.kind === 'short') handleAndId = 'no: short link';
  else handleAndId = 'no: no TikTok link';

  return { allText, urls, tiktok, extraText, handleAndId };
}

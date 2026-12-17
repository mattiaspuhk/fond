import { videoIdFromUrl } from './links.ts';

export interface SearchResult {
  url: string;
  title: string;
  /** Description or snippet text, when the provider gives one. */
  snippet: string;
}

export interface SearchResponse {
  /** The query actually run (Claude's web search may rephrase what we asked for). */
  queryRun: string;
  results: SearchResult[];
  /** The provider's response as received, kept privately for checking. */
  raw: unknown;
  error?: string;
}

export interface SearchProvider {
  name: string;
  search(query: string): Promise<SearchResponse>;
}

export interface MatchOutcome {
  hit: boolean;
  /** The result whose URL carries the same video ID. */
  match: SearchResult | null;
  /** Results that were TikTok videos, but a different video. Counted as misses. */
  otherVideoIds: string[];
}

/** A hit only when a result URL carries the same video ID. A similar video is a miss. */
export function matchExactPost(videoId: string, results: SearchResult[]): MatchOutcome {
  const otherVideoIds: string[] = [];
  for (const r of results) {
    const id = videoIdFromUrl(r.url);
    if (id === videoId) return { hit: true, match: r, otherVideoIds };
    if (id) otherVideoIds.push(id);
  }
  return { hit: false, match: null, otherVideoIds };
}

/** Removes the provider's page-title wrapping, such as " | TikTok" or "Name (@handle) on TikTok: ". */
export function captionFromResult(r: SearchResult): string {
  const title = r.title
    .replace(/\s*\|\s*TikTok\s*$/i, '')
    .replace(/^.{0,80}?\(@[^)]+\)\s+(on|di|en|sur)\s+TikTok\s*[:|-]\s*/i, '')
    .replace(/^TikTok\s*[-·|]\s*Make Your Day\s*$/i, '')
    .trim();
  const snippet = r.snippet.trim();
  // Use whichever field carries more of the caption.
  return snippet.length > title.length ? snippet : title;
}

export type Completeness = 'looks complete' | 'cut' | 'empty or generic' | 'unclear';

/**
 * A heuristic only. A person still needs to compare with the caption in the TikTok app;
 * the report leaves a column for that.
 */
export function judgeCompleteness(caption: string): { verdict: Completeness; reason: string } {
  const c = caption.trim();
  if (c.length < 15 || /^(tiktok|make your day)/i.test(c)) return { verdict: 'empty or generic', reason: 'little or no caption text' };
  if (/(\.\.\.|…)\s*$/.test(c)) return { verdict: 'cut', reason: 'ends with an ellipsis' };
  if (/(#\w+\s*)+$/u.test(c)) return { verdict: 'looks complete', reason: 'ends with hashtags, as TikTok captions usually do' };
  if (/[.!?)\]"'”’]\s*$|\p{Extended_Pictographic}\s*$/u.test(c)) return { verdict: 'looks complete', reason: 'ends at the end of a sentence or an emoji' };
  return { verdict: 'unclear', reason: 'ends mid-sentence with no ellipsis' };
}

export interface PostSearchPlan {
  handle: string | null;
  videoId: string;
}

/** Queries to try in order, stopping at the first exact hit. */
export function queriesFor(p: PostSearchPlan): string[] {
  const qs = [p.handle ? `@${p.handle} video ${p.videoId}` : `tiktok video ${p.videoId}`];
  qs.push(p.handle ? `tiktok.com/@${p.handle}/video/${p.videoId}` : `"${p.videoId}"`);
  return qs;
}

export async function searchForPost(provider: SearchProvider, p: PostSearchPlan) {
  const attempts: { query: string; response: SearchResponse; outcome: MatchOutcome }[] = [];
  for (const q of queriesFor(p)) {
    const response = await provider.search(q);
    const outcome = matchExactPost(p.videoId, response.results);
    attempts.push({ query: q, response, outcome });
    if (outcome.hit) break;
  }
  const hit = attempts.find((a) => a.outcome.hit);
  return { attempts, hit: hit ?? null };
}

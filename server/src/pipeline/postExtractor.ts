/**
 * Reads a post, from its caption, its video or both: its category, and for places, which ones. Runs inside
 * the extract-post job.
 */
import type { ExtractionJob, ExtractionResult, Extractor, VideoStatus } from '../jobs/extractPost.ts';
import type { Category } from '../lib/categories.ts';
import { NoVideo, type Footage, type ReadVideo } from '../video/readVideo.ts';
import { categorise } from './categorise.ts';
import { NoUsableAnswer, type AskClaude } from './claude.ts';
import { names, normalise, type Source } from './evidence.ts';
import { extractPlaces, type FoundPlace } from './places.ts';
import { MEDIA, type Material } from './post.ts';
import { readScreen } from './screenText.ts';

/** What extractions.data holds. Null when there was nothing to read. */
export interface PostData {
  /** Category, summary and tags are always ours. The title is the creator's only when they said those words. */
  sources: { category: Source; title: Source; summary: Source; tags: Source };
  /** What the post might be, when it was left open and it's filed under "other". */
  maybe: Category | null;
  /** Null when this kind of post isn't searched for places, or the search failed. [] when there is none. */
  places: FoundPlace[] | null;
  /**
   * Places the video may show. Not sure enough to state, so never show them as an answer. Kept because the
   * video can't be read again.
   */
  possible: FoundPlace[];
}

const HAS_PLACES: readonly (Category | null)[] = ['food_place', 'travel_spot'];

/** Japanese and Chinese put no space after a sentence. */
const SENTENCE_END = /(?<=[.!?…])\s+|(?<=[。！？])\s*/;

const NOTHING_TO_READ: ExtractionResult = { category: 'other', title: null, summary: null, tags: [], data: null };

export interface ExtractorOptions {
  /** For captions, copying text and filing. */
  ask: AskClaude;
  /** For finding places in a video. */
  askAboutVideo: AskClaude;
  /** Leave it out to never read a video. */
  readVideo?: ReadVideo;
  /** The Instagram sender IDs whose saves may have their video read. Nobody else's are. */
  videoSenders?: readonly string[];
}

export function postExtractor({ ask, askAboutVideo, readVideo, videoSenders = [] }: ExtractorOptions): Extractor {
  return {
    version: 'post-1',
    videoSenders: readVideo ? videoSenders : [],
    async run(post, job) {
      const caption = post.caption?.trim() ?? '';
      const { video, footage } = await watch(post.mediaUrl, job, readVideo);
      const problems: string[] = footage?.soundFailed ? ['Speech recognition failed'] : [];
      const done = (result: ExtractionResult): ExtractionResult => ({
        ...(footage || !job.fromVideo ? result : withEarlier(result, job.fromVideo)), video,
        ...(problems.length && { error: problems.join('. ') }), ...((video === 'expired' || footage?.soundFailed) && { tryAgain: true }),
      });
      /** Runs a step that can end without a usable answer. What the other steps found still counts. */
      const attempt = async <T>(step: Promise<T>): Promise<T | undefined> => {
        try {
          return await step;
        } catch (err) {
          if (!(err instanceof NoUsableAnswer)) throw err;
          problems.push(err.message);
          return undefined;
        }
      };
      if (!caption && !footage) return done(job.earlier ?? NOTHING_TO_READ);

      const screen = footage ? ((await attempt(readScreen(ask, footage.stills, job))) ?? '') : '';
      const speech = (footage?.speech ?? []).flatMap((s) => s.split(SENTENCE_END)).join('\n');
      const material: Material = { platform: post.platform, authorHandle: post.authorHandle, words: { caption, screen, speech }, stills: footage?.stills ?? [] };

      let result = job.earlier;
      if (!result) {
        const filed = await attempt(categorise(ask, material, job));
        if (!filed) return done(NOTHING_TO_READ);
        const { category, sure, ...found } = filed;
        const title = found.title && MEDIA.some((m) => names(material.words[m], found.title!)) ? 'creator' : 'estimated';
        result = {
          ...found, category: sure ? category : 'other',
          data: { sources: { category: 'estimated', title, summary: 'estimated', tags: 'estimated' }, maybe: sure ? null : category, places: null, possible: [] } satisfies PostData,
        };
        await job.keep({ ...result, video });
      }
      const data = result.data as PostData;
      const category = data.maybe ?? result.category;
      if (!HAS_PLACES.includes(category)) return done(result);

      const found = await attempt(extractPlaces(footage ? askAboutVideo : ask, material, job));
      if (!found) return done(result);
      if (found.downgraded.length) console.warn('[evidence_downgrade]', { postId: post.id, fields: found.downgraded.join(',') });
      // A caption like "date night ideas" and a list of names leaves the category open until a place turns up in it.
      // A guess from a caption settles nothing. A place that was clearly recognised in the video does.
      const settled = found.places.some((p) => p.source === 'creator' || footage);
      if (data.maybe && !settled) return done({ ...result, data: { ...data, possible: found.possible } satisfies PostData });
      return done({ ...result, category, data: { ...data, maybe: null, places: found.places, possible: found.possible } satisfies PostData });
    },
  };
}

async function watch(link: string | null, job: ExtractionJob, readVideo?: ReadVideo): Promise<{ video: VideoStatus | null; footage?: Footage }> {
  if (!link) return { video: null };
  if (!readVideo || !job.mayReadVideo) return { video: 'not_allowed' };
  try {
    return { video: 'read', footage: await readVideo(link, job) };
  } catch (err) {
    if (err instanceof NoVideo) return { video: err.why };
    throw err;
  }
}

/**
 * Adds what the video gave an earlier time, for a post whose link has expired since. The video can't be read
 * again, and what it showed is still true. What the caption says goes first.
 */
function withEarlier(now: ExtractionResult, earlier: ExtractionResult): ExtractionResult {
  const [data, before] = [now.data as PostData | null, earlier.data as PostData | null];
  if (!data || !before) return data ? now : earlier;
  const base = now.category === 'other' ? earlier : now;
  if (!HAS_PLACES.includes(base.category)) return base;
  const seen = [...(before.places ?? [])];
  const found = (data.places ?? []).map((p) => {
    const at = seen.findIndex((s) => normalise(s.name) === normalise(p.name));
    return at === -1 ? p : join(p, seen.splice(at, 1)[0]!);
  });
  const places = [...found, ...seen];
  // What was only possible then may be named now.
  const possible = before.possible.filter((p) => !places.some((known) => normalise(known.name) === normalise(p.name)));
  return { ...base, data: { ...(base.data as PostData), places, possible } satisfies PostData };
}

/** One place that was found twice. For it and each detail, the creator's own words go first, then what was found now. */
const join = (now: FoundPlace, before: FoundPlace): FoundPlace => ({
  ...better(now, before), city: better(now.city, before.city), country: better(now.country, before.country), area_hint: better(now.area_hint, before.area_hint),
});
const better = <T extends { source: Source } | null>(now: T, before: T): T => (!now || (now.source !== 'creator' && before?.source === 'creator') ? before : now);

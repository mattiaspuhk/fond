/** Reads a post's caption: its category, and for places, which ones. Runs inside the extract-post job. */
import type { ExtractionResult, Extractor } from '../jobs/extractPost.ts';
import type { Category } from '../lib/categories.ts';
import { categorise } from './categorise.ts';
import { NoUsableAnswer, type AskClaude } from './claude.ts';
import { names, type Source } from './evidence.ts';
import { extractPlaces, type FoundPlace } from './places.ts';

/** What extractions.data holds. Null when there was no caption to read. */
export interface CaptionData {
  /** Category, summary and tags are always ours. The title is the creator's only when they wrote those words. */
  sources: { category: Source; title: Source; summary: Source; tags: Source };
  /** What the post might be, when the caption left it open and it's filed under "other". */
  maybe: Category | null;
  /** Null when this kind of post isn't searched for places, or the search failed. [] when none is named. */
  places: FoundPlace[] | null;
}

const HAS_PLACES: readonly (Category | null)[] = ['food_place', 'travel_spot'];

const NOTHING_TO_READ: ExtractionResult = { category: 'other', title: null, summary: null, tags: [], data: null };

export function captionExtractor(ask: AskClaude): Extractor {
  return {
    version: 'caption-1',
    async run(post, job) {
      // Most collection saves bring only a video link. Reading the video would start here, once Meta
      // allows it: its speech and on-screen text are the creator's words, like the caption.
      const caption = post.caption?.trim();
      if (!caption) return NOTHING_TO_READ;

      let result = job.earlier ?? NOTHING_TO_READ;
      try {
        if (!job.earlier) {
          const { category, sure, ...found } = await categorise(ask, post, caption, job);
          const title = found.title && names(caption, found.title) ? 'creator' : 'estimated';
          result = {
            ...found, category: sure ? category : 'other',
            data: { sources: { category: 'estimated', title, summary: 'estimated', tags: 'estimated' }, maybe: sure ? null : category, places: null } satisfies CaptionData,
          };
          await job.keep(result);
        }
        const data = result.data as CaptionData;
        const category = data.maybe ?? result.category;
        if (!HAS_PLACES.includes(category)) return result;

        const { places, downgraded } = await extractPlaces(ask, post, caption, job);
        if (downgraded.length) console.warn('[evidence_downgrade]', { postId: post.id, fields: downgraded.join(',') });
        // A caption like "date night ideas" and a list of names leaves the category open until a place turns up in it.
        if (data.maybe && !places.some((p) => p.source === 'creator')) return result;
        return { ...result, category, data: { ...data, maybe: null, places } satisfies CaptionData };
      } catch (err) {
        if (err instanceof NoUsableAnswer) return { ...result, error: err.message }; // keeps what the first step found
        throw err;
      }
    },
  };
}

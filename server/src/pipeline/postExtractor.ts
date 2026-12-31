/**
 * Reads a post, from its caption, its video or both: its category, then the places or the recipe in it, and then what
 * else is worth knowing. Runs inside the extract-post job.
 */
import type { ExtractionJob, ExtractionResult, Extractor, VideoStatus } from '../jobs/extractPost.ts';
import type { Category } from '../lib/categories.ts';
import { NoVideo, type Footage, type ReadVideo } from '../video/readVideo.ts';
import { categorise, type Categorisation } from './categorise.ts';
import { NoUsableAnswer, type AskClaude } from './claude.ts';
import { extractDetails, fullerDetails, hasWords, type Details } from './details.ts';
import { names, normalise, type Source } from './evidence.ts';
import { extractPlaces, type FoundPlace } from './places.ts';
import { MEDIA, type Material } from './post.ts';
import { findRecipePage, type Looked, type PageFinder } from './recipePage.ts';
import { completeness, extractRecipe, type Recipe } from './recipes.ts';
import { readScreen } from './screenText.ts';
import { readWebPage } from './webPage.ts';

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
  /** Left out when this post wasn't searched for a recipe, or the search failed. Its ingredients are [] when there is none. */
  recipe?: Recipe;
  /** What it's about and what's good to know. Null while that is all that's left to ask. Left out when the post has no words, or the step failed. */
  details?: Details | null;
  /** Only while the creator's page is still being looked for. */
  looked?: Looked;
  /** Only while a web page is still being read: how it was filed, so that isn't paid for twice. `about` says which words, at which address. */
  filed?: Categorisation & { about: string };
  /** Only for a web page: where it was in the end, and its picture's address. The picture isn't copied. */
  page?: { url: string; image: string | null };
}

const HAS_PLACES: readonly (Category | null)[] = ['food_place', 'travel_spot'];

/** Japanese and Chinese put no space after a sentence. */
const SENTENCE_END = /(?<=[.!?…])\s+|(?<=[。！？])\s*/;

const NOTHING_TO_READ: ExtractionResult = { category: 'other', title: null, summary: null, tags: [], data: null };

export interface ExtractorOptions {
  /** For captions, copying text and filing. */
  ask: AskClaude;
  /** For finding places or a recipe in a video. */
  askAboutVideo: AskClaude;
  /** For web pages somebody saved, and the creator's own recipe page. Leave it out to never look at one. */
  pages?: PageFinder;
  /** Leave it out to never read a video. */
  readVideo?: ReadVideo;
  /** The Instagram sender IDs whose saves may have their video read. Nobody else's are. */
  videoSenders?: readonly string[];
}

export function postExtractor({ ask, askAboutVideo, pages, readVideo, videoSenders = [] }: ExtractorOptions): Extractor {
  return {
    version: 'post-6',
    videoSenders: readVideo ? videoSenders : [],
    async run(post, job) {
      if (post.platform === 'web' && post.url && pages) return readWebPage(post.url, job, ask, pages.fetchPage);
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

      /** Everything but the last step. */
      const find = async (): Promise<ExtractionResult> => {
        let result = job.earlier;
        if (!result) {
          const filed = await attempt(categorise(ask, material, job));
          if (!filed) return NOTHING_TO_READ;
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
        const downgrade = (fields: string[]) => { if (fields.length) console.warn('[evidence_downgrade]', { postId: post.id, fields: fields.join(',') }); };

        if (category === 'recipe') {
          const read = async (from: Material): Promise<Recipe | undefined> => {
            const found = await attempt(extractRecipe(footage ? askAboutVideo : ask, from, job));
            downgrade(found?.downgraded ?? []);
            return found?.recipe;
          };
          let recipe = data.recipe ?? (await read(material));
          if (!recipe) return result;
          // "Dinner ideas" and a list leaves the category open until the creator names what goes in.
          if (data.maybe && recipe.ingredients.filter((i) => i.source === 'creator').length < 2) return result;
          const { looked = {}, ...before } = data;
          const withRecipe = (found: Recipe): ExtractionResult => ({ ...result, category, data: { ...before, maybe: null, recipe: found } satisfies PostData });
          if (pages && lacksAmounts(recipe)) {
            const { data: soFar, ...first } = withRecipe(recipe);
            const keep = () => job.keep({ ...first, data: { ...soFar, looked }, video });
            await keep();
            const page = await attempt(findRecipePage(pages, ask, material, result.title, job, looked, keep));
            const withPage = page && (await read({ ...material, page: page.text }));
            if (withPage) recipe = fuller({ ...withPage, website_url: usesPage(withPage) ? page.url : null }, recipe)!;
          }
          return withRecipe(recipe);
        }
        if (!HAS_PLACES.includes(category)) return result;

        const found = await attempt(extractPlaces(footage ? askAboutVideo : ask, material, job));
        if (!found) return result;
        downgrade(found.downgraded);
        // A caption like "date night ideas" and a list of names leaves the category open until a place turns up in it.
        // A guess from a caption settles nothing. A place that was clearly recognised in the video does.
        const settled = found.places.some((p) => p.source === 'creator' || footage);
        if (data.maybe && !settled) return { ...result, data: { ...data, possible: found.possible } satisfies PostData };
        return { ...result, category, data: { ...data, maybe: null, places: found.places, possible: found.possible } satisfies PostData };
      };

      const isAlmostDone = (job.earlier?.data as PostData | null | undefined)?.details === null;
      const found = isAlmostDone ? job.earlier! : await find();
      const { details: _, ...data } = (found.data ?? {}) as PostData;
      if (!found.data || !hasWords(material.words)) return done(found);
      // What the steps before found is paid for. When one of them failed, a next try should ask it again.
      if (!isAlmostDone) await job.keep({ ...found, data: problems.length ? data : { ...data, details: null }, video });
      const details = await attempt(extractDetails(ask, material, found.category, data, job));
      return done({ ...found, data: { ...data, ...(details && { details }) } satisfies PostData });
    },
  };
}

const lacksAmounts = ({ ingredients }: Recipe): boolean => !ingredients.length || ingredients.some((i) => !i.optional && i.amount?.source !== 'creator');
const usesPage = ({ servings, total_minutes, ingredients, steps }: Recipe): boolean =>
  [servings, total_minutes, ...ingredients, ...ingredients.map((i) => i.amount), ...steps].some((v) => v?.source === 'website');

async function watch(link: string | null, job: ExtractionJob, readVideo?: ReadVideo): Promise<{ video: VideoStatus | null; footage?: Footage }> {
  if (!link) return { video: null };
  if (!readVideo || !job.mayReadVideo) return { video: 'not_allowed' };
  await job.mayPay(); // reading it is no use without the calls that follow
  try {
    return { video: 'read', footage: await readVideo(link, job) };
  } catch (err) {
    if (err instanceof NoVideo) return { video: err.why };
    throw err;
  }
}

/**
 * Adds what the video gave an earlier time, for a post whose link has expired since. The video can't be read
 * again, and what it showed is still true, also when the caption alone looks like another kind of post. What the
 * caption says goes first.
 */
function withEarlier(now: ExtractionResult, earlier: ExtractionResult): ExtractionResult {
  const [data, before] = [now.data as PostData | null, earlier.data as PostData | null];
  if (!data || !before) return data ? now : earlier;
  const holds = ({ places, recipe }: PostData) => Boolean(places?.length || recipe?.ingredients.length);
  const isSameKind = now.category === earlier.category || (HAS_PLACES.includes(now.category) && HAS_PLACES.includes(earlier.category));
  // The video told more than the caption does, so what was found in it decides what the post is.
  const base = now.category === 'other' || (!isSameKind && holds(before)) ? earlier : now;
  const recipe = fuller(data.recipe, before.recipe);
  const seen = [...(before.places ?? [])];
  const found = (data.places ?? []).map((p) => {
    const at = seen.findIndex((s) => normalise(s.name) === normalise(p.name));
    return at === -1 ? p : join(p, seen.splice(at, 1)[0]!);
  });
  const places = data.places || before.places ? [...found, ...seen] : null;
  // What was only possible then may be named now.
  const possible = before.possible.filter((p) => !places?.some((known) => normalise(known.name) === normalise(p.name)));
  const details = fullerDetails(data.details, before.details);
  return { ...base, data: { ...(base.data as PostData), places, possible, ...(recipe && { recipe }), ...(details && { details }) } satisfies PostData };
}

/** Of two readings of one recipe, the one that has more amounts somebody gave. Not joined, because amounts from two readings may not fit together. */
function fuller(now?: Recipe, before?: Recipe): Recipe | undefined {
  if (!now || !before) return now ?? before;
  const given = (r: Recipe) => { const c = completeness(r); return c.from_creator + c.from_website; };
  return given(before) > given(now) || (given(before) === given(now) && before.ingredients.length > now.ingredients.length) ? before : now;
}

/** One place that was found twice. For it and each detail, the creator's own words go first, then what was found now. */
const join = (now: FoundPlace, before: FoundPlace): FoundPlace => ({
  ...better(now, before), city: better(now.city, before.city), country: better(now.country, before.country), area_hint: better(now.area_hint, before.area_hint),
});
const better = <T extends { source: Source } | null>(now: T, before: T): T => (!now || (now.source !== 'creator' && before?.source === 'creator') ? before : now);

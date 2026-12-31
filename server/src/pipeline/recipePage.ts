/** The creator's own page for a recipe, for what the post leaves out. Only a page with schema.org recipe data counts. */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_ADDRESS } from '../lib/address.ts';
import { checkFetch } from '../lib/fetchPolicy.ts';
import { NoPage, type FetchPage } from '../web/fetchPage.ts';
import type { PageRecipe } from '../web/recipeData.ts';
import type { AskClaude, Question, SearchWeb } from './claude.ts';
import { normalise } from './evidence.ts';
import { DATA_RULE, postAsData, type Material } from './post.ts';

export interface PageFinder {
  fetchPage: FetchPage;
  /** Leave it out to only follow links in captions. */
  search?: SearchWeb;
}

export interface RecipePage {
  url: string;
  /** The recipe in the page's own words, a line for each thing it says. */
  text: string;
}

const MAX_PAGES = 3;
/** Several times the longest real recipe. What Claude gets to read is paid by the length. */
const MAX_TEXT = 20_000;

const Compared = z.object({ same_dish: z.boolean(), same_creator: z.boolean() });

/** What was already paid for while looking, so that the next try of the job doesn't pay again. */
export interface Looked {
  /** What the search gave. */
  found?: string[];
  /** Claude's answer about each page, by its address and words together: see fingerprint. */
  compared?: Record<string, z.infer<typeof Compared>>;
}
const COMPARE = `You compare a social media post with a recipe from a web page. You get the post's words, sometimes its author's handle, and the page's site and recipe inside <website>.

${DATA_RULE}

same_dish: true only when the page's recipe is for the very dish the post makes. Another version of the dish, with other main ingredients or another method, is not the same.
same_creator: true only when whoever wrote the page is clearly the post's author. Many people cook the same dish, so the dish says nothing about it.`;

/**
 * A page the caption links to, or else one a search finds. A search only runs when the post says who made it, because
 * a recipe for the same dish by someone else isn't the creator's. Adds each paid answer to `looked`, and then calls keep.
 */
export async function findRecipePage(
  { fetchPage, search }: PageFinder, ask: AskClaude, post: Material, title: string | null, call: Pick<Question<unknown>, 'signal' | 'mayPay' | 'recordUsage'>, looked: Looked, keep: () => Promise<void>,
): Promise<RecipePage | null> {
  const { authorHandle: handle } = post;
  const linked = await firstMatch(linksIn(post.words.caption), () => true);
  if (linked || !search || !handle || !title) return linked;
  if (!looked.found) {
    looked.found = await search(`${title} recipe ${handle.replace(/^@/, '')}`, call);
    await keep();
  }
  return firstMatch(looked.found, (recipe, url, sameCreator) => sameCreator && isBy(handle, recipe, url));

  async function firstMatch(urls: string[], isTheirs: (recipe: PageRecipe, url: string, sameCreator: boolean) => boolean): Promise<RecipePage | null> {
    const allowed = [...new Set(urls)].filter((url) => checkFetch(url, 'GET', { kind: 'web-page' }).allowed);
    for (const link of allowed.slice(0, MAX_PAGES)) {
      const page = await fetchPage(link, call.signal).catch((err: unknown) => {
        if (!(err instanceof NoPage)) throw err;
        console.warn(`[recipe page] ${err.message}`);
        return null;
      });
      if (!page?.recipe) continue;
      const { recipe } = page;
      const text = asText(recipe);
      const about = fingerprint(page.url, text);
      let answer = looked.compared?.[about];
      if (!answer) {
        answer = await ask({ step: 'same_dish', system: COMPARE, user: postAsData({ ...post, stills: [], page: `Website: ${new URL(page.url).hostname}\n${text}` }), schema: Compared, effort: 'low', ...call });
        looked.compared = { ...looked.compared, [about]: answer };
        await keep();
      }
      if (answer.same_dish && isTheirs(recipe, page.url, answer.same_creator)) return { url: page.url.replace(/#.*$/, ''), text };
    }
    return null;
  }
}

const ENDINGS = 'com|net|org|co|uk|ie|eu|de|fr|it|es|nl|se|dk|no|fi|ee|pl|ca|au|nz|us|io|me|blog|recipes|kitchen|cooking|food';
const LINK = new RegExp(`(?<![@\\p{L}\\p{N}._-])(?:https?://[^\\s<>"]+|(?:www\\.)?(?:[a-z0-9-]+\\.)+(?:${ENDINGS})(?![\\p{L}\\p{N}-])(?:/[^\\s<>"]*)?)`, 'giu');

/** The web addresses in a text, also those written without https. */
export function linksIn(text: string): string[] {
  return (text.match(LINK) ?? []).filter((link) => link.length <= MAX_ADDRESS).map((link) => `https://${link.replace(/^https?:\/\//i, '').replace(/[.,;:!?)\]}'’”]+$/, '')}`).filter((link) => URL.canParse(link));
}

/** Claude's word isn't enough: the handle has to be the page's author, its site's name or a profile it links to. */
function isBy(handle: string, { by, links }: PageRecipe, url: string): boolean {
  const squash = (s: string) => normalise(s).replace(/[^\p{L}\p{N}]/gu, '');
  const them = squash(handle);
  const site = new URL(url).hostname.replace(/^www\./, '').split('.')[0]!;
  const profiles = links.flatMap((link) => /^https?:\/\/(?:www\.)?instagram\.com\/([\w.]+)\/?$/i.exec(link)?.[1] ?? []);
  return them.length > 2 && [site, ...by, ...profiles].some((name) => squash(name) === them);
}

export const asText = ({ name, by, servings, totalMinutes, ingredients, steps }: PageRecipe): string => [
  name, ...by.map((b) => `By ${b}`), ...servings.map((s) => `Servings: ${s}`), ...(totalMinutes ? [`Total time: ${totalMinutes} minutes`] : []),
  '', 'Ingredients:', ...ingredients, '', 'Steps:', ...steps,
].join('\n').slice(0, MAX_TEXT).toWellFormed();

/** Of a page as it was. A paid answer that is kept belongs to this, because the site can answer with something else the next time. */
export const fingerprint = (url: string, words: string): string => createHash('sha256').update(`${url}\n${words}`).digest('hex');

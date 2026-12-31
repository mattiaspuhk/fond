/**
 * Reads a web page somebody saved: its recipe or places from the page's schema.org data, or else what its title and
 * description say, and then what's good to know. Everything the page says has the source "website". The page itself isn't kept.
 */
import type { ExtractionJob, ExtractionResult } from '../jobs/extractPost.ts';
import type { Category } from '../lib/categories.ts';
import { identifyLink } from '../lib/postKeys.ts';
import { NoPage, type FetchPage, type WebPage } from '../web/fetchPage.ts';
import { pictureAt, type PagePlace } from '../web/pageData.ts';
import { categorise } from './categorise.ts';
import { NoUsableAnswer, type AskClaude } from './claude.ts';
import { extractDetails } from './details.ts';
import { names, normalise, type Source } from './evidence.ts';
import { extractPlaces, type FoundPlace, type Sourced } from './places.ts';
import { shorten, type Material } from './post.ts';
import type { PostData } from './postExtractor.ts';
import { asText, fingerprint } from './recipePage.ts';
import { extractRecipe } from './recipes.ts';

const HAS_PLACES: readonly (Category | null)[] = ['food_place', 'travel_spot'];
const MAX_PLACES = 20;
/** As in places.ts: anything longer isn't a name, a city or a street. */
const MAX_VALUE = 100;

export async function readWebPage(url: string, job: ExtractionJob, ask: AskClaude, fetchPage: FetchPage): Promise<ExtractionResult> {
  const nothing: ExtractionResult = { category: 'other', title: null, summary: null, tags: [], data: null };
  const unread = (why: string): ExtractionResult => ({ ...(job.earlier ?? nothing), error: `Could not read the page: ${why}`, tryAgain: true });
  let page: Read;
  try {
    page = await read(url, fetchPage, job.signal);
  } catch (err) {
    if (err instanceof NoPage) return unread(err.message);
    throw err;
  }
  const { head, recipe, sameAs } = page;
  const places = page.places.filter((p) => p.name.length <= MAX_VALUE).slice(0, MAX_PLACES);
  const title = recipe?.name ?? head.title ?? places[0]?.name;
  if (!title) return unread('it says nothing about itself');

  const problems: string[] = [];
  const attempt = async <T>(step: Promise<T>): Promise<T | undefined> => {
    try {
      return await step;
    } catch (err) {
      if (!(err instanceof NoUsableAnswer)) throw err;
      problems.push(err.message);
      return undefined;
    }
  };
  const caption = [head.title ?? title, head.description].filter(Boolean).join('\n');
  const material: Material = { platform: 'web', authorHandle: null, words: { caption, screen: '', speech: '' }, stills: [] };
  const image = head.image ?? pictureAt(recipe?.image ?? places[0]?.image ?? null, page.url);
  const dataWith = (more: Partial<PostData> & { titleFrom: Source }): PostData => {
    const { titleFrom, ...rest } = more;
    return { sources: { category: 'estimated', title: titleFrom, summary: 'estimated', tags: 'estimated' }, maybe: null, places: null, possible: [], page: { url: page.url, image }, ...rest };
  };
  const plain: ExtractionResult = { category: recipe ? 'recipe' : 'other', title: shorten(title, 60), summary: null, tags: [], data: dataWith({ titleFrom: 'website' }) };
  // Between two tries the site can put other words here, or send us on to somebody else's page.
  const about = fingerprint(page.url, caption);
  const { filed: kept, details: before, ...soFar } = (job.earlier?.data ?? {}) as PostData;
  let filed = kept?.about === about ? kept : undefined;
  if (!filed) {
    await job.keep(plain); // so that it has a name when Claude can't be reached
    const answer = await attempt(categorise(ask, material, job));
    filed = answer && { ...answer, about };
    if (filed) await job.keep({ ...plain, category: recipe ? 'recipe' : filed.sure ? filed.category : 'other', summary: filed.summary, tags: filed.tags, data: { ...plain.data, filed } });
  }
  /** The last step. The others are paid for by now, unless one of them failed: then a next try asks it again. */
  const finish = async (found: ExtractionResult): Promise<ExtractionResult> => {
    const data = found.data as PostData;
    if (filed) await job.keep({ ...found, data: { ...data, filed, ...(!problems.length && { details: null }) } });
    const details = filed && (await attempt(extractDetails(ask, material, found.category, data, job)));
    return { ...found, data: { ...data, ...(details && { details }) } satisfies PostData, ...(sameAs && { sameAs }), ...(problems.length && { error: problems.join('. ') }) };
  };
  if (job.earlier && kept && kept === filed && before === null) return finish({ ...job.earlier, data: soFar });
  const done = (result: Partial<ExtractionResult>) => finish({ ...plain, summary: filed?.summary ?? null, tags: filed?.tags ?? [], ...result });

  if (recipe) {
    const found = await attempt(extractRecipe(ask, { ...material, words: { caption: '', screen: '', speech: '' }, page: asText(recipe) }, job));
    if (found?.downgraded.length) console.warn('[evidence_downgrade]', { fields: found.downgraded.join(',') });
    return done({ data: dataWith({ titleFrom: 'website', ...(found && { recipe: found.recipe }) }) });
  }
  if (!filed) return done({});

  const titleFrom = !filed.title || names(caption, filed.title) ? 'website' : 'estimated';
  const own = { title: filed.title ?? plain.title };
  const itsOwn = places.filter((p) => isAbout(p, filed.category, filed.sure, caption));
  if (itsOwn.length) {
    const category = HAS_PLACES.includes(filed.category) ? filed.category : (itsOwn.find((p) => p.kind)?.kind ?? 'travel_spot');
    return done({ ...own, category, data: dataWith({ titleFrom, places: itsOwn.map((p) => asFound({ ...p, name: fullName(p.name, own.title ?? '', page.url) })) }) });
  }

  const [category, maybe] = filed.sure ? [filed.category, null] : ['other' as const, filed.category];
  const found = HAS_PLACES.includes(filed.category) ? await attempt(extractPlaces(ask, material, job)) : undefined;
  const named = found?.places.map(byWebsite) ?? null;
  // As with a caption: what was left open is settled once a place turns up in it.
  const settled = maybe && named?.some((p) => p.source === 'website');
  return done({ ...own, category: settled ? maybe : category, data: dataWith({ titleFrom, maybe: settled ? null : maybe, places: maybe && !settled ? null : named }) });
}

interface Read extends WebPage { /** Another address that turned out to be this page's own. */ sameAs?: string }

/**
 * The page, from the address the site prefers when there is one. A page can claim any address, and people's saves are
 * joined by it. So the other one has to be on the same site, and has to answer with the same title. The front page never
 * counts: broken sites name it on every page.
 */
async function read(address: string, fetchPage: FetchPage, signal: AbortSignal): Promise<Read> {
  const start = address.replace(/^http:/, 'https:');
  const page = await fetchPage(start, signal);
  const [here, there] = [identifyLink(start), page.head.canonical ? identifyLink(page.head.canonical) : null];
  if (!here || !there || there.platform !== 'web' || there.key === here.key || !page.head.title) return page;
  // Moved to another address, such as a page for signing in. Then this one speaks for that page.
  if (identifyLink(page.url)?.key !== here.key || siteOf(there.url) !== siteOf(start) || new URL(there.url).pathname === '/') return page;
  try {
    const own = await fetchPage(there.url.replace(/^http:/, 'https:'), signal);
    return identifyLink(own.url)?.key === there.key && own.head.title === page.head.title ? { ...own, sameAs: there.url } : page;
  } catch (err) {
    if (err instanceof NoPage) return page;
    throw err;
  }
}

/** "example.com", also for www.example.com. */
export const siteOf = (url: string): string => new URL(url).hostname.replace(/^www\./, '');

/** A restaurant with several branches may call one just "Covent Garden". The site's own name in front of it, as in the title, makes it whole. */
function fullName(name: string, title: string, url: string): string {
  const plain = (text: string) => normalise(text).replace(/[^\p{L}\p{N}]/gu, '');
  const front = title.toLowerCase().endsWith(` ${name.toLowerCase()}`) ? plain(title.slice(0, -name.length)) : '';
  return front.length > 1 && plain(siteOf(url)).startsWith(front) ? title : name;
}

/** Many sites put their own shop or hotel in the data of every page, also one about something else. */
function isAbout({ kind, name }: PagePlace, category: Category, sure: boolean, words: string): boolean {
  if (HAS_PLACES.includes(category)) return kind !== null || names(words, name);
  return kind !== null && (!sure || category === 'other');
}

const said = (value: string | null): Sourced | null => (value && value.length <= MAX_VALUE ? { value, source: 'website', from: 'website' } : null);
const asFound = ({ name, street, city, country }: PagePlace): FoundPlace => ({ name, source: 'website', evidence: name, from: 'website', city: said(city), country: said(country), area_hint: null, ...(said(street) && { address: said(street)! }) });

/** The page's title and description went in as a caption, so what they back is the page's. */
function byWebsite(place: FoundPlace): FoundPlace {
  const fromPage = <T extends { source: Source; from: Sourced['from'] }>(value: T): T => (value.source === 'creator' ? { ...value, source: 'website', from: 'website' } : value);
  const detail = (d: Sourced | null) => d && fromPage(d);
  return { ...fromPage(place), city: detail(place.city), country: detail(place.country), area_hint: detail(place.area_hint) };
}

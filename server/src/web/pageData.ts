/** What a web page says about itself: its title, description and picture, its one true address, and the places in its schema.org data. */
import { checkFetch } from '../lib/fetchPolicy.ts';
import { dataIn, imageOf, isNode, lines, list, plain, typesOf, type Node } from './recipeData.ts';

export interface PageHead {
  title: string | null;
  description: string | null;
  /** The picture the page gives for cards such as ours. */
  image: string | null;
  /** The address the site itself prefers for this page. Only a claim: see src/pipeline/webPage.ts. */
  canonical: string | null;
}

/** A place with a name and an address, in the page's own words. */
export interface PagePlace {
  name: string;
  /** Null for a shop or a business that could be anything. */
  kind: 'food_place' | 'travel_spot' | null;
  street: string | null;
  city: string | null;
  country: string | null;
  image: string | null;
}

const MAX_TITLE = 300;
const MAX_DESCRIPTION = 1000;
/** Longer than any real one. Keeps a page full of unclosed tags from taking minutes. */
const MAX_TAG = 5000;
const MAX_ADDRESS = 2000;
/** Each one is held against those before it. */
const MAX_PLACES = 100;

export function headOf(html: string, url: string): PageHead {
  const meta = new Map<string, string>();
  let canonical: string | null = null;
  let title: string | null = null;
  for (const { name, tag, end } of headTags(html)) {
    const is = attributes(tag);
    if (name === 'title') title ??= plain(html.slice(end, Math.min(end + MAX_TAG, after(html, '</title', end)))) || null;
    if (name === 'link' && is.get('rel')?.toLowerCase().split(/\s+/).includes('canonical')) canonical ??= is.get('href') ?? null;
    const key = (is.get('property') ?? is.get('name'))?.toLowerCase();
    const content = is.get('content');
    if (name === 'meta' && key && content && !meta.has(key)) meta.set(key, content);
  }
  const first = (...keys: string[]) => keys.map((key) => plain(meta.get(key) ?? '')).find(Boolean) ?? null;
  return {
    title: (first('og:title', 'twitter:title') ?? title)?.slice(0, MAX_TITLE).toWellFormed() ?? null,
    description: first('og:description', 'description', 'twitter:description')?.slice(0, MAX_DESCRIPTION).toWellFormed() ?? null,
    image: pictureAt(first('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'), url),
    canonical: canonical && absolute(plain(canonical), url),
  };
}

/** A picture's address, when it's one that the app may load: public, https and not from Instagram or TikTok. */
export function pictureAt(address: string | null, page: string): string | null {
  const at = address && absolute(address, page)?.replace(/^http:/, 'https:');
  return at && at.length <= MAX_ADDRESS && checkFetch(at, 'GET', { kind: 'web-page' }).allowed ? at : null;
}

const absolute = (address: string, page: string): string | null => (URL.canParse(address, page) ? new URL(address, page).toString() : null);

/** <title>, <meta> and <link> up to the body. By hand, for the same reason as in recipeData.ts. */
function* headTags(html: string): Generator<{ name: string; tag: string; end: number }> {
  const lower = html.toLowerCase();
  const body = after(lower, '<body', 0);
  for (let at = lower.indexOf('<'); at !== -1 && at < body; ) {
    const name = /^<(title|meta|link|script|style|!--)/.exec(lower.slice(at, at + 8))?.[1];
    if (name === '!--') at = after(lower, '-->', at);
    else if (name === 'script' || name === 'style') at = after(lower, `</${name}`, at);
    else if (name) {
      const end = tagEnd(html, at);
      yield { name, tag: html.slice(at, end), end };
      at = end - 1;
    }
    at = lower.indexOf('<', at + 1);
  }
}

const after = (text: string, what: string, from: number): number => {
  const at = text.indexOf(what, from);
  return at === -1 ? text.length : at;
};

/** Where a tag ends. A > between quotes doesn't count. */
function tagEnd(html: string, start: number): number {
  let quote = '';
  const last = Math.min(html.length, start + MAX_TAG);
  for (let i = start; i < last; i++) {
    const ch = html[i]!;
    if (quote) quote = ch === quote ? '' : quote;
    else if ((ch === '"' || ch === "'") && html[i - 1] === '=') quote = ch;
    else if (ch === '>') return i + 1;
  }
  return last;
}

const attributes = (tag: string): Map<string, string> =>
  new Map([...tag.matchAll(/([a-z][\w:-]{0,50})=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)].map(([, name, double, single, bare]) => [name!.toLowerCase(), double ?? single ?? bare ?? '']));

const FOOD = new Set(['Restaurant', 'FoodEstablishment', 'Bakery', 'BarOrPub', 'Brewery', 'CafeOrCoffeeShop', 'Distillery', 'FastFoodRestaurant', 'IceCreamShop', 'Winery', 'NightClub']);
const TRAVEL = new Set([
  'TouristAttraction', 'LandmarksOrHistoricalBuildings', 'Museum', 'ArtGallery', 'Park', 'NationalPark', 'Beach', 'Zoo', 'Aquarium', 'AmusementPark', 'BotanicalGarden', 'Garden', 'Castle', 'Church', 'PlaceOfWorship',
  'LodgingBusiness', 'Hotel', 'Hostel', 'Motel', 'Resort', 'SkiResort', 'BedAndBreakfast', 'Campground', 'VacationRental', 'DaySpa', 'HealthClub', 'MovieTheater', 'PerformingArtsTheater', 'MusicVenue', 'EventVenue', 'StadiumOrArena',
]);
const ANY = new Set(['LocalBusiness', 'Store', 'ShoppingCenter', 'BookStore', 'ClothingStore', 'FurnitureStore', 'HomeGoodsStore', 'GroceryStore', 'Florist', 'JewelryStore', 'ShoeStore', 'ToyStore', 'BeautySalon', 'HairSalon']);

/** Every place on the page that has a name and an address, each once. */
export function placesIn(html: string): PagePlace[] {
  const found: PagePlace[] = [];
  for (const node of dataIn(html).flat()) {
    if (found.length === MAX_PLACES) break;
    const types = typesOf(node);
    if (!types.some((t) => FOOD.has(t) || TRAVEL.has(t) || ANY.has(t))) continue;
    const name = lines(node.name)[0]?.split(' | ')[0]; // some put the page's whole title there
    const address = addressOf(node.address);
    if (!name || !address || found.some((p) => p.name.toLowerCase() === name.toLowerCase() && isSame(p.city, address.city) && isSame(p.street, address.street))) continue;
    found.push({ name, kind: types.some((t) => FOOD.has(t)) ? 'food_place' : types.some((t) => TRAVEL.has(t)) ? 'travel_spot' : null, ...address, image: imageOf(node) });
  }
  return found;
}

/** The same place, told twice in other words: "12 High St" and "12 High Street". The first number is the house, and a later one can be a postcode. */
function isSame(a: string | null, b: string | null): boolean {
  const house = (text: string) => /\b\d+\b/.exec(text)?.[0];
  return !a || !b || a.toLowerCase() === b.toLowerCase() || (house(a) !== undefined && house(a) === house(b));
}

/** Null when it says nothing about where. An address in one piece is only a street to us: which part is the city would be a guess. */
function addressOf(value: unknown): Pick<PagePlace, 'street' | 'city' | 'country'> | null {
  const [address] = list(value);
  if (!isNode(address)) {
    const street = lines(address)[0];
    return street ? { street, city: null, country: null } : null;
  }
  const { streetAddress, addressLocality, addressCountry } = address as Node;
  const [street, city, country] = [lines(streetAddress)[0] ?? null, lines(addressLocality)[0] ?? null, countryName(lines(isNode(addressCountry) ? addressCountry.name : addressCountry)[0])];
  return street || city ? { street, city, country } : null;
}

const COUNTRIES = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
/** "GB" is the United Kingdom. */
const countryName = (country: string | undefined): string | null => (country && /^[A-Za-z]{2}$/.test(country) ? (COUNTRIES.of(country.toUpperCase()) ?? null) : (country ?? null));

/** The schema.org data that sites put in their pages for search engines, and the recipe in it. Read as data: nothing in a page is run. */
import { isTooDeep, parseForJsonb } from '../lib/json.ts';

/** A recipe as its page gives it, in the page's own words. */
export interface PageRecipe {
  name: string;
  /** Everyone the page names as its author or publisher. */
  by: string[];
  /** Other pages of the author, such as an Instagram profile. */
  links: string[];
  /** "4 servings" */
  servings: string[];
  totalMinutes: number | null;
  ingredients: string[];
  steps: string[];
  image: string | null;
}

const MAX_LINES = 100;
const MAX_LINE = 500;
/** Of a line as the page has it, with its tags and codes. */
const MAX_RAW = 20 * MAX_LINE;
/** Of the authors, and of the publishers. Each can point at something large. */
const MAX_PEOPLE = 10;
const MAX_NAMES = 5;
const MAX_LINKS = 50;
/** Longer than any real tag. Keeps a page full of unclosed ones from taking minutes. */
export const MAX_TAG = 5000;

export type Node = Record<string, unknown>;

/** The first recipe on the page that has a name and ingredients. */
export function recipeIn(html: string): PageRecipe | null {
  for (const nodes of dataIn(html)) {
    for (const node of nodes) {
      if (!typesOf(node).includes('Recipe')) continue;
      const [name] = lines(node.name, 1);
      const ingredients = lines(node.recipeIngredient ?? node.ingredients);
      if (!name || !ingredients.length) continue;
      const people = peopleOf(node, nodes);
      return {
        name, by: people.flatMap((p) => lines(isNode(p) ? p.name : p, MAX_NAMES)).slice(0, MAX_NAMES),
        links: people.flatMap((p) => (isNode(p) ? [...lines(p.sameAs, MAX_LINKS), ...lines(p.url, MAX_LINKS)] : [])).slice(0, MAX_LINKS),
        servings: lines(node.recipeYield, MAX_NAMES), totalMinutes: minutes(node.totalTime), ingredients, steps: stepsIn(node.recipeInstructions), image: imageOf(node),
      };
    }
  }
  return null;
}

/** Its authors and publishers. Some are told elsewhere on the page, and only pointed at from here. */
function peopleOf(recipe: Node, nodes: Node[]): unknown[] {
  const idOf = (p: unknown) => (isNode(p) && typeof p['@id'] === 'string' ? p['@id'] : '');
  const people = [recipe.author, recipe.publisher].flatMap((p) => list(p).slice(0, MAX_PEOPLE));
  const wanted = new Set(people.map(idOf).filter(Boolean));
  const told = new Map<string, Node>();
  const both = (a: Node, b: Node | undefined): Node => ({ name: a.name ?? b?.name, sameAs: a.sameAs ?? b?.sameAs, url: a.url ?? b?.url });
  for (const node of nodes) if (wanted.has(idOf(node))) told.set(idOf(node), both(node, told.get(idOf(node))));
  return people.map((p) => (isNode(p) ? both(p, told.get(idOf(p))) : p));
}

/** The objects in each of the page's data scripts. */
export const dataIn = (html: string): Node[][] => scriptsIn(html).map((json) => nodesIn(parsed(json)));

/** "Recipe", also when it's written as an address. */
export const typesOf = (node: Node): string[] => list(node['@type']).flatMap((t) => (typeof t === 'string' ? t.replace(/^https?:\/\/schema\.org\//, '') : []));

export const imageOf = ({ image }: Node): string | null => {
  const [first] = list(image);
  return lines(isNode(first) ? (first.url ?? first.contentUrl) : first, 1)[0] ?? null;
};

/** The text of each data script. By hand, because a page full of unclosed tags would keep a regular expression busy for minutes. */
function scriptsIn(html: string): string[] {
  const lower = lowerCase(html);
  const found: string[] = [];
  for (let at = lower.indexOf('<script'); at !== -1; ) {
    const end = lower.indexOf('</script', at);
    if (end === -1) break;
    const tag = lower.slice(at, Math.min(end, at + MAX_TAG)).split('>', 1)[0]!;
    if (at + tag.length < end && /\btype\s*=\s*["']?application\/ld\+json\b/.test(tag)) found.push(html.slice(at + tag.length + 1, end));
    at = lower.indexOf('<script', end);
  }
  return found;
}

/** Only A to Z, so that every letter stays in its place: the İ of İstanbul gets longer in lower case. */
export const lowerCase = (html: string): string => html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());

function parsed(json: string): unknown {
  if (isTooDeep(json)) return null;
  try {
    return parseForJsonb(json.trim().replace(/^<!--|-->$/g, '').replace(/[\u0000-\u001f]/g, ' ')); // line breaks inside strings are common, and not allowed
  } catch {
    return null; // some sites write it wrong
  }
}

export const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
export const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Every object in it, however deep the site has put the recipe. */
function nodesIn(value: unknown, depth = 0): Node[] {
  if (depth > 8) return [];
  if (Array.isArray(value)) return value.flatMap((v) => nodesIn(v, depth + 1));
  return isNode(value) ? [value, ...Object.values(value).flatMap((v) => (typeof v === 'object' ? nodesIn(v, depth + 1) : []))] : [];
}

/** Plain lines of text, without tags and codes such as &amp;. At most this many. */
export function lines(value: unknown, most = MAX_LINES): string[] {
  const found: string[] = [];
  for (const v of list(value)) {
    if (found.length === most) break;
    const line = typeof v === 'string' || typeof v === 'number' ? plain(String(v).slice(0, MAX_RAW)).slice(0, MAX_LINE).toWellFormed() : '';
    if (line) found.push(line);
  }
  return found;
}

/** Text, a list of texts, or steps that can be grouped in sections. */
function stepsIn(value: unknown, depth = 0): string[] {
  const found: string[] = [];
  for (const v of depth > 4 ? [] : list(value)) {
    if (found.length >= MAX_LINES) break;
    if (typeof v === 'string') found.push(...lines(v.replace(/<\/(?:p|li)>|<br\s*\/?>/gi, '\n').split('\n')));
    else if (isNode(v)) found.push(...(v.itemListElement ? stepsIn(v.itemListElement, depth + 1) : lines(v.text ?? v.name)));
  }
  return found.slice(0, MAX_LINES);
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', eacute: 'é', egrave: 'è', ntilde: 'ñ', ccedil: 'ç', ouml: 'ö', uuml: 'ü', auml: 'ä' };
export function plain(text: string): string {
  const decoded = (t: string) => t.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+\d*));/gi, (all, hex?: string, decimal?: string, name?: string) => {
    if (name) return NAMED[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code).toWellFormed() : ' ';
  });
  return decoded(decoded(text)).replace(/<[^<>]*>/g, ' ').replace(/[\s\0]+/g, ' ').trim(); // twice: &amp;frac12; is common. Postgres takes no \0
}

/** "PT1H15M" is 75. */
function minutes(value: unknown): number | null {
  const [, days, hours, mins] = /^P(?:(\d{1,3})D)?(?:T(?:(\d{1,4})H)?(?:(\d{1,5})M)?(?:[\d.]+S)?)?$/i.exec(typeof value === 'string' ? value.trim() : '') ?? [];
  return Number(days ?? 0) * 1440 + Number(hours ?? 0) * 60 + Number(mins ?? 0) || null;
}

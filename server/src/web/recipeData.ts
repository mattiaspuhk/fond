/** The schema.org data that sites put in their pages for search engines, and the recipe in it. Read as data: nothing in a page is run. */
import { parseForJsonb } from '../lib/json.ts';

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

export type Node = Record<string, unknown>;

/** Every recipe on the page that has a name and ingredients. */
export function recipesIn(html: string): PageRecipe[] {
  const found: PageRecipe[] = [];
  for (const nodes of dataIn(html)) {
    const byId = new Map(nodes.flatMap((n) => (typeof n['@id'] === 'string' && Object.keys(n).length > 1 ? [[n['@id'], n] as const] : [])));
    for (const node of nodes) {
      if (!typesOf(node).includes('Recipe')) continue;
      const people = [...list(node.author), ...list(node.publisher)].map((p) => (isNode(p) && typeof p['@id'] === 'string' ? { ...byId.get(p['@id']), ...p } : p));
      const recipe: PageRecipe = {
        name: lines(node.name)[0] ?? '',
        by: people.flatMap((p) => (isNode(p) ? lines(p.name) : lines(p))),
        links: people.flatMap((p) => (isNode(p) ? [...lines(p.sameAs), ...lines(p.url)] : [])),
        servings: lines(node.recipeYield), totalMinutes: minutes(node.totalTime),
        ingredients: lines(node.recipeIngredient ?? node.ingredients), steps: stepsIn(node.recipeInstructions), image: imageOf(node),
      };
      if (recipe.name && recipe.ingredients.length) found.push(recipe);
    }
  }
  return found;
}

/** The objects in each of the page's data scripts. */
export const dataIn = (html: string): Node[][] => scriptsIn(html).map((json) => nodesIn(parsed(json)));

/** "Recipe", also when it's written as an address. */
export const typesOf = (node: Node): string[] => list(node['@type']).map((t) => String(t).replace(/^https?:\/\/schema\.org\//, ''));

export const imageOf = ({ image }: Node): string | null => {
  const [first] = list(image);
  return lines(isNode(first) ? (first.url ?? first.contentUrl) : first)[0] ?? null;
};

/** The text of each data script. By hand, because a page full of unclosed tags would keep a regular expression busy for minutes. */
function scriptsIn(html: string): string[] {
  const lower = html.toLowerCase();
  const found: string[] = [];
  for (let at = lower.indexOf('<script'); at !== -1; ) {
    const [start, end] = [lower.indexOf('>', at) + 1, lower.indexOf('</script', at)];
    if (!start || end === -1) break;
    if (start <= end && /\btype\s*=\s*["']?application\/ld\+json\b/.test(lower.slice(at, start))) found.push(html.slice(start, end));
    at = lower.indexOf('<script', end);
  }
  return found;
}

function parsed(json: string): unknown {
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

/** Plain lines of text, without tags and codes such as &amp;. */
export const lines = (value: unknown): string[] =>
  list(value).filter((v) => typeof v === 'string' || typeof v === 'number').map((v) => plain(String(v)).slice(0, MAX_LINE)).filter(Boolean).slice(0, MAX_LINES);

/** Text, a list of texts, or steps that can be grouped in sections. */
function stepsIn(value: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  return list(value).flatMap((v) => {
    if (typeof v === 'string') return v.replace(/<\/(?:p|li)>|<br\s*\/?>/gi, '\n').split('\n').flatMap((line) => lines(line));
    if (!isNode(v)) return [];
    return v.itemListElement ? stepsIn(v.itemListElement, depth + 1) : lines(v.text ?? v.name);
  }).slice(0, MAX_LINES);
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', eacute: 'é', egrave: 'è', ntilde: 'ñ', ccedil: 'ç', ouml: 'ö', uuml: 'ü', auml: 'ä' };
export function plain(text: string): string {
  const decoded = (t: string) => t.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+\d*));/gi, (all, hex?: string, decimal?: string, name?: string) => {
    if (name) return NAMED[name] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code).toWellFormed() : ' ';
  });
  return decoded(decoded(text)).replace(/<[^<>]*>/g, ' ').replace(/\s+/g, ' ').trim(); // twice: &amp;frac12; is common
}

/** "PT1H15M" is 75. */
function minutes(value: unknown): number | null {
  const [, days, hours, mins] = /^P(?:(\d{1,3})D)?(?:T(?:(\d{1,4})H)?(?:(\d{1,5})M)?(?:[\d.]+S)?)?$/i.exec(typeof value === 'string' ? value.trim() : '') ?? [];
  return Number(days ?? 0) * 1440 + Number(hours ?? 0) * 60 + Number(mins ?? 0) || null;
}

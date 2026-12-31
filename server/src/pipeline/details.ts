/**
 * What makes a post worth coming back to, besides its name: a line for its card, a short description, and what it says
 * about ordering, prices, times and getting there. All of it in our words, and nothing in it that the post doesn't say.
 */
import { z } from 'zod';
import type { Category } from '../lib/categories.ts';
import { backsNumbers, holdsNumbers } from './amounts.ts';
import type { AskClaude, Question } from './claude.ts';
import { names, normalise, type Source } from './evidence.ts';
import type { FoundPlace } from './places.ts';
import { DATA_RULE, MEDIA, postAsData, shorten, WEB_NOTE, type From, type Material, type Words } from './post.ts';

/** In the order they are shown. */
export const TIP_KINDS = ['why', 'get', 'price', 'when', 'booking', 'getting_there', 'good_to_know'] as const;
export type TipKind = (typeof TIP_KINDS)[number];

const MAX_LINE = 80;
const MAX_ABOUT = 320;
/** Short and in our words, so what's kept isn't a copy of what someone said. */
const MAX_TIP = 140;
const MAX_TIPS = 24;

const Claimed = z.object({
  line: z.string().nullable(),
  about: z.string().nullable(),
  tips: z.array(z.object({ kind: z.enum(TIP_KINDS), text: z.string(), place: z.string().nullable(), evidence: z.string() })),
});
export type ClaimedDetails = z.infer<typeof Claimed>;

/** One thing worth knowing. */
export interface Tip {
  kind: TipKind;
  text: string;
  /** The found place it is about, when the post has several. */
  place: string | null;
  source: Source;
  /** Where it was said. The words themselves aren't kept. */
  from: From;
}

/** In extractions.data. line and about are null when the post says too little. */
export interface Details { line: string | null; about: string | null; tips: Tip[] }

const SYSTEM = `You write down what is useful in a social media post, for someone who saved it and comes back weeks later to use it. They see your words and not the post. You get its words: the caption, the words shown on screen in its video, and the words spoken. Speech was written down by a computer, which can mishear. <places> lists the places that were found in it.

${DATA_RULE}

Write in English, in plain words of your own, about the place, dish or thing itself. Never mention the post, its words, the caption, the video, or who made it, what they are like or what they think, and never say what is missing: "Go before 7", not "The post suggests going before 7". No emoji, no exclamation marks, and no praise that says nothing, such as "amazing" or "must-visit".

Only use what the words inside the tags say. Don't fill in what you know or expect: "a new tray comes out of the oven" doesn't say of what, and "magnetic" doesn't say that no drilling is needed. When you aren't sure what a word means, leave it out.

line: the one thing that makes it worth it, for a small card that already shows its name and city. 60 characters at most, without a full stop. The thing itself, such as "Garlic prawns, then a steak sandwich" or "Free roof terrace over the river", not "A great seafood restaurant". For a list of places or things, what they have in common. Don't repeat the name or the city. null when the words give nothing.

about: what it is and why someone would go, cook, buy or do it. One or two short sentences, 200 characters at most. What is in the tips doesn't belong here: no list of dishes, pieces or stops, and no prices, times, booking or way there. null when the words say nothing about it.

tips: what helps someone act on it, the most useful first. One thing in each. A tip may repeat what line says. An empty list is a good answer.
- kind:
  - why: what one of several places is worth going for. At most one for each place, and only when <places> has more than one.
  - get: what to order, see, do, buy or wear. For clothes, always the pieces. For something for the home, what to buy. For meals or a routine, one for each part of the day with everything in it. Never a route or an order of places.
  - price: what it costs, or that it is free.
  - when: the best time or season, opening times, how long to stay, or its hour in a plan for a day.
  - booking: whether and how to book, queue or get tickets.
  - getting_there: how to get there, where to park, the way in, or a postcode.
  - good_to_know: other practical advice.
- text: a short phrase, 100 characters at most, with every number, price, time and postcode exactly as the words give it. Don't repeat the name of the place.
- place: the place it is about, spelled as in <places>, when there are several and it is about one of them. Otherwise null.
- evidence: the exact words inside the tags that say it, copied character for character from one spot, as short as possible but with every number that is in your text.

Leave out an address or neighbourhood, questions to whoever reads it, and anything that asks people to follow, like, comment, share, tag or buy.`;

const RECIPE = `

This post is a recipe. Its ingredients, amounts, servings, times and steps are written down elsewhere, so leave them out of the tips. What remains is advice, such as what to swap, what goes wrong, how to keep it or what to serve it with.`;

/** What the step before found. */
export interface FoundPlaces { places: Pick<FoundPlace, 'name' | 'source'>[] | null; possible: Pick<FoundPlace, 'name'>[] }

export async function extractDetails(ask: AskClaude, post: Material, category: Category, found: FoundPlaces, call: Pick<Question<unknown>, 'signal' | 'mayPay' | 'recordUsage'>): Promise<Details> {
  const isPage = post.platform === 'web';
  const claimed = await ask({
    // The pictures are left out: they say what something looks like, which the summary has, and cost ten times as much as the words.
    step: 'details', system: SYSTEM + (category === 'recipe' ? RECIPE : '') + (isPage ? WEB_NOTE : ''), user: postAsData({ ...post, stills: [], places: named(found) }),
    schema: Claimed, effort: 'medium', ...call,
  });
  return checkDetails(post.words, claimed, found, isPage);
}

/** Those that somebody named. */
const named = ({ places }: FoundPlaces): string[] => (places ?? []).filter((p) => p.source !== 'estimated').map((p) => p.name);

/** Leaves out whatever the post's own words don't back. It checks quotes, numbers and names, not meaning. */
export function checkDetails(words: Words, { line, about, tips }: ClaimedDetails, found: FoundPlaces, isPage = false): Details {
  const known = named(found);
  // Only we thought of these. Without a "probably" next to them, their names would read as facts.
  const guessed = [...(found.places ?? []), ...found.possible].map((p) => p.name).filter((name) => !known.includes(name));
  const all = MEDIA.map((m) => words[m]).join('\n');
  const isBacked = (text: string) => !ABOUT_THE_POST.test(text) && holdsNumbers(all, text) && holdsNames(all, text) && !guessed.some((name) => names(text, name));
  /** Sentence by sentence, so that one that isn't backed doesn't take the others with it. */
  const said = (text: string | null, max: number): string | null => shorten((text ?? '').split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim() && isBacked(sentence)).join(' '), max) || null;
  const aboutOne = (place: string | null): string | null => {
    if (!place || known.length < 2) return null;
    return known.find((name) => normalise(name) === normalise(place)) ?? known.find((name) => names(name, place) || names(place, name)) ?? null;
  };
  const seen = new Set<string>();
  const checked = tips.flatMap(({ kind, text, place, evidence }): Tip[] => {
    const from = MEDIA.find((m) => backsNumbers(words[m], evidence, text));
    const about = aboutOne(place);
    const key = normalise(`${about ?? ''} ${text}`);
    // With one place, "why" is what the description says.
    if (!text.trim() || !from || !isBacked(text) || seen.has(key) || (kind === 'why' && !about)) return [];
    seen.add(key);
    return [{ kind, text: shorten(text.trim().replace(/(?<=[^.])\.$/, ''), MAX_TIP), place: about, ...(isPage ? { source: 'website', from: 'website' } : { source: 'creator', from }) }];
  }).slice(0, MAX_TIPS);
  return { line: said(line, MAX_LINE)?.replace(/(?<=[^.])\.$/, '') ?? null, about: said(about, MAX_ABOUT), tips: checked.sort((a, b) => TIP_KINDS.indexOf(a.kind) - TIP_KINDS.indexOf(b.kind)) };
}

/** "The words say…", which is no use to someone who doesn't see them. */
const ABOUT_THE_POST = /\b(?:the|this) (?:writer|creator|narrator)\b|\b(?:the|this) (?:words|post|caption|video|reel|page|poster|speaker|author)s? (?:\w+ )?(?:say|call|feature|describe|recommend|suggest|show|mention|give|name|list|note|do|think)(?:s|es|n't|esn't)?\b/i;
/** Letters that aren't Latin. Names in these are written another way in English, so they can't be compared. */
const OTHER_LETTERS = /(?!\p{Script=Latin})\p{L}/u;
const start = (word: string): string => [...word].slice(0, 4).join('');

/**
 * False when a sentence of ours has a name in it that the post doesn't: a word with a capital that isn't its first, or
 * with a letter English doesn't have. Claude knows what is sold where, and says so when the post doesn't. Beginnings are
 * compared, because "Tallinnas" is Tallinn. A name in plain letters at the start of a sentence gets through.
 */
function holdsNames(theirs: string, ours: string): boolean {
  if (OTHER_LETTERS.test(normalise(theirs))) return true;
  const wordsIn = (text: string) => text.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const said = new Set(wordsIn(normalise(theirs)).map(start));
  return wordsIn(ours).every((word, i) => {
    const isName = (i > 0 && /^\p{Lu}/u.test(word) && word !== 'I') || /[^\x00-\x7f]/.test(word);
    return !isName || said.has(start(normalise(word)));
  });
}

export const hasWords = (words: Words): boolean => MEDIA.some((m) => words[m].trim());

/** Of two readings of one post, the one that found more. */
export function fullerDetails(now?: Details | null, before?: Details | null): Details | null | undefined {
  if (!now || !before) return now ?? before;
  return before.tips.length > now.tips.length || (!now.about && before.about) ? before : now;
}

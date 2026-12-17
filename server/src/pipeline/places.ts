/** Steps 2 and 3: the places a caption names, and a check in code of what the creator really said. */
import { z } from 'zod';
import type { AskClaude, Question } from './claude.ts';
import { isBackedBy, names, type Source } from './evidence.ts';
import { DATA_RULE, postAsData, type ReadablePost } from './post.ts';

const MAX_PLACES = 20;

const Claimed = z.enum(['creator', 'estimated']);
const Detail = z.object({ value: z.string(), source: Claimed }).nullable();
const ClaimedPlace = z.object({
  name: z.string(),
  source: Claimed,
  evidence: z.string().nullable(),
  city: Detail,
  country: Detail,
  area_hint: Detail,
});
const ClaimedPlaces = z.object({ places: z.array(ClaimedPlace) });
export type ClaimedPlace = z.infer<typeof ClaimedPlace>;

const SYSTEM = `You list the places a social media post recommends, so they can be found on a map later. You get the post's caption and sometimes its author's handle. You can't see the photo or video.

${DATA_RULE}

A place is one specific spot someone could go to: a restaurant, bar, shop, hotel, museum, sight, beach, lake, park, market or trail. A city, region or country on its own is not a place. It belongs in a place's city, country or area_hint.

- List every place the caption recommends, in its order, ${MAX_PLACES} at most, each once.
- Leave out places mentioned only to say where something is, what you can see from it, or what it is compared to.
- If the caption names no specific place, return an empty list. Never work one out from the dish, the scenery, the mood or the author.

For each place:
- name: copied from the caption, in its own language and spelling, without emoji, # or @.
- source: "creator" when the caption names the place, otherwise "estimated".
- evidence: the exact words of the caption that name it, copied character for character and as short as possible. null when estimated.
- city, country: spelled as the caption spells them when it names them. Otherwise the usual English name. A district is an area_hint, not a city.
- area_hint: a neighbourhood, street, landmark or region that helps find it, such as "Soho" or "near Shibuya station".
- Each of these three has its own source: "creator" when the caption itself says it, about this place or about the whole post, and "estimated" when you worked it out. null when you don't know. A place with a common name and no other clue gets null, not your best guess.`;

/** A value with where it came from. */
export interface Sourced { value: string; source: Source }

/** One place in extractions.data. Maps onto a post_places row once places are matched on a map. */
export interface FoundPlace {
  name: string;
  source: Source;
  /** The creator's words that name it. Null when estimated. */
  evidence: string | null;
  city: Sourced | null;
  country: Sourced | null;
  area_hint: Sourced | null;
}

export async function extractPlaces(ask: AskClaude, post: ReadablePost, caption: string, call: Pick<Question<unknown>, 'signal' | 'recordUsage'>) {
  const { places } = await ask({ step: 'places', system: SYSTEM, user: postAsData(post, caption), schema: ClaimedPlaces, effort: 'medium', ...call });
  return checkPlaces(caption, places);
}

/**
 * Keeps the label "creator" only where the caption backs it up. `downgraded` names what lost it, never
 * the values, so it can be logged.
 */
export function checkPlaces(caption: string, claimed: ClaimedPlace[]): { places: FoundPlace[]; downgraded: string[] } {
  const downgraded: string[] = [];
  const check = (field: string, source: Source, backed: boolean): Source => {
    if (source !== 'creator' || backed) return source;
    downgraded.push(field);
    return 'estimated';
  };
  const named = claimed.filter((p) => p.name.trim()).slice(0, MAX_PLACES);

  const places = named.map((p): FoundPlace => {
    const about = textAbout(caption, p.name, named.map((other) => other.name));
    const detail = (field: string, d: ClaimedPlace['city']): Sourced | null =>
      d?.value.trim() ? { value: d.value.trim(), source: check(field, d.source, names(withoutLookalikes(about, d.value), d.value)) } : null;
    // A clumsy quote doesn't matter when the caption holds the name itself. Then the name is the quote.
    const quote = [p.evidence, p.name].find((q) => isBackedBy(caption, q, p.name))?.trim() ?? null;
    const source = check('name', p.source, quote !== null);
    return {
      name: p.name.trim(), source, evidence: source === 'creator' ? quote : null,
      city: detail('city', p.city), country: detail('country', p.country), area_hint: detail('area_hint', p.area_hint),
    };
  });
  return { places, downgraded };
}

/** The caption without the lines that are about another place, so "Atelier Brume, Paris" says nothing about Kolm Coffee. */
const textAbout = (caption: string, name: string, all: string[]): string =>
  caption.split(/\r?\n/).filter((line) => names(line, name) || !all.some((other) => names(line, other))).join('\n');

/** Leaves out names that only contain the value: "New York" for York, 東京都 (Tokyo) for 京都 (Kyoto). */
function withoutLookalikes(text: string, value: string): string {
  const noNew = /^\s*new\s/i.test(value) ? text : text.replace(/(?<!\p{L})new\s+\p{L}+/giu, ' ');
  return value.includes('東京') ? noNew : noNew.replaceAll('東京都', '東京');
}

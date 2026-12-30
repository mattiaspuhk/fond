/** The places a post names or shows, and a check in code of what the creator really said. */
import { z } from 'zod';
import type { AskClaude, Question } from './claude.ts';
import { isBackedBy, names, type Source } from './evidence.ts';
import { DATA_RULE, MEDIA, postAsData, SHOWN_TOGETHER, VIDEO_DATA_RULE, WEB_NOTE, type From, type Material, type Medium, type Words } from './post.ts';

const MAX_PLACES = 20;
/** The quote shows where a name came from. It isn't a way to keep what someone said. */
const MAX_QUOTE = 100;
/** Longer than any real name, city or area. Anything longer is something else, and isn't kept. */
const MAX_VALUE = 100;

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
const SeenPlaces = z.object({ places: z.array(ClaimedPlace.extend({ sure: z.enum(['certain', 'likely', 'unsure']) })) });

const A_PLACE = `A place is one specific spot someone could go to: a restaurant, bar, shop, hotel, museum, sight, beach, lake, park, market or trail. A city, region or country on its own is not a place. It belongs in a place's city, country or area_hint.`;

const FROM_CAPTION = `You list the places a social media post recommends, so they can be found on a map later. You get the post's caption and sometimes its author's handle. You can't see the photo or video.

${DATA_RULE}

${A_PLACE}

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

const FROM_VIDEO = `You list the places a social media video recommends, so they can be found on a map later. You get stills from the video in order. With them come the words shown on screen, the words spoken, and sometimes the post's caption and its author's handle. Speech was written down by a computer, which can mishear names.

${VIDEO_DATA_RULE}

${A_PLACE}

List every place the video recommends or is filmed at, in its order, ${MAX_PLACES} at most, each once. There are two ways to know one:
- Named: the caption, the on-screen words or the speech name it.
- Recognised: no words name it, but a still shows something that exists in only one place, such as a famous building or an unmistakable mountain, and you know which.

Leave out:
- anything you'd have to guess from its type or mood: a lake among mountains, a white village, a beach, a dish, a café's interior. An empty list is a good answer, and a wrong place is worse than none.
- places mentioned only to say where something is, what can be seen from it, or what it is compared to
- shops and signs that only happen to be seen, such as a sign passed in the street. A name being readable doesn't make it a recommendation: the video has to be about the place or point it out.
- names in song lyrics, spoken or on screen
- whoever made the video. A handle on screen is usually theirs.

For each place:
- name: when named, copied in its own language and spelling, without emoji, # or @. Speech can mishear a name: if the caption or the screen spells it differently from the speech, copy their spelling. When recognised, its usual name.
- source: "creator" when named, "estimated" when recognised.
- evidence: the exact words inside the tags that name it, copied character for character and as short as possible. null when recognised.
- sure: how sure you are that it is this exact place. "certain" when named, also when the speech spells the name differently, or when you'd recognise it anywhere. "likely" when another place could look the same.
- city, country: spelled as the words spell them when they name them. Otherwise the usual English name. A district is an area_hint, not a city.
- area_hint: a neighbourhood, street, landmark or region that helps find it, such as "Soho" or "near Shibuya station".
- Each of these three has its own source: "creator" when the words inside the tags say it, about this place or about the whole video, and "estimated" when you worked it out. null when you don't know. A place with a common name and no other clue gets null, not your best guess.`;

/** A value with where it came from. */
export interface Sourced {
  value: string;
  source: Source;
  /** Where it was said. Null when estimated. */
  from: From | null;
}

/** One place in extractions.data. Maps onto a post_places row once places are matched on a map. */
export interface FoundPlace {
  name: string;
  source: Source;
  /** The words that name it. Null when estimated. */
  evidence: string | null;
  /** Where those words are. Null when estimated. */
  from: From | null;
  city: Sourced | null;
  country: Sourced | null;
  area_hint: Sourced | null;
  /** Street and number. Only a web page's data gives it. */
  address?: Sourced;
}

/** `possible` holds places the pictures may show, but that could as well be somewhere else. */
export async function extractPlaces(ask: AskClaude, post: Material, call: Pick<Question<unknown>, 'signal' | 'mayPay' | 'recordUsage'>): Promise<ReturnType<typeof checkPlaces> & { possible: FoundPlace[] }> {
  const question = { step: 'places', user: postAsData(post), effort: 'medium' as const, ...call };
  if (!post.stills.length) return { ...checkPlaces(post.words, (await ask({ ...question, system: FROM_CAPTION + (post.platform === 'web' ? WEB_NOTE : ''), schema: ClaimedPlaces })).places), possible: [] };
  const { places } = await ask({ ...question, system: FROM_VIDEO, schema: SeenPlaces });
  const all = places.map((p) => p.name);
  const sure = checkPlaces(post.words, places.filter((p) => p.sure === 'certain'), all);
  const likely = checkPlaces(post.words, places.filter((p) => p.sure === 'likely'), all);
  return { ...sure, possible: likely.places.map((p) => ({ ...p, source: 'estimated' as const, evidence: null, from: null })) };
}

/**
 * Keeps the label "creator" only where the creator's words back it up. `downgraded` names what lost it, never
 * the values, so it can be logged. `everyName` holds the places Claude was less sure of too: words about them
 * aren't about these.
 */
export function checkPlaces(words: Words, claimed: ClaimedPlace[], everyName = claimed.map((p) => p.name)): { places: FoundPlace[]; downgraded: string[] } {
  const downgraded: string[] = [];
  const check = (field: string, source: Source, from: Medium | undefined): Pick<Sourced, 'source' | 'from'> => {
    if (source === 'creator' && !from) downgraded.push(field);
    return source === 'creator' && from ? { source, from } : { source: 'estimated', from: null };
  };
  const fits = (value: string | undefined): value is string => Boolean(value) && [...value!].length <= MAX_VALUE;
  const named = claimed.filter((p) => fits(p.name.trim())).slice(0, MAX_PLACES);
  const all = [...new Set([...named.map((p) => p.name), ...everyName])].filter((name) => name.trim());

  const places = named.map((p): FoundPlace => {
    const detail = (field: string, d: ClaimedPlace['city']): Sourced | null => {
      const value = d?.value.trim();
      if (!d || !fits(value)) return null;
      return { value, ...check(field, d.source, MEDIA.find((m) => names(withoutLookalikes(textAbout(words[m], m, p.name, all, value), value), value))) };
    };
    // A clumsy or long quote doesn't matter when the creator's words hold the name itself. Then the name is the quote.
    const quotes = [p.evidence, p.name].filter((q) => q !== null && q.length <= MAX_QUOTE) as string[];
    const found = MEDIA.flatMap((from) => quotes.filter((q) => isBackedBy(words[from], q, p.name)).map((quote) => ({ from, quote: quote.trim() })))[0];
    const { source, from } = check('name', p.source, found?.from);
    return {
      name: p.name.trim(), source, evidence: from ? found!.quote : null, from,
      city: detail('city', p.city), country: detail('country', p.country), area_hint: detail('area_hint', p.area_hint),
    };
  });
  return { places, downgraded };
}

/**
 * The text without the lines that are about another place, so "Atelier Brume, Paris" says nothing about Kolm
 * Coffee. A still that shows both, "Kolm Coffee · Atelier Brume, Paris", is one line of on-screen text. There
 * only the pieces that name this place and no other count. Names inside this one ("Bao" in "Bao Bar") or inside
 * the value ("Louvre" in "next to the Louvre") aren't other places here.
 */
function textAbout(text: string, medium: Medium, name: string, all: string[], value: string): string {
  const others = all.filter((other) => !names(name, other) && !names(value, other));
  return text.split(/\r?\n/).flatMap((line) => {
    if (!names(line, name)) return all.some((other) => names(line, other)) ? [] : [line];
    if (medium !== 'screen' || !others.some((other) => names(line, other))) return [line];
    return line.split(SHOWN_TOGETHER).filter((piece) => names(piece, name) && !others.some((other) => names(piece, other)));
  }).join('\n');
}

/** Leaves out names that only contain the value: "New York" for York, 東京都 (Tokyo) for 京都 (Kyoto). */
function withoutLookalikes(text: string, value: string): string {
  const noNew = /^\s*new\s/i.test(value) ? text : text.replace(/(?<!\p{L})new\s+\p{L}+/giu, ' ');
  return value.includes('東京') ? noNew : noNew.replaceAll('東京都', '東京');
}

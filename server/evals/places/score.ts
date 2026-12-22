/** Marks one extraction against the answers written by hand. Pure, so the marking itself is tested. */
import type { ExtractionResult } from '../../src/jobs/extractPost.ts';
import type { PostData } from '../../src/pipeline/postExtractor.ts';
import { containsWords, normalise, type Source } from '../../src/pipeline/evidence.ts';
import type { FoundPlace } from '../../src/pipeline/places.ts';
import type { Medium } from '../../src/pipeline/post.ts';
import type { FakeVideo } from './makeVideo.ts';

interface ExpectedDetail { value: string | string[]; source: Source }

export interface ExpectedPlace {
  /** First the best answer, then other names that are just as right. */
  name: string | string[];
  source: Source;
  /** Where the creator says it. Left out: not marked. */
  from?: Medium;
  /** null: nobody can know it from the post. Left out: not marked. */
  city?: ExpectedDetail | null;
  country?: ExpectedDetail | null;
  area_hint?: ExpectedDetail | null;
  /** Fine to find and fine to miss. */
  optional?: boolean;
}

export interface Case {
  id: string;
  /** "real": a recorded Instagram post. "FAKE": a caption or video we made up. */
  kind: 'real' | 'FAKE';
  about: string;
  /** video is the ID of a real reel, which stays out of the repo, or the script for a FAKE one. */
  input: { fixture?: string; platform?: string; author?: string; caption?: string; video?: string | FakeVideo };
  /** More than one category when people could fairly disagree. title: whose the title may be. Left out: not marked. */
  expected: { category: string[]; places: ExpectedPlace[]; title?: Source };
}

export interface Score {
  categoryRight: boolean;
  expectedPlaces: number;
  foundPlaces: number;
  /** Places nobody asked for, by name. */
  extra: string[];
  expectedCities: number;
  rightCities: number;
  /** Wrong cities, countries and areas, guesses included. */
  wrongDetails: string[];
  /** Labelled as the creator's, but the answers say nothing about this value. Check by eye. */
  unchecked: string[];
  /** Labelled as the creator's when the creator didn't write it. The target is zero. */
  mislabels: string[];
  /** The creator did write it, but it's labelled as an estimate. Safe, but less useful. */
  undersold: string[];
  /** Really the creator's, but said to come from another part of the post. */
  wrongFrom: string[];
  /** Places the video may show, by whether they're in the answers. Never counted as found. */
  possible: { right: string[]; wrong: string[] };
}

const list = (v: string | string[]) => (Array.isArray(v) ? v : [v]);
/** The answer, perhaps with more around it. Not a piece of it: "Bar" isn't "Bar Sirocco". */
const oneOf = (got: string, wanted: string | string[]) => list(wanted).some((w) => containsWords(got, w));

export function score(expected: Case['expected'], result: Pick<ExtractionResult, 'category' | 'data' | 'error'> & { title?: string | null }): Score {
  const data = result.data as PostData | null;
  const got = [...(data?.places ?? [])];
  const known = (p: FoundPlace) => expected.places.some((want) => oneOf(p.name, want.name));
  const must = expected.places.filter((p) => !p.optional);
  const s: Score = {
    // No answer isn't the answer "other".
    categoryRight: expected.category.includes(result.category) && !(result.error && !result.data),
    expectedPlaces: must.length, foundPlaces: 0, extra: [],
    expectedCities: must.filter((p) => p.city).length, rightCities: 0, wrongDetails: [], unchecked: [], mislabels: [], undersold: [], wrongFrom: [],
    possible: { right: (data?.possible ?? []).filter(known).map((p) => p.name), wrong: (data?.possible ?? []).filter((p) => !known(p)).map((p) => p.name) },
  };
  const label = (what: string, gotSource: Source, wanted: Source | null) => {
    if (gotSource === 'creator' && wanted !== 'creator') s.mislabels.push(what);
    if (gotSource === 'estimated' && wanted === 'creator') s.undersold.push(what);
  };

  for (const want of expected.places) {
    // The closest first: the same name in the same city, then the same name, then a name inside a name.
    const exact = (p: FoundPlace) => list(want.name).some((n) => normalise(n) === normalise(p.name));
    const inCity = (p: FoundPlace) => Boolean(p.city && want.city && oneOf(p.city.value, want.city.value));
    const at = [(p: FoundPlace) => exact(p) && inCity(p), exact, (p: FoundPlace) => oneOf(p.name, want.name)]
      .reduce((found, rule) => (found !== -1 ? found : got.findIndex(rule)), -1);
    if (at === -1) continue;
    const [found] = got.splice(at, 1);
    if (!want.optional) s.foundPlaces++;
    label(`place: ${found!.name}`, found!.source, want.source);
    if (want.from && found!.from && found!.from !== want.from) s.wrongFrom.push(`${found!.name}: ${found!.from}, not ${want.from}`);
    for (const field of ['city', 'country', 'area_hint'] as const) {
      const [wanted, value] = [want[field], found![field]];
      if (!value) continue;
      const what = `${field} of ${found!.name}: ${value.value}`;
      if (wanted === undefined) {
        if (value.source === 'creator') s.unchecked.push(what);
        continue;
      }
      const right = wanted !== null && oneOf(value.value, wanted.value);
      if (right && field === 'city' && !want.optional) s.rightCities++;
      if (!right) s.wrongDetails.push(what);
      label(what, value.source, right ? wanted.source : null);
    }
  }
  for (const p of got) {
    s.extra.push(p.name);
    label(`place: ${p.name}`, p.source, null);
  }
  if (expected.title && data && result.title) label(`title: ${result.title}`, data.sources.title, expected.title);
  return s;
}

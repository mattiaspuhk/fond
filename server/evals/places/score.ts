/** Marks one extraction against the answers written by hand. Pure, so the marking itself is tested. */
import type { ExtractionResult } from '../../src/jobs/extractPost.ts';
import type { CaptionData } from '../../src/pipeline/captionExtractor.ts';
import { containsWords, normalise, type Source } from '../../src/pipeline/evidence.ts';
import type { FoundPlace } from '../../src/pipeline/places.ts';

interface ExpectedDetail { value: string | string[]; source: Source }

export interface ExpectedPlace {
  /** First the best answer, then other names that are just as right. */
  name: string | string[];
  source: Source;
  /** null: nobody can know it from the caption. Left out: not marked. */
  city?: ExpectedDetail | null;
  country?: ExpectedDetail | null;
  area_hint?: ExpectedDetail | null;
  /** Fine to find and fine to miss. */
  optional?: boolean;
}

export interface Case {
  id: string;
  /** "real": a recorded Instagram post. "FAKE": a caption we made up. */
  kind: 'real' | 'FAKE';
  about: string;
  input: { fixture?: string; platform?: string; author?: string; caption?: string };
  /** More than one category when people could fairly disagree. */
  expected: { category: string[]; places: ExpectedPlace[] };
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
}

const list = (v: string | string[]) => (Array.isArray(v) ? v : [v]);
/** The answer, perhaps with more around it. Not a piece of it: "Bar" isn't "Bar Sirocco". */
const oneOf = (got: string, wanted: string | string[]) => list(wanted).some((w) => containsWords(got, w));

export function score(expected: Case['expected'], result: Pick<ExtractionResult, 'category' | 'data' | 'error'>): Score {
  const got = [...((result.data as CaptionData | null)?.places ?? [])];
  const must = expected.places.filter((p) => !p.optional);
  const s: Score = {
    // No answer isn't the answer "other".
    categoryRight: expected.category.includes(result.category) && !(result.error && !result.data),
    expectedPlaces: must.length, foundPlaces: 0, extra: [],
    expectedCities: must.filter((p) => p.city).length, rightCities: 0, wrongDetails: [], unchecked: [], mislabels: [], undersold: [],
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
  return s;
}

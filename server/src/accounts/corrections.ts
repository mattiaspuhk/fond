/**
 * Places someone put right in one of their own saves. They sit on top of what was found in the post, which everyone
 * who saved it shares, so nobody else sees them.
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { placeCorrections } from '../db/schema.ts';
import { normalise, type Source } from '../pipeline/evidence.ts';
import type { ListedPlace } from './savesList.ts';

export interface Correction {
  /** What the place goes by: see withKeys. */
  foundName: string;
  /** Null when only the city was wrong. */
  name: string | null;
  city: string | null;
  applePlaceId: string | null;
}

/** With nothing but the found name, it goes back to what Fond found. */
export async function correctPlace(tx: Db, saveId: string, { foundName, ...right }: Correction): Promise<void> {
  if (!right.name && !right.city) {
    await tx.delete(placeCorrections).where(and(eq(placeCorrections.saveId, saveId), eq(placeCorrections.foundName, foundName)));
    return;
  }
  await tx.insert(placeCorrections).values({ saveId, foundName, ...right })
    .onConflictDoUpdate({ target: [placeCorrections.saveId, placeCorrections.foundName], set: { ...right, createdAt: sql`now()` } });
}

/** Two saves of the same post became one. The newer one's corrections win. */
export async function mergeCorrections(tx: Db, keepId: string, dropId: string, dropWins: boolean): Promise<void> {
  const moved = await tx.select().from(placeCorrections).where(eq(placeCorrections.saveId, dropId));
  for (const { foundName, name, city, applePlaceId, createdAt } of moved) {
    const insert = tx.insert(placeCorrections).values({ saveId: keepId, foundName, name, city, applePlaceId, createdAt });
    const target = [placeCorrections.saveId, placeCorrections.foundName];
    await (dropWins ? insert.onConflictDoUpdate({ target, set: { name, city, applePlaceId, createdAt } }) : insert.onConflictDoNothing({ target }));
  }
}

/** What was found, with the corrections in place. One outlives a later reading of the post that finds something else. */
export function corrected(found: ListedPlace[], corrections: Correction[]): ListedPlace[] {
  const keyed = withKeys(found);
  const rightFor = new Map<ListedPlace, Correction>();
  const unsure = new Set<ListedPlace>();
  /** Gives each correction its place, and returns those that have none. */
  const match = (all: Correction[], placeOf: (c: Correction) => ListedPlace | undefined) => all.filter((c) => {
    const place = placeOf(c);
    if (place) rightFor.set(place, c);
    return !place;
  });
  const unmatched = match(corrections, (c) => keyed.find((p) => (p.found_name ?? p.name) === c.foundName));
  // Read again, the post may have two places of this name where it had one, or one where it had two.
  const left = match(unmatched, (c) => {
    const same = keyed.filter((p) => !rightFor.has(p) && (p.name === c.foundName || longKey(p) === c.foundName));
    const there = same.filter((p) => c.city && p.city && normalise(p.city.value) === normalise(c.city));
    const [first, another] = there.length ? there : same;
    if (first && another) unsure.add(first);
    return first;
  }).filter((c) => c.name).map((c) => withCorrection({ name: c.foundName, source: 'estimated' }, c));
  // It could be the other one's address.
  const places = keyed.map((place) => (rightFor.has(place) ? withCorrection(unsure.has(place) ? { ...place, address: undefined } : place, rightFor.get(place)!) : place));
  // The only place there is can't be a second one: it's another idea about the place that was put right.
  if (left.length && found.length === 1 && !rightFor.size) return left;
  return [...places, ...left];
}

const longKey = (place: ListedPlace): string => [place.name, place.address?.value, (place.city ?? place.area)?.value].filter(Boolean).join(', ');

/**
 * A place goes by the name Fond found. Two of the same name in one post, such as a bakery's two branches, also need
 * their address and city, and a number if those are the same too. Otherwise putting one right would change both.
 */
function withKeys(found: ListedPlace[]): ListedPlace[] {
  const taken = new Set<string>();
  return found.map((place) => {
    if (found.filter((other) => other.name === place.name).length === 1) return place;
    const key = longKey(place);
    let unique = key;
    for (let n = 2; taken.has(unique); n++) unique = `${key} ${n}`;
    taken.add(unique);
    return { ...place, found_name: unique };
  });
}

function withCorrection(place: ListedPlace, { foundName, name, city, applePlaceId }: Correction): ListedPlace {
  const town = city ? said(city, place.city) : undefined;
  // Only saying that it is this one says nothing new about where.
  const sameTown = town && place.city ? normalise(town.value) === normalise(place.city.value) : !town && !place.city && name !== null && normalise(name) === normalise(place.name);
  const known = {
    area: place.area?.source === 'estimated' ? undefined : place.area,
    city: town,
    // A guessed country belongs to the city Fond had in mind.
    country: place.country?.source === 'estimated' && !sameTown ? undefined : place.country,
  };
  if (!name) return { ...place, ...known, found_name: foundName };
  const { value, source } = said(name, { value: place.name, source: place.source });
  // Another place is somewhere else.
  const address = normalise(name) === normalise(place.name) ? place.address : undefined;
  return { name: value, source, address, ...known, found_name: foundName, apple_place_id: applePlaceId ?? undefined };
}

/** Theirs, unless it only repeats what the post already said. */
function said(theirs: string, found: { value: string; source: Source | 'user' } | undefined): { value: string; source: Source | 'user' } {
  return found && found.source !== 'estimated' && normalise(found.value) === normalise(theirs) ? found : { value: theirs, source: 'user' };
}

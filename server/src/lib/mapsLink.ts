/** Links that open a place in the maps app someone chose. Wording.swift builds the same ones: both are checked against fixtures/fake/maps-links.json. */
export const MAPS_APPS = ['apple', 'google'] as const;
export type MapsApp = (typeof MAPS_APPS)[number];

interface Detail { value: string; source: string }
interface Place { name: string; address?: Detail | undefined; area?: Detail | undefined; city?: Detail | undefined; country?: Detail | undefined; apple_place_id?: string | undefined }

/**
 * Apple Maps: the place itself when someone picked it on the map, otherwise a search for it. Google Maps is always
 * a search by name, address and city, because we have no Google place IDs.
 */
export function mapsLink(place: Place, app: MapsApp): string {
  if (app === 'apple' && place.apple_place_id) return `https://maps.apple.com/place?place-id=${encodeURIComponent(place.apple_place_id)}`;
  const area = place.area?.source === 'estimated' ? undefined : place.area?.value; // a guessed area can lead to the wrong branch
  const words = encodeURIComponent([place.name, place.address?.value ?? area, (place.city ?? place.country)?.value].filter(Boolean).join(', '));
  return app === 'apple' ? `https://maps.apple.com/?q=${words}` : `https://www.google.com/maps/search/?api=1&query=${words}`;
}

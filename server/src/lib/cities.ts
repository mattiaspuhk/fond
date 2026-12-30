/**
 * Cities that go by several names, so that asking for London also finds what a post put in the City of London.
 * A short list on purpose. A general rule would mix up different cities: Greater Manchester isn't Manchester, and
 * Greater Noida isn't Noida. A city that isn't here only goes by its own name.
 */
import { normalise } from '../pipeline/evidence.ts';

/**
 * The country, because another country's place of that name isn't this one: Naples in Florida is never Napoli. Then its
 * names, the usual one first. Then its parts: asking for the city finds those too, but not the other way round.
 */
type Known = [country: string, names: string[], parts?: string[]];

const KNOWN: Known[] = [
  ['GB', ['London', 'Greater London', 'Londres', 'Londra'], ['City of London', 'City of Westminster']],
  ['US', ['New York', 'New York City', 'NYC'], ['Manhattan', 'Brooklyn', 'Queens', 'The Bronx', 'Bronx', 'Staten Island']],
  ['PT', ['Lisbon', 'Lisboa', 'Lisbonne', 'Lissabon']], ['PT', ['Porto', 'Oporto']],
  ['DK', ['Copenhagen', 'København', 'Köpenhamn', 'Kopenhagen'], ['København K', 'København V', 'København N', 'København Ø', 'København S', 'København NV', 'København SV']],
  ['SE', ['Gothenburg', 'Göteborg']], ['FI', ['Helsinki', 'Helsingfors']],
  ['DE', ['Munich', 'München', 'Muenchen']], ['DE', ['Cologne', 'Köln', 'Koeln']],
  ['DE', ['Nuremberg', 'Nürnberg']], ['DE', ['Hanover', 'Hannover']],
  ['AT', ['Vienna', 'Wien']], ['CH', ['Geneva', 'Genève', 'Genf']], ['CH', ['Lucerne', 'Luzern']],
  ['BE', ['Brussels', 'Bruxelles', 'Brussel']], ['BE', ['Antwerp', 'Antwerpen']],
  ['BE', ['Ghent', 'Gent']], ['BE', ['Bruges', 'Brugge']], ['NL', ['The Hague', 'Den Haag', "'s-Gravenhage"]],
  ['IT', ['Rome', 'Roma']], ['IT', ['Milan', 'Milano']], ['IT', ['Florence', 'Firenze']],
  ['IT', ['Venice', 'Venezia']], ['IT', ['Naples', 'Napoli']], ['IT', ['Turin', 'Torino']], ['IT', ['Genoa', 'Genova']],
  ['ES', ['Seville', 'Sevilla']], ['ES', ['San Sebastián', 'Donostia', 'Donostia-San Sebastián']], ['ES', ['Palma', 'Palma de Mallorca']],
  ['CZ', ['Prague', 'Praha']], ['PL', ['Warsaw', 'Warszawa']], ['PL', ['Krakow', 'Cracow']],
  ['GR', ['Athens', 'Athina', 'Αθήνα']], ['RO', ['Bucharest', 'București']], ['RS', ['Belgrade', 'Beograd']], ['UA', ['Kyiv', 'Kiev', 'Київ']],
  ['MA', ['Marrakesh', 'Marrakech']], ['MX', ['Mexico City', 'Ciudad de México', 'CDMX']], ['VN', ['Ho Chi Minh City', 'Saigon']],
  ['JP', ['Tokyo', '東京', '東京都']], ['JP', ['Kyoto', '京都', '京都市']], ['JP', ['Osaka', '大阪', '大阪市']],
  ['KR', ['Seoul', '서울']], ['CN', ['Beijing', 'Peking', '北京']], ['CN', ['Shanghai', '上海']], ['HK', ['Hong Kong', '香港']],
];

const index = (names: (city: Known) => string[]) => new Map(KNOWN.flatMap((city) => names(city).map((name) => [normalise(name), city])));
const [byName, byPart] = [index(([, names]) => names), index(([, , parts]) => parts ?? [])];

const COUNTRIES = new Map([['uk', 'GB'], ['england', 'GB'], ['great britain', 'GB'], ['usa', 'US'], ['us', 'US'], ['united states of america', 'US'], ['czech republic', 'CZ'], ['korea', 'KR'], ['hong kong', 'HK']]);
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
const english = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
for (const code of LETTERS.flatMap((a) => LETTERS.map((b) => a + b))) {
  const name = english.of(code);
  // UK and DD have names too, and are GB and DE.
  const usual = new Intl.Locale(`und-${code}`).region;
  if (name && usual) COUNTRIES.set(normalise(name), usual);
}

interface Detail { value: string }
interface Somewhere { city?: Detail | undefined; country?: Detail | undefined }

/** The city on the list that this place is in. */
function knownCity({ city, country }: Somewhere): Known | undefined {
  if (!city) return undefined;
  const found = byName.get(normalise(city.value)) ?? byPart.get(normalise(city.value));
  const code = country && COUNTRIES.get(normalise(country.value));
  return found && (!code || code === found[0]) ? found : undefined;
}

/** What to list this place under together with others: London for the City of London, Lisbon for Lisboa. */
export const usualCity = (place: Somewhere): string | undefined => knownCity(place)?.[1][0] ?? place.city?.value;

/** Whether someone who asks for this city means this place too. */
export function isInCity(place: Somewhere, asked: string): boolean {
  if (!place.city) return false;
  const city = byName.get(normalise(asked));
  return normalise(place.city.value) === normalise(asked) || (city !== undefined && city === knownCity(place));
}

/** Every name of the city this place is in, for finding it by typing one of them. */
export const cityNames = (place: Somewhere): string[] => knownCity(place)?.[1] ?? [];

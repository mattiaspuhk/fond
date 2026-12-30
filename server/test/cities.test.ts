import { describe, expect, it } from 'vitest';
import { isInCity, usualCity } from '../src/lib/cities.ts';

const at = (city: string, country?: string) => ({ city: { value: city }, country: country ? { value: country } : undefined });

describe('cities that go by several names', () => {
  it.each([
    ['City of London', 'London'], ['City of Westminster', 'london'], ['Greater London', 'London'], ['London', 'Greater London'],
    ['Lisboa', 'Lisbon'], ['Lisbon', 'LISBOA'], ['København', 'Copenhagen'], ['Copenhagen', 'København'], ['København K', 'Copenhagen'],
    ['Köln', 'Cologne'], ['Brooklyn', 'New York City'], ['Tallinn', 'tallinn'], ['Málaga', 'Malaga'],
  ])('%s is found under %s', (city, asked) => expect(isInCity(at(city), asked)).toBe(true));

  it.each([
    ['Greater Manchester', 'Manchester'], ['Greater Noida', 'Noida'], ['Londonderry', 'London'], ['East London', 'London'], ['New London', 'London'],
    ['London', 'City of London'], ['City of Westminster', 'City of London'], ['Brooklyn', 'Queens'], ['Porto Alegre', 'Porto'], ['Kansas City', 'Kansas'], ['Tartu', 'Tallinn'],
  ])('%s is not found under %s', (city, asked) => expect(isInCity(at(city), asked)).toBe(false));

  it('goes by the country, when there is one', () => {
    expect([isInCity(at('Naples', 'United States'), 'Napoli'), isInCity(at('Naples', 'Italy'), 'Napoli'), isInCity(at('Naples'), 'Napoli')]).toEqual([false, true, true]);
    expect([isInCity(at('Queens', 'USA'), 'New York'), isInCity(at('Westminster', 'United States'), 'London')]).toEqual([true, false]);
    expect(['UK', 'England', 'United Kingdom'].map((country) => usualCity(at('City of London', country)))).toEqual(['London', 'London', 'London']);
    expect(['München', 'Praha', 'København', 'Saigon', '서울'].map((city, i) => usualCity(at(city, ['Germany', 'Czechia', 'Denmark', 'Vietnam', 'South Korea'][i])))).toEqual(['Munich', 'Prague', 'Copenhagen', 'Ho Chi Minh City', 'Seoul']);
    // Someone who asks for London may mean either, as before.
    expect(isInCity(at('London', 'Canada'), 'London')).toBe(true);
  });

  it('leaves every other city as it is', () => {
    expect([usualCity(at('Tartu', 'Estonia')), usualCity(at('Porto', 'Portugal')), usualCity(at('London', 'Canada')), usualCity({})]).toEqual(['Tartu', 'Porto', 'London', undefined]);
  });
});

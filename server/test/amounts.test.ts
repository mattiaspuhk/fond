/** Whether the creator's words really give an amount. All made up. */
import { describe, expect, it } from 'vitest';
import { backsAmount, backsCount, backsMinutes, backsStep, unitIn } from '../src/pipeline/amounts.ts';

const amount = (text: string, quantity: number | null, unit: string | null = null, quantity_max: number | null = null) => ({ text, quantity, unit, quantity_max });

describe('an amount the creator gave', () => {
  it.each([
    ['as written', '2 tbsp gochujang', amount('2 tbsp', 2, 'tbsp'), 'gochujang'],
    ['stuck to its unit', '250g rigatoni', amount('250 g', 250, 'g'), 'rigatoni'],
    ['a fraction', '½ cup sugar', amount('1/2 cup', 0.5, 'cup'), 'sugar'],
    ['a number and a fraction', '1½ Tablespoons miso', amount('1.5 tbsp', 1.5, 'tbsp'), 'miso'],
    ['a fraction written with a slash', '1 1/2 cups rice', amount('1 1/2 cups', 1.5, 'cups'), 'rice'],
    ['another ending', '2 spl mannat', amount('2 spl', 2, 'spl'), 'manna'],
    ['a decimal comma', '1,5 dl kreem', amount('1,5 dl', 1.5, 'dl'), 'kreem'],
    ['thousands', '1,000 g flour', amount('1000 g', 1000, 'g'), 'flour'],
    ['words', 'two tablespoons of soy sauce', amount('2 tbsp', 2, 'tbsp'), 'soy sauce'],
    ['words with a half', 'two and a half cups of flour', amount('2.5 cups', 2.5, 'cups'), 'flour'],
    ['half of something', 'half a lemon', amount('1/2', 0.5), 'lemon'],
    ['three quarters', 'three quarters of a cup of milk', amount('3/4', 0.75), 'milk'],
    ['a dozen', 'a dozen eggs', amount('12', 12), 'eggs'],
    ['one of something', 'a pinch of salt', amount('1 pinch', 1, 'pinch'), 'salt'],
    ['no number at all', 'a splash of vinegar', amount('a splash', null), 'vinegar'],
    ['a range', '2-3 cloves garlic', amount('2-3 cloves', 2, 'cloves', 3), 'garlic'],
    ['a spoken range', 'two to three cloves of garlic', amount('2-3 cloves', 2, 'cloves', 3), 'garlic'],
    ['a range with both units', '200g-250g pasta', amount('200-250 g', 200, 'g', 250), 'pasta'],
    ['a count', '2 large eggs', amount('2', 2), 'eggs'],
    ['grams next to cups', '1 cup (240ml) milk', amount('1 cup', 1, 'cup'), 'milk'],
    ['tins and their size', '2 x 400g tins tomatoes', amount('2 x 400 g tins', 2, '400 g tins'), 'tomatoes'],
    ['two units', '1 lb 2 oz potatoes', amount('1 lb 2 oz', null), 'potatoes'],
    ['after the name', 'Butter: 40 g', amount('40 g', 40, 'g'), 'butter'],
    ['Japanese without spaces', '醤油大さじ2', amount('大さじ2', 2, '大さじ'), '醤油'],
  ])('%s', (_what, quote, given, name) => expect(backsAmount(`FAKE dinner!\n${quote}\nEnjoy`, quote, given, name)).toBe(true));

  it.each([
    ['another number', '3 tbsp soy sauce', '3 tbsp soy sauce', amount('2 tbsp', 2, 'tbsp'), 'soy sauce'],
    ['words that are not there', '3 tbsp soy sauce', '2 tbsp soy sauce', amount('2 tbsp', 2, 'tbsp'), 'soy sauce'],
    ['another unit', '2 tsp soy sauce', '2 tsp soy sauce', amount('2 tbsp', 2, 'tbsp'), 'soy sauce'],
    ['a unit that got lost', '2 tbsp soy sauce', '2 tbsp soy sauce', amount('2', 2), 'soy sauce'],
    ['a unit that is only in the number for machines', '2 tbsp soy sauce', '2 tbsp soy sauce', amount('2 tbsp', 2, 'cups'), 'soy sauce'],
    ['text and number that differ', '2 tbsp soy sauce', '2 tbsp soy sauce', amount('2 tbsp', 3, 'tbsp'), 'soy sauce'],
    ['the end of a longer number', '12 eggs', '2 eggs', amount('2', 2), 'eggs'],
    ['the end of a decimal', '1.5 tbsp soy', '5 tbsp soy', amount('5 tbsp', 5, 'tbsp'), 'soy'],
    ['the end of a fraction', '1/2 cup milk', '2 cup milk', amount('2 cups', 2, 'cups'), 'milk'],
    ['the end of a fraction sign', '1½ cup milk', '1 cup milk', amount('1 cup', 1, 'cup'), 'milk'],
    ['one end of a range', '2-3 tbsp oil', '3 tbsp oil', amount('3 tbsp', 3, 'tbsp'), 'oil'],
    ['one end of a range, quoted whole', '2-3 tbsp oil', '2-3 tbsp oil', amount('3 tbsp', 3, 'tbsp'), 'oil'],
    ['the line above', 'Serves 2\n1/2 cup sugar', 'Serves 2\n1/2 cup sugar', amount('2 1/2 cups', 2.5, 'cups'), 'sugar'],
    ['words about something else', '2 tbsp soy sauce, honey', '2 tbsp soy sauce', amount('2 tbsp', 2, 'tbsp'), 'honey'],
    ['the size of one tin', '2 x 400g tins tomatoes', '2 x 400g tins tomatoes', amount('400 g', 400, 'g'), 'tomatoes'],
    ['the size of one tin, with the count left out', '2 × 400g tins tomatoes', '400g tins tomatoes', amount('400 g', 400, 'g'), 'tomatoes'],
    ['the size for a number', '2 x 400g tins tomatoes', '2 x 400g tins tomatoes', amount('2 x 400 g tins', 400, 'g'), 'tomatoes'],
    ['no quote', '2 tbsp honey', null, amount('2 tbsp', 2, 'tbsp'), 'honey'],
    ['a made-up vague amount', 'some honey', 'some honey', amount('a drizzle', null), 'honey'],
  ])('not %s', (_what, text, quote, given, name) => expect(backsAmount(text, quote, given, name)).toBe(false));

  it('is not taken from a quote that could mean another ingredient', () => {
    const both = '2 tbsp soy sauce, 1 tsp honey';
    expect(backsAmount(both, both, amount('2 tbsp', 2, 'tbsp'), 'honey', ['soy sauce', 'honey'])).toBe(false);
    const each = '1 tbsp each of soy sauce and honey';
    expect(backsAmount(each, each, amount('1 tbsp', 1, 'tbsp'), 'honey', ['soy sauce', 'honey'])).toBe(true);
  });
});

it('finds the unit in an amount', () => {
  expect(['2 tins', '250g', '1/2 cup', '1½ Tbsp', '2-3 cloves', '2', '2 large', 'a splash', '1個'].map(unitIn)).toEqual(['tins', 'g', 'cup', 'Tbsp', 'cloves', null, null, null, null]);
});

it('how many it serves', () => {
  expect(backsCount('Serves 4!', 'Serves 4', 4, null, null)).toBe(true);
  expect(backsCount('dinner for four people', 'for four people', 4, null, null)).toBe(true);
  expect(backsCount('Serves 4-6', 'Serves 4-6', 4, 6, null)).toBe(true);
  expect(backsCount('Makes 12 cookies', 'Makes 12 cookies', 12, null, 'cookies')).toBe(true);
  expect(backsCount('Serves 4-6', 'Serves 4-6', 4, null, null)).toBe(false);
  expect(backsCount('4 tbsp oil', '4 tbsp oil', 4, null, null)).toBe(false);
  expect(backsCount('Serves 4', '4', 4, null, null)).toBe(false);
  expect(backsCount('Makes 12 cookies', 'Makes 12', 12, null, 'cookies')).toBe(false);
});

it.each([
  ['ready in 20 minutes', 20, true], ['a 20-minute dinner', 20, true], ['takes 1 hour 15 minutes', 75, true], ['takes 1h15', 75, true], ['one and a half hours', 90, true], ['half an hour', 30, true], ['pronto in 30 minuti', 30, true],
  ['10 min prep, 20 min cooking', 30, false], ['takes 1 hour 15 minutes', 15, false], ['takes 1 hour 15 minutes', 60, false], ['30-40 minutes', 30, false], ['20 g butter', 20, false],
])('"%s" is %i minutes: %s', (said, minutes, is) => expect(backsMinutes(said, said, minutes)).toBe(is));

it('a step needs its numbers and something of its words', () => {
  const said = 'Fry the garlic for 2 minutes, then bake it all at 200°C';
  expect(backsStep(said, 'Fry the garlic for 2 minutes', 'Fry garlic for 2 minutes.')).toBe(true);
  expect(backsStep(said, 'Fry the garlic for 2 minutes', 'Fry garlic for 5 minutes.')).toBe(false);
  expect(backsStep(said, 'Fry the garlic', 'Fry garlic for 1 minute.')).toBe(false);
  expect(backsStep(said, 'Fry the garlic for 2 minutes', 'Boil water.')).toBe(false);
  expect(backsStep(said, 'Boil water', 'Boil water.')).toBe(false);
  expect(backsStep('玉ねぎを炒める', '玉ねぎを炒める', '玉ねぎをよく炒める')).toBe(true);
});

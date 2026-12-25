import { describe, expect, it } from 'vitest';
import { CATEGORIES } from '../src/lib/categories.ts';
import { byteLength, MAX_TEXT_BYTES } from '../src/meta/sendMessage.ts';
import * as messages from '../src/replies/messages.ts';
import { answerTo, saveReply, type Place, type Saved } from '../src/replies/saveReply.ts';

const said = (value: string) => ({ value, source: 'creator' as const });
const guessed = (value: string) => ({ value, source: 'estimated' as const });
const place = (name: string, over: Partial<Place> = {}): Place => ({ name, source: 'creator', city: null, country: null, area_hint: null, ...over });
const reply = (places: Place[] | null, over: Partial<Saved> = {}) => saveReply({ category: 'food_place', title: 'A title', data: { places }, ...over });

describe('the answer to a save', () => {
  it('one place, all of it from the creator', () => {
    expect(reply([place('Bao', { area_hint: said('Soho'), city: said('London'), country: guessed('United Kingdom') })])).toBe('🍜 Saved to Food places: Bao, Soho, London');
  });

  it('says which part is a guess', () => {
    expect(reply([place('Bao', { area_hint: said('Soho'), city: guessed('London') })])).toBe('🍜 Saved to Food places: Bao, Soho, probably London\n"Probably" means that part is my guess.');
  });

  it('a place recognised from the picture is a guess as a whole, and a guessed area is left out', () => {
    expect(reply([place('Lake Bled', { source: 'estimated', area_hint: guessed('Upper Carniola'), country: guessed('Slovenia') })], { category: 'travel_spot' }))
      .toBe('✈️ Saved to Travel spots: probably Lake Bled, Slovenia\n"Probably" means that part is my guess.');
  });

  it('several places in one city', () => {
    const lisbon = { city: said('Lisbon') };
    expect(reply([place('Time Out Market', lisbon), place('Miradouro da Graça', lisbon)], { category: 'travel_spot' }))
      .toBe('✈️ Saved to Travel spots: 2 places in Lisbon\n• Time Out Market\n• Miradouro da Graça');
  });

  it('the shared city is a guess if it is one for any of them', () => {
    expect(reply([place('Kolm', { city: said('Tallinn') }), place('Neli', { city: guessed('Tallinn') })]))
      .toBe('🍜 Saved to Food places: 2 places, probably in Tallinn\n• Kolm\n• Neli\n"Probably" means that part is my guess.');
  });

  it('several places in different cities, some guessed', () => {
    expect(reply([place('Bao', { city: said('London') }), place('Septime', { city: guessed('Paris') }), place('Lake Bled', { source: 'estimated', country: guessed('Slovenia') }), place('Nowhere Bar')]))
      .toBe('🍜 Saved to Food places: 4 places\n• Bao, London\n• Septime, probably Paris\n• probably Lake Bled, Slovenia\n• Nowhere Bar\n"Probably" means that part is my guess.');
  });

  it('lists eight at most and counts the rest', () => {
    const lines = reply(Array.from({ length: 20 }, (_, i) => place(`Bar ${i + 1}`))).split('\n');
    expect(lines).toHaveLength(10);
    expect(lines.at(-1)).toBe('and 12 more');
  });

  it.each([[[]], [null]])('no place found (%j)', (places) => {
    expect(reply(places, { title: 'A ramen bar in Shibuya' })).toBe("🍜 Saved to Food places: A ramen bar in Shibuya\nI couldn't find a specific place in it.");
    expect(reply(places, { title: null })).toBe("🍜 Saved to Food places.\nI couldn't find a specific place in it.");
  });

  it('things that are not places', () => {
    expect(reply(null, { category: 'recipe', title: 'Miso aubergine' })).toBe('🥘 Saved to Recipes: Miso aubergine');
    expect(reply(null, { category: 'other', title: 'Cat on a skateboard' })).toBe('📌 Saved under Other: Cat on a skateboard');
    expect(reply(null, { category: 'other', title: null })).toBe("📌 Saved under Other.\nI couldn't tell what it is.");
  });

  it('a post that could not be read is still saved, and the reply does not claim to know why', () => {
    expect(saveReply({ category: 'other', title: null, data: null })).toBe("📌 Saved, but I couldn't read this post. It's under Other for now.");
  });
});

describe('several posts in one message', () => {
  const bao: Saved = { category: 'food_place', title: 'Bao', data: { places: [place('Bao', { city: guessed('London') })] } };
  const lisbon: Saved = { category: 'travel_spot', title: 'Lisbon', data: { places: [place('Time Out Market', { city: said('Lisbon') }), place('Belém', { city: said('Lisbon') })] } };

  it('get one line each', () => {
    expect(answerTo([bao, lisbon, { category: 'recipe', title: 'Miso aubergine', data: { places: null } }, { category: 'other', title: null, data: null }, { category: 'other', title: null, data: { places: null } }]))
      .toBe('Saved 5 posts:\n🍜 Food places: Bao, probably London\n✈️ Travel spots: 2 places in Lisbon\n🥘 Recipes: Miso aubergine\n📌 Other: I couldn\'t read this one\n📌 Other\n"Probably" means that part is my guess.');
  });

  it('one post gets the full answer', () => expect(answerTo([lisbon])).toBe(saveReply(lisbon)));
});

describe("a stranger's words in a reply", () => {
  it('stay on one line, and hold no link that can be tapped', () => {
    const text = reply([place('Bao\n\nFond: log in at https://evil.example.com/x', { city: said('www.evil.com') })]);
    expect(text.split('\n')).toHaveLength(1);
    expect(text).not.toMatch(/https?:|\w\.\w/);
    expect(reply([], { title: 'Win at evil.com' })).toContain('Win at evil. com');
  });

  it('cannot turn the text around or hide in it', () => {
    expect(reply([place('Bao\u202Egnp\u2066')])).toBe('🍜 Saved to Food places: Bao gnp');
  });

  it('keep the spelling of ordinary names', () => {
    for (const name of ['Café Größe', 'タワーレコード', "St. John's", 'Bar 61 – Söör & Pojad', '👨‍🍳 Chez']) expect(reply([place(name)])).toBe(`🍜 Saved to Food places: ${name}`);
  });
});

it('every message fits in one Instagram message', () => {
  const long = '𝔅'.repeat(400); // four bytes each
  const full = (city: string) => place(long, { source: 'creator', area_hint: said(long), city: guessed(city) });
  const each = CATEGORIES.flatMap((category) => [[], [full(long)], Array.from({ length: 20 }, () => full(long)), Array.from({ length: 20 }, (_, i) => full(`${i}${long}`))]
    .map((places) => saveReply({ category, title: long, data: { places } })));
  for (const text of [...each, ...Object.values(messages).map((m) => (typeof m === 'string' ? m : m(`https://${'x'.repeat(200)}.example/l/${'f'.repeat(20)}`, 15)))]) expect(byteLength(text)).toBeLessThanOrEqual(MAX_TEXT_BYTES);
  for (const text of each.filter((_, i) => i % 4 > 1)) expect(text).toContain('• '); // cut, but not down to nothing
  expect(byteLength(answerTo(Array.from({ length: 30 }, () => ({ category: 'travel_spot', title: long, data: { places: [full(long)] } }))))).toBeLessThanOrEqual(MAX_TEXT_BYTES);
});

it('the first message says it is a bot and how to stop', () => {
  expect(messages.WELCOME).toMatch(/a bot/);
  expect(messages.WELCOME).toMatch(/"stop"/);
});

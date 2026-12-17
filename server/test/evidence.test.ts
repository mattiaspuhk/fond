import { describe, expect, it } from 'vitest';
import { containsWords, isBackedBy, names } from '../src/pipeline/evidence.ts';

describe('containsWords', () => {
  it.each([
    ['emoji and line breaks', 'Best bao 🥟\n\nBao 🍜 Soho', 'Bao Soho'],
    ['accents', 'CAFÉ SESTANTE in Rome', 'Café Sestante'],
    ['letters accent stripping misses', 'Żółta Łyżka, Łódź', 'zolta lyzka'],
    ['a Turkish dotted I', 'İSTANBUL', 'Istanbul'],
    ['curly quotes and long dashes', 'Nonna’s – Table', "nonna's - table"],
    ['decorative letters', '𝗡𝗼𝗻𝗻𝗮 𝗕𝗮𝗿', 'Nonna Bar'],
    ['invisible characters', 'Dis\u200bhoom', 'Dishoom'],
    ['keycap numbers', '1️⃣ Bao', '1 Bao'],
    ['a possessive', "Dishoom's naan", 'Dishoom'],
    ['Japanese, which has no spaces', '渋谷の麺屋はるかぜに行った', '麺屋はるかぜ'],
    ['a foreign name in Japanese', 'パリのカフェ', 'パリ'],
    ['Korean with an ending joined on', '성수동에 있는', '성수동'],
  ])('sees past %s', (_what, text, words) => expect(containsWords(text, words)).toBe(true));

  it.each([
    ['part of a longer word', 'under the baobab', 'bao'],
    ['part of a longer word with an accent', 'Baö́bab', 'bao'],
    ['part of a number', 'Pier 390', 'Pier 39'],
    ['words in another order', 'Soho Bao', 'Bao Soho'],
    ['a different Japanese word that differs only by its marks', 'カスト', 'ガスト'],
    ['a foreign name inside another Japanese word', '皮がパリパリの餃子', 'パリ'],
    ['nothing', 'any caption', ''],
    ['only emoji', 'any 🍜 caption', '🍜'],
    ['only punctuation', 'any - caption', ' - '],
  ])('does not accept %s', (_what, text, words) => expect(containsWords(text, words)).toBe(false));

  it('finds a whole word after a partial one', () => expect(containsWords('baobab then Bao', 'bao')).toBe(true));
});

describe('names', () => {
  it('counts a whole hashtag or handle that spells the name', () => {
    expect(names('so good #QCTerme', 'QC Terme')).toBe(true);
    expect(names('so good @forno.bella_luna!', 'Forno Bella Luna')).toBe(true);
  });
  it('does not count part of one', () => {
    expect(names('#londonfood', 'London')).toBe(false);
    expect(names('#baobab', 'Bao')).toBe(false);
  });
});

describe('isBackedBy', () => {
  const caption = 'Dinner at Bao in Soho. Under the baobab tree.';
  it('needs the quote to be in the caption and the value to be in the quote', () => {
    expect(isBackedBy(caption, 'Bao in Soho', 'Bao')).toBe(true);
    expect(isBackedBy(caption, 'Bao, Soho, London', 'Bao')).toBe(false); // not what the creator wrote
    expect(isBackedBy(caption, 'in Soho', 'Bao')).toBe(false); // real words, but not about this
    expect(isBackedBy(caption, null, 'Bao')).toBe(false);
    expect(isBackedBy('Under the baobab tree', 'bao', 'Bao')).toBe(false);
  });
  it('takes another rule for what counts as holding the value, for recipe amounts', () => {
    expect(isBackedBy('2 tbsp chilli', '2 tbsp chilli', '3', (quote, amount) => quote.startsWith(amount))).toBe(false);
    expect(isBackedBy('2 tbsp chilli', '2 tbsp chilli', '2', (quote, amount) => quote.startsWith(amount))).toBe(true);
  });
});

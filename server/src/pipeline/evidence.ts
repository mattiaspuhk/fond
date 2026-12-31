/**
 * The check behind "never present a guess as fact". The model says which values the creator wrote and
 * quotes the words. This looks for those words in the creator's own text. It can show that a claim has no
 * backing, not that it's true: it checks words, not meaning. No model, no network. Piece 7 uses it for recipe amounts.
 */

export const SOURCES = ['creator', 'website', 'estimated'] as const;
/** Who a value comes from. "estimated" means Fond worked it out. */
export type Source = (typeof SOURCES)[number];

/** Letters that plain accent stripping leaves alone. */
const LETTERS: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' };

/**
 * Text as it's compared: lowercase, plain letters, single spaces, no emoji or invisible characters.
 * Only Latin, Greek and Cyrillic accents go. In Japanese, Thai or Hindi the marks are part of the word.
 */
export function normalise(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{RI}\u20e3]/gu, ' ') // before NFKD, which turns ™ into "tm"
    .replace(/[\p{Cf}\p{Variation_Selector}]/gu, '')
    .normalize('NFKD').toLowerCase() // in this order: decorative letters like 𝗕 only have a lowercase once they're plain
    .replace(/[\u0300-\u036f]/g, '').normalize('NFC')
    .replace(/[øłđßæœı]/g, (ch) => LETTERS[ch]!)
    .replace(/[‘’‚‛′`´]/g, "'").replace(/[“”„‟″«»]/g, '"').replace(/[‐‑‒–—―−]/g, '-')
    .replace(/\s+/g, ' ').trim();
}

/** Scripts written without spaces, or that join endings onto a name, so a name has no visible edge. */
export const NO_EDGES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
/** Katakana does have edges: it spells foreign names, and パリ (Paris) is not in パリパリ (crispy). */
const KATAKANA = /[\p{Script=Katakana}ー]/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;

/** True when text holds these words as whole words: "Bao" is in "Bao, Soho" and not in "baobab". */
export function containsWords(text: string, words: string): boolean {
  const [inText, find] = [normalise(text), normalise(words)];
  if (!WORD.test(find)) return false; // nothing left to look for, and an empty string is in everything
  const joined = (a: string | undefined, b: string | undefined) =>
    a !== undefined && b !== undefined && WORD.test(a) && WORD.test(b) && ((!NO_EDGES.test(a) && !NO_EDGES.test(b)) || (KATAKANA.test(a) && KATAKANA.test(b)));
  const [first, last] = [[...find][0], [...find].at(-1)];
  for (let at = inText.indexOf(find); at !== -1; at = inText.indexOf(find, at + 1)) {
    // Only the letters next to it: a letter can be two long.
    const before = [...inText.slice(Math.max(0, at - 2), at)].at(-1);
    const after = [...inText.slice(at + find.length, at + find.length + 2)][0];
    if (!joined(before, first) && !joined(last, after)) return true;
  }
  return false;
}

/** True when a whole hashtag or handle spells the name: #QCTerme or @qc.terme for "QC Terme". */
function isTag(text: string, name: string): boolean {
  const squash = (s: string) => s.replace(/[^\p{L}\p{N}\p{M}]/gu, '');
  const wanted = squash(normalise(name));
  return wanted !== '' && (normalise(text).match(/[#@][\p{L}\p{N}\p{M}_.]+/gu) ?? []).some((tag) => squash(tag) === wanted);
}

/** True when the text names this, in words or as a hashtag or handle. */
export const names = (text: string, name: string): boolean => containsWords(text, name) || isTag(text, name);

/**
 * True when the quote really is in the creator's text and really holds the value. For a name, holding it
 * means naming it. Piece 7 passes its own rule for amounts.
 */
export function isBackedBy(text: string, quote: string | null, value: string, holds: (quote: string, value: string) => boolean = names): boolean {
  return quote !== null && containsWords(text, quote) && holds(quote, value);
}

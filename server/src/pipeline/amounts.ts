/**
 * Reads amounts, so that evidence.ts can be asked whether the creator really gave one: "1½ Tablespoons" and
 * "1.5 tbsp" are the same amount, and "2 tbsp" is not in "12 tbsp", "1/2 tbsp" or "2-3 tbsp". Number words and
 * spelled-out units are English. In other languages, digits work, and a unit has to be spelled as in the quote.
 */
import { containsWords, names, NO_EDGES, normalise } from './evidence.ts';

/** A word, or a number as "#1.5", or a range as "#2~3". */
type Token = string;

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
const TENS: Record<string, number> = { thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100 };

const SPELLINGS: Record<string, string[]> = {
  g: ['gr', 'gm', 'gram', 'gramme'], kg: ['kilo', 'kilogram', 'kilogramme'], ml: ['millilitre', 'milliliter'], cl: ['centilitre', 'centiliter'], dl: ['decilitre', 'deciliter'], l: ['litre', 'liter', 'ltr'],
  tbsp: ['tbs', 'tblsp', 'tablespoon', 'tablespoonful'], tsp: ['teaspoon', 'teaspoonful'], oz: ['ounce'], lb: ['pound'], fl: ['fluid'], hour: ['h', 'hr'], minute: ['min'], cm: ['centimetre', 'centimeter'], degree: ['deg'],
};
const SPELLED = new Map(Object.entries(SPELLINGS).flatMap(([unit, ways]) => ways.map((way) => [way, unit])));
/** After a number, these say how much of it, not how many. "2" isn't what "2 tbsp" says. */
const UNITS = new Set([...Object.keys(SPELLINGS), 'cup', 'pint', 'quart', 'clove', 'tin', 'can', 'jar', 'bottle', 'packet', 'pack', 'bag', 'block', 'ball', 'slice', 'piece', 'pinch', 'dash', 'splash', 'drizzle', 'glug', 'drop', 'knob', 'handful', 'bunch', 'sprig', 'stalk', 'stick', 'sheet', 'head', 'spoon', 'spoonful', 'scoop', 'inch', 'mm', 'percent']);
/** Can stand before a unit: "3 heaped tsp" is 3 tsp. */
const SIZES = new Set(['heaped', 'heaping', 'level', 'rounded', 'scant', 'generous', 'big', 'large', 'small']);

const FRACTION = /[\u00bc-\u00be\u2150-\u215e]/g;
/** "1½" becomes "1 1/2". Otherwise taking accents off would make it 11/2. */
const spelledOut = (text: string): string => text.replace(FRACTION, (ch) => ` ${ch.normalize('NFKD').replace('\u2044', '/')} `).replaceAll('×', ' x ');

const PIECES = /(?<whole>\d+)[ -](?<top>\d+)\/(?<bottom>\d+)|(?<over>\d+)\/(?<under>\d+)|(?<grouped>[1-9]\d{0,2}(?:,\d{3})+)(?!\d)|(?<plain>\d+(?:[.,]\d+)?)|(?<word>[\p{L}\p{M}']+)|(?<dash>-)/gu;

function read(text: string): Token[] {
  // Line by line, so that "Serves 2" above "1/2 cup" doesn't read as 2 1/2.
  return text.split(/\r?\n/).flatMap((line) => joined([...normalise(spelledOut(line)).replaceAll('\u2044', '/').matchAll(PIECES)].map(({ groups }) => {
    const { whole, top, bottom, over, under, grouped, plain, word } = groups!;
    if (word !== undefined) return asWord(word);
    if (whole !== undefined) return asNumber(Number(whole) + Number(top) / Number(bottom));
    if (over !== undefined) return asNumber(Number(over) / Number(under));
    if (grouped !== undefined) return asNumber(Number(grouped.replaceAll(',', '')));
    return plain !== undefined ? asNumber(Number(plain.replace(',', '.'))) : '-';
  })));
}

const asNumber = (n: number): Token => (Number.isFinite(n) ? `#${Math.round(n * 1000) / 1000}` : '-');
const isNumber = (t: Token | undefined): boolean => t?.startsWith('#') ?? false;
/** NaN for a range. */
const valueOf = (t: Token | undefined): number => (isNumber(t) ? Number(t!.slice(1)) : NaN);

function asWord(word: string): Token {
  const number = NUMBER_WORDS.indexOf(word);
  if (number !== -1) return asNumber(number);
  if (TENS[word]) return asNumber(TENS[word]);
  if (word === 'half') return '#0.5';
  const one = singular(word);
  return SPELLED.get(one) ?? one.replace(/ie$/, 'y'); // so that "berries" and "berry" are the same
}

function singular(word: string): string {
  if (/(?:ch|sh|ss|x|o)es$/.test(word)) return word.slice(0, -2);
  const isPlural = (/[^s']s$/.test(word) && word.length > 3) || SPELLED.has(word.slice(0, -1)) || UNITS.has(word.slice(0, -1));
  return isPlural ? word.replace(/s$/, '') : word;
}

/** Puts together what is one amount: "one and a half", "half a cup", "2 to 3", "200g - 250g", "a dozen", "a pinch". */
function joined(pieces: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < pieces.length; i++) {
    const [t, next, third] = [pieces[i]!, pieces[i + 1], pieces[i + 2]];
    const last = out.at(-1);
    const isArticle = t === 'a' || t === 'an';
    if (isArticle && (valueOf(last) < 1 || isNumber(next) || next === 'dozen' || next === 'quarter')) continue;
    if (isArticle && next !== undefined && UNITS.has(next)) out.push('#1');
    else if (t === 'and' && valueOf(last) >= 1) {
      const at = third !== undefined && (next === 'a' || next === 'an') ? i + 2 : i + 1;
      const more = valueOf(pieces[at]);
      if (more < 1) {
        out[out.length - 1] = asNumber(valueOf(last) + more);
        i = at;
      } else out.push(t);
    } else if (t === 'dozen' || t === 'quarter') {
      const each = t === 'dozen' ? 12 : 0.25;
      if (isNumber(last)) out[out.length - 1] = asNumber(valueOf(last) * each);
      else out.push(asNumber(each));
    } else if (t === '-' || t === 'to' || t === 'or') {
      const unit = isNumber(last) ? undefined : last;
      const low = unit === undefined ? last : out.at(-2);
      if (valueOf(low) < valueOf(next) && (unit === undefined || (UNITS.has(unit) && third === unit))) {
        out.splice(-(unit === undefined ? 1 : 2), 2, `${low}~${next!.slice(1)}`);
        i++;
      } else if (t !== '-') out.push(t);
    } else out.push(t);
  }
  return out;
}

/** A piece of a text in tokens. Counted in tokens, with the letter as the part after the point. */
interface Span { from: number; to: number }
const LETTER = 1 / 1024;

/** Where inner stands when it starts at this token of outer, or null. Japanese has no spaces, so there an end may be part of a longer piece. */
function standsAt(outer: Token[], inner: Token[], at: number, isSame = (a: Token, b: Token) => a === b): Span | null {
  const span = { from: at, to: at + inner.length };
  const fits = inner.length > 0 && inner.every((t, i) => {
    const there = outer[at + i];
    if (there !== undefined && isSame(there, t)) return true;
    if (there === undefined || isNumber(t) || isNumber(there) || !NO_EDGES.test(t)) return false;
    if (i === 0 && there.endsWith(t)) span.from = at + (there.length - t.length) * LETTER;
    else if (i === inner.length - 1 && there.startsWith(t)) span.to = at + i + t.length * LETTER;
    else return false;
    return true;
  });
  return fits ? span : null;
}

/** "2 garlic cloves" as "2 cloves garlic", so that a unit always comes before the name of what it measures. */
function unitFirst(text: Token[], names: Token[][]): Token[] {
  const out = [...text];
  out.forEach((t, i) => {
    if (!isNumber(t)) return;
    const from = i + 1 + out.slice(i + 1).findIndex((next) => !SIZES.has(next));
    const name = names.find((n) => UNITS.has(out[from + n.length] ?? '') && standsAt(out, n, from, isSameWord));
    if (name) out.splice(from, name.length + 1, out[from + name.length]!, ...out.slice(from, from + name.length));
  });
  return out;
}

/** Everywhere the text has this whole name, whatever its endings. */
const spansOf = (text: Token[], name: Token[]): Span[] => text.flatMap((_, at) => standsAt(text, name, at, isSameWord) ?? []);
/** Where inner starts in outer, or -1. */
const find = (outer: Token[], inner: Token[]): number => outer.findIndex((_, at) => standsAt(outer, inner, at));
const overlap = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;
const isInside = (a: Span, b: Span): boolean => b.from <= a.from && a.to <= b.to;
/** "butter" in "peanut butter". */
const isPartOf = (a: Span, b: Span): boolean => isInside(a, b) && (b.from < a.from || a.to < b.to);

/** True when these words are in the text, letter for letter, and no number at either end was cut short: "400 g tins" isn't all of "2 x 400 g tins". */
function isIn(text: string, quote: string): boolean {
  if (!containsWords(spelledOut(text), spelledOut(quote))) return false;
  const [all, said] = [read(text), read(quote)];
  const at = find(all, said);
  return at !== -1 && !(isNumber(said[0]) && all[at - 1] === 'x');
}

/** The same word, give or take an ending, as in Estonian "manna" and "mannat". "Butternut" isn't "butter" with an ending. */
function isSameWord(a: Token, b: Token): boolean {
  if (a === b || isNumber(a) || isNumber(b)) return a === b;
  let same = 0;
  while (a[same] !== undefined && a[same] === b[same]) same++;
  return same > 4 && Math.max(a.length, b.length) - same < 3;
}

/** Words of the name that stand together, whatever their order, without the rest: "soy" for "soy sauce", "cloves garlic" for "garlic cloves". */
function partsOf(said: Token[], name: Token[]): Span[] {
  const parts: (Span & { counts: boolean })[] = [];
  said.forEach((token, at) => {
    for (const word of name) {
      if (isNumber(word)) continue;
      const span = standsAt([token], [word], 0, isSameWord);
      if (!span) continue;
      const last = parts.at(-1);
      const counts = word.length > 2 || NO_EDGES.test(word);
      if (last?.to === at + span.from) Object.assign(last, { to: at + span.to, counts: last.counts || counts });
      else parts.push({ from: at + span.from, to: at + span.to, counts });
      break;
    }
  });
  return parts.filter((part) => part.counts);
}

/** With these, "a pinch of salt and pepper" is a pinch of both. "2 tbsp oil and honey" doesn't say how much honey. */
const VAGUE = new Set(['pinch', 'dash', 'splash', 'drizzle', 'glug', 'drop', 'knob', 'handful']);

/**
 * True when the amount in the quote is this ingredient's and not another's. `before` and `after` are the words around
 * the quote, which can have cut a name short: "30 g butter" out of "30 g butter beans".
 */
function isFor({ before, said, after }: { before: Token[]; said: Token[]; after: Token[] }, amount: Token[], name: Token[], others: Token[][]): boolean {
  const all = [...before, ...said, ...after];
  const quote = { from: before.length, to: before.length + said.length };
  const here = standsAt(said, amount, find(said, amount))!;
  const given = { from: here.from + quote.from, to: here.to + quote.from };
  const theirs = others.flatMap((other) => spansOf(all, other)).filter((span) => overlap(span, quote));

  const whole = spansOf(all, name).filter((own) => overlap(own, quote) && !theirs.some((their) => isPartOf(own, their)));
  const parts = partsOf(said, name).map(({ from, to }) => ({ from: from + quote.from, to: to + quote.from }))
    .filter((own) => !theirs.some((their) => overlap(own, their) && !isPartOf(their, own)));

  const isNextTo = (a: Span, b: Span) => a.to <= b.from && all.slice(Math.ceil(a.to), Math.floor(b.from)).every((t) => t === 'of');
  return (whole.length ? whole : parts).some((own) => {
    const rivals = theirs.filter((their) => isInside(their, quote) && !overlap(their, own) && !overlap(their, given));
    // The cloves in "2 cloves garlic" are garlic.
    if (isInside(own, given)) return !(rivals.length && UNITS.has(all[Math.floor(own.from)]!));
    const isShared = all[Math.ceil(given.to)] === 'each' || (amount.some((t) => VAGUE.has(t)) && all[Math.floor(own.from) - 1] === 'and');
    return isShared || !rivals.some((their) => (given.to <= their.from && their.to <= own.from) || (own.to <= their.from && their.to <= given.from)
      || (isNextTo(own, given) && isNextTo(given, their)) || (isNextTo(their, given) && isNextTo(given, own)));
  });
}

/** True when the text names this ingredient on its own, and not only inside another's name: "peanut butter" doesn't name butter. */
export function namesApart(text: string, name: string, others: string[]): boolean {
  if (!names(text, name)) return false;
  const [all, own] = [read(text), read(name)];
  const theirs = others.map(read).flatMap((other) => spansOf(all, other));
  const spans = spansOf(all, own);
  return !spans.length || spans.some((span) => !theirs.some((their) => isPartOf(span, their)));
}

export interface GivenAmount { text: string; quantity: number | null; quantity_max: number | null; unit: string | null }

/**
 * True when the quote is in the text, is about this ingredient, and gives exactly this amount. `others` are the
 * other ingredients: a quote that also holds one of those and a second amount could mean either.
 */
export function backsAmount(text: string, quote: string | null, amount: GivenAmount, name: string, others: string[] = []): boolean {
  if (quote === null || !isIn(text, quote)) return false;
  const [own, theirs] = [read(name), others.map(read)];
  const asWritten = [read(text), read(quote), read(amount.text)] as const;
  const [all, said, wanted] = asWritten.map((words) => unitFirst(words, [own, ...theirs])) as [Token[], Token[], Token[]];
  return gives(...asWritten, amount, own, theirs) || gives(all, said, wanted, amount, own, theirs);
}

function gives(all: Token[], said: Token[], wanted: Token[], amount: GivenAmount, own: Token[], theirs: Token[][]): boolean {
  const at = find(said, wanted);
  if (at === -1) return false;
  const longest = Math.max(own.length, ...theirs.map((other) => other.length));
  const isIts = all.some((_, start) => standsAt(all, said, start)
    && isFor({ before: all.slice(Math.max(0, start - longest), start), said, after: all.slice(start + said.length, start + said.length + longest) }, wanted, own, theirs.filter((other) => other.join(' ') !== own.join(' '))));
  if (!isIts) return false;
  // Two 400 g tins aren't 400 g.
  if (isNumber(wanted[0]) && (said[at - 1] === 'x' || isNumber(said[at - 1]))) return false;

  const rest = said.filter((t, i) => isNumber(t) && (i < at || i >= at + wanted.length));
  if (rest.length && theirs.some((other) => find(own, other) === -1 && find(said, other) !== -1)) return false;

  if (amount.quantity === null) return true;
  const number = numberFor(amount.quantity, amount.quantity_max);
  const i = wanted.findIndex(isNumber);
  if (wanted[i] !== number) return false;
  if (amount.unit === null) return !UNITS.has(said.slice(at + i + 1).find((t) => !SIZES.has(t)) ?? '');
  const unit = read(amount.unit);
  const after = wanted[i + 1] === 'x' ? i + 2 : i + 1;
  const size = wanted.slice(after).findIndex((t) => !SIZES.has(t));
  return [after, after + size].some((from) => find(wanted.slice(from, from + unit.length), unit) === 0) || find(wanted.slice(Math.max(0, i - unit.length), i), unit) === 0;
}

/** The unit in "2 tins", as it's spelled there. Null in "2" or "2 large". */
export function unitIn(text: string): string | null {
  const [, word] = /^[\d\s.,/~\u00bc-\u00be\u2150-\u215e\u2010-\u2015-]*\d?\s*(\p{L}+)/u.exec(text.trim()) ?? [];
  return word && /^[\d\u00bc-\u00be\u2150-\u215e]/.test(text.trim()) && UNITS.has(asWord(word.toLowerCase())) ? word : null;
}

/** Ends the search for what a number counts: "serves 2 with rice". */
const NOT_COUNTED = new Set(['-', 'with', 'and', 'or', 'as', 'for', 'in', 'to']);

/** For servings. The number has to stand next to a word that isn't a unit or one of the ingredients, so neither "2 tbsp" nor "2 large eggs" backs "serves 2". */
export function backsCount(text: string, quote: string | null, count: number, max: number | null, of: string | null, ingredients: string[] = []): boolean {
  if (quote === null || !isIn(text, quote)) return false;
  const said = read(quote);
  const at = said.indexOf(numberFor(count, max));
  if (at === -1 || said.length === 1 || UNITS.has(said[at + 1] ?? '')) return false;
  const others = ingredients.map(read);
  if (of !== null) return find(said, read(of)) !== -1 && !others.some((other) => other.join(' ') === read(of).join(' '));
  const next = said.slice(at + 1, at + 4);
  const end = next.findIndex((t) => NOT_COUNTED.has(t));
  const counted = end === -1 ? next : next.slice(0, end);
  return !others.some((other) => partsOf(counted, other).length);
}

/** For how long a dish takes: "1 hour 15" backs 75. A sum of two times is ours, so "10 min prep, 20 min cooking" doesn't back 30. */
export function backsMinutes(text: string, quote: string | null, minutes: number): boolean {
  if (quote === null || !isIn(text, quote)) return false;
  const said = read(quote).filter((t) => t !== 'and');
  const isMinute = (t: Token | undefined) => t?.startsWith('minu') ?? false; // also minuti, Minuten and minuutit
  return said.some((t, i) => {
    if (isMinute(said[i + 1])) return valueOf(t) === minutes && said[i - 1] !== 'hour';
    if (said[i + 1] !== 'hour') return false;
    const after = isMinute(said[i + 3]) || said[i + 3] === undefined ? valueOf(said[i + 2]) : NaN;
    return valueOf(t) * 60 + (after < 60 ? after : 0) === minutes;
  });
}

/** True when every number in our words is in theirs. */
export function holdsNumbers(theirs: string, ours: string): boolean {
  const said = read(theirs);
  const saysOne = /\b(?:1|one)\b/i.test(ours); // "add a pinch" doesn't
  return !read(ours).some((t) => isNumber(t) && (t !== '#1' || saysOne) && !said.includes(t));
}

/** The quote is in the text, and holds every number in our words. They may be in another language than the quote. */
export const backsNumbers = (text: string, quote: string | null, ours: string): boolean => quote !== null && isIn(text, quote) && holdsNumbers(quote, ours);

/** For a step in our words: as above, and the quote shares a word with the step. */
export function backsStep(text: string, quote: string | null, step: string): boolean {
  if (!backsNumbers(text, quote, step)) return false;
  const [said, told] = [read(quote!), read(step)];
  const near = (a: Token, b: Token) => !isNumber(a) && !isNumber(b) && ((a === b && a.length > 2) || (a.length > 3 && a.slice(0, 4) === b.slice(0, 4)) || sharesTwo(a, b));
  return told.some((t) => said.some((s) => near(t, s)));
}

/** Two of the same Japanese or Chinese characters in a row, as there are no words to compare. */
const sharesTwo = (a: string, b: string): boolean => [...a].some((ch, i, all) => NO_EDGES.test(ch) && all[i + 1] !== undefined && b.includes(ch + all[i + 1]));

const numberFor = (low: number, high: number | null): Token => (high === null || high === low ? asNumber(low) : `${asNumber(low)}~${asNumber(high).slice(1)}`);

/**
 * JSON.parse for values that go into a jsonb column. Postgres refuses a null character or half an emoji
 * there, and one of those in a caption would lose the whole delivery. Keep the raw text next to it.
 */
export const parseForJsonb = (raw: string): unknown =>
  JSON.parse(raw, (_key, v: unknown) => (typeof v === 'string' ? v.replaceAll('\0', '').toWellFormed() : v));

/** Deeper than any real file. */
const MAX_DEPTH = 200;

/**
 * True for a stranger's file with lists in lists in lists. JSON.parse takes up to 100 bytes for each of them, outside
 * the memory that Node can put a limit on. Look before parsing.
 */
export function isTooDeep(json: string): boolean {
  let depth = 0;
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i);
    if (ch === 0x22) { // a string: on to its end
      while (++i < json.length && json.charCodeAt(i) !== 0x22) if (json.charCodeAt(i) === 0x5c) i++;
    } else if (ch === 0x5b || ch === 0x7b) {
      if (++depth > MAX_DEPTH) return true;
    } else if (ch === 0x5d || ch === 0x7d) depth--;
  }
  return false;
}

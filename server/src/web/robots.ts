/** What a site's robots.txt lets us read, by RFC 9309. */

export const BOT = 'fondbot';

/** More than any real site has for one bot. Whoever has more is left alone, because the rest could forbid the page. */
const MAX_RULES = 5000;

/** True when these rules allow the path. Our own group counts, or else the one for everybody. The longest rule wins. */
export function isAllowed(robots: string, path: string): boolean {
  // Only these two groups are looked at. Of each only the longest rule that fits is kept, because a stranger's file can hold any number of both.
  const groups = { [BOT]: { is: false, rules: 0, longest: 0, allow: true }, '*': { is: false, rules: 0, longest: 0, allow: true } };
  type Name = keyof typeof groups;
  let now = new Set<Name>();
  let inRules = false;
  for (const line of robots.split(/\r\n?|\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    const [key, rule] = [field.toLowerCase(), value!.trim()];
    if (key === 'user-agent') {
      if (inRules) now = new Set<Name>();
      inRules = false;
      const name = rule.toLowerCase();
      if (name !== BOT && name !== '*') continue;
      now.add(name);
      groups[name].is = true;
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      for (const name of rule ? now : []) {
        const group = groups[name];
        if (++group.rules > MAX_RULES || rule.length < group.longest || !matches(rule, path)) continue;
        group.allow = key === 'allow' || (rule.length === group.longest && group.allow);
        group.longest = rule.length;
      }
    }
  }
  const { rules, allow } = groups[BOT].is ? groups[BOT] : groups['*'];
  return rules <= MAX_RULES && allow;
}

/** `*` stands for anything and a final `$` for the end. Compared piece by piece, because a pattern from a stranger can make a regular expression run for minutes. */
function matches(rule: string, path: string): boolean {
  const toEnd = rule.endsWith('$');
  const [first, ...rest] = (toEnd ? rule.slice(0, -1) : rule).split('*');
  if (!path.startsWith(first!)) return false;
  let at = first!.length;
  for (const [i, piece] of rest.entries()) {
    if (toEnd && i === rest.length - 1) return path.length - piece.length >= at && path.endsWith(piece);
    const found = path.indexOf(piece, at);
    if (found === -1) return false;
    at = found + piece.length;
  }
  return !toEnd || at === path.length;
}

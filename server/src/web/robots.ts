/** What a site's robots.txt lets us read, by RFC 9309. */

export const BOT = 'fondbot';

/** True when these rules allow the path. Our own group counts, or else the one for everybody. The longest rule wins. */
export function isAllowed(robots: string, path: string): boolean {
  const groups = new Map<string, { allow: boolean; path: string }[]>();
  let names: string[] = [];
  let inRules = false;
  for (const line of robots.split(/\r\n?|\n/)) {
    const [, field, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) ?? [];
    if (!field) continue;
    const [key, rule] = [field.toLowerCase(), value!.trim()];
    if (key === 'user-agent') {
      if (inRules) names = [];
      inRules = false;
      names.push(rule.toLowerCase());
      if (!groups.has(rule.toLowerCase())) groups.set(rule.toLowerCase(), []);
    } else if (key === 'allow' || key === 'disallow') {
      inRules = true;
      if (rule) for (const name of names) groups.get(name)!.push({ allow: key === 'allow', path: rule });
    }
  }
  const rules = (groups.get(BOT) ?? groups.get('*') ?? []).filter((r) => matches(r.path, path));
  const longest = Math.max(0, ...rules.map((r) => r.path.length));
  const deciding = rules.filter((r) => r.path.length === longest);
  return !deciding.length || deciding.some((r) => r.allow);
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

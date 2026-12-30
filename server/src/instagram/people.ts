/**
 * Who is in a delivery, and taking someone out of it. One delivery can hold messages from several people. Pure, like
 * messages.ts.
 */
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const idOf = (v: unknown): string | null => (isObject(v) && (typeof v.id === 'string' || typeof v.id === 'number') ? String(v.id) : null);

/** Everyone who wrote or was written to, apart from Fond's own account. */
export function peopleIn(payload: unknown): string[] {
  const found = list(isObject(payload) && payload.entry).filter(isObject).flatMap((entry) => list(entry.messaging).flatMap((message) => people(message, entry)));
  return [...new Set(found)];
}

function people(message: unknown, entry: Json): string[] {
  if (!isObject(message)) return [];
  return [idOf(message.sender), idOf(message.recipient)].filter((id) => id !== null && id !== idOf(entry)) as string[];
}

/**
 * The delivery without the messages to leave out. `at` is when Meta says one was sent. Null when no message is left,
 * and the same payload when nothing was left out.
 */
export function withoutMessages(payload: unknown, leaveOut: (person: string, at: number | null) => boolean): unknown {
  if (!isObject(payload) || !Array.isArray(payload.entry)) return payload;
  let before = 0, after = 0;
  const entry = payload.entry.map((e) => {
    if (!isObject(e) || !Array.isArray(e.messaging)) return e;
    const messaging = e.messaging.filter((m) => !people(m, e).some((person) => leaveOut(person, isObject(m) && typeof m.timestamp === 'number' ? m.timestamp : null)));
    before += e.messaging.length;
    after += messaging.length;
    return { ...e, messaging };
  });
  if (before === after) return payload;
  return after ? { ...payload, entry } : null;
}

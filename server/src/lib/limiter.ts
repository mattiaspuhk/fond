/** At most this many a minute for each id. Counts in memory, so a restart starts over. Answers with the seconds to wait, or 0 when there is room. */
export function limiter(most: number) {
  const minutes = new Map<string, { count: number; ends: number }>();
  return (id: string): number => {
    const now = Date.now();
    for (const [key, { ends }] of minutes) if (ends <= now) minutes.delete(key);
    const minute = minutes.get(id) ?? { count: 0, ends: now + 60_000 };
    minutes.set(id, { ...minute, count: minute.count + 1 });
    return minute.count < most ? 0 : Math.ceil((minute.ends - now) / 1000);
  };
}

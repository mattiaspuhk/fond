/**
 * JSON.parse for values that go into a jsonb column. Postgres refuses a null character or half an emoji
 * there, and one of those in a caption would lose the whole delivery. Keep the raw text next to it.
 */
export const parseForJsonb = (raw: string): unknown =>
  JSON.parse(raw, (_key, v: unknown) => (typeof v === 'string' ? v.replaceAll('\0', '').toWellFormed() : v));

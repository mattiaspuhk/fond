/**
 * What Claude costs, in US dollars per million tokens. Checked 17 December 2026 at
 * https://platform.claude.com/docs/en/about-claude/pricing. Using another model means adding its prices here.
 */
interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }

const PRICES: Record<string, { upTo: number; rates: Rates }[]> = {
  // Haiku 5.5 costs five times as much per token once the whole prompt is over 100,000 tokens.
  'claude-haiku-5-5': [
    { upTo: 100_000, rates: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
    { upTo: Infinity, rates: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
  ],
  'claude-sonnet-5-5': [{ upTo: Infinity, rates: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 } }],
  'claude-opus-5-5': [{ upTo: Infinity, rates: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 } }],
};

/** One web search by Claude, on top of its tokens: $10 for a thousand. Checked 30 December 2026, same page. */
export const WEB_SEARCH_USD = 0.01;

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Throws for a model without prices, so spend is never recorded as zero. */
export function costUsd(model: string, tokens: Tokens): number {
  const tiers = PRICES[model];
  if (!tiers) throw new Error(`No prices for ${model}. Add them to src/lib/prices.ts.`);
  const { rates } = tiers.find((t) => tokens.input + tokens.cacheRead + tokens.cacheWrite <= t.upTo)!;
  return (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead + tokens.cacheWrite * rates.cacheWrite) / 1_000_000;
}

/**
 * What our own server costs for work it does itself, at Railway's prices: $20 a month for a processor and $10
 * for a GB of memory, checked 17 December 2026 at https://docs.railway.com/reference/pricing/plans.
 */
export type ServerUse = { cpuSeconds: number; gbSeconds: number };

export function serverCostUsd({ cpuSeconds, gbSeconds }: ServerUse): number {
  return (cpuSeconds * 0.000463 + gbSeconds * 0.000231) / 60;
}

/**
 * What Claude costs, in US dollars per million tokens. Checked 17 December 2026 at
 * https://platform.claude.com/docs/en/about-claude/pricing. Changing CLAUDE_MODEL_FAST means adding its prices here.
 */
interface Rates { input: number; output: number; cacheRead: number; cacheWrite: number }

const PRICES: Record<string, { upTo: number; rates: Rates }[]> = {
  // Haiku 5.5 costs five times as much per token once the whole prompt is over 100,000 tokens.
  'claude-haiku-5-5': [
    { upTo: 100_000, rates: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 } },
    { upTo: Infinity, rates: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
  ],
};

export interface Tokens { input: number; output: number; cacheRead: number; cacheWrite: number }

/** Throws for a model without prices, so spend is never recorded as zero. */
export function costUsd(model: string, tokens: Tokens): number {
  const tiers = PRICES[model];
  if (!tiers) throw new Error(`No prices for ${model}. Add them to src/lib/prices.ts.`);
  const { rates } = tiers.find((t) => tokens.input + tokens.cacheRead + tokens.cacheWrite <= t.upTo)!;
  return (tokens.input * rates.input + tokens.output * rates.output + tokens.cacheRead * rates.cacheRead + tokens.cacheWrite * rates.cacheWrite) / 1_000_000;
}

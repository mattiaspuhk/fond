/** The one way the pipeline calls Claude: structured output, cancellable, every paid call recorded. */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { z } from 'zod';
import { parseForJsonb } from '../lib/json.ts';
import { costUsd } from '../lib/prices.ts';

/** One paid step, as it goes into usage_events. */
export interface Usage {
  /** "railway" is work done on our own server, priced at what the server costs. */
  provider: 'anthropic' | 'railway';
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  costUsd: number;
}

export interface Question<T> {
  step: string;
  system: string;
  user: string | Anthropic.ContentBlockParam[];
  schema: z.ZodType<T>;
  effort: 'low' | 'medium' | 'high';
  signal: AbortSignal;
  recordUsage: (usage: Usage) => Promise<void>;
}

export type AskClaude = <T>(question: Question<T>) => Promise<T>;

/**
 * Claude gave no answer we can use, and would probably do the same again: it refused, was cut off, or was sent
 * more than it takes. The step is over. Any other error (no network, rate limit, overloaded) is worth another try of the job.
 */
export class NoUsableAnswer extends Error {}

export function askClaude(options: { model: string; apiKey?: string | undefined; fetch?: typeof fetch }): AskClaude {
  const { model, ...client } = options;
  costUsd(model, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }); // fail at startup, not after the first paid call
  // Three steps of two one-minute tries fit inside extract-post's time. The queue retries after that.
  const anthropic = new Anthropic({ ...client, timeout: 60_000, maxRetries: 1 });

  return async ({ step, system, user, schema, effort, signal, recordUsage }) => {
    let message: Anthropic.Message;
    try {
      // Not messages.parse(): when the answer is cut off or refused it throws, which loses the token
      // counts and can put part of the caption in the error.
      const { type, schema: json } = zodOutputFormat(schema);
      message = await anthropic.messages.create({
        model, system, max_tokens: 8000,
        output_config: { effort, format: { type, schema: json } },
        messages: [{ role: 'user', content: user }],
      }, { signal });
    } catch (err) {
      throw callFailed(step, err);
    }

    const { usage } = message;
    const cacheRead = usage.cache_read_input_tokens ?? 0;
    await recordUsage({
      provider: 'anthropic', step, model, inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadTokens: cacheRead,
      costUsd: costUsd(model, { input: usage.input_tokens, output: usage.output_tokens, cacheRead, cacheWrite: usage.cache_creation_input_tokens ?? 0 }),
    });

    if (message.stop_reason !== 'end_turn') throw new NoUsableAnswer(`Claude stopped early in ${step}: ${message.stop_reason}`);
    const text = message.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
    const answer = schema.safeParse(parseJson(text));
    if (!answer.success) throw new NoUsableAnswer(`Claude's answer in ${step} didn't have the right shape`);
    return answer.data;
  };
}

function parseJson(text: string): unknown {
  try {
    return parseForJsonb(text);
  } catch {
    return undefined; // the parser's own message quotes the text, which can be a caption
  }
}

/** Says what went wrong without the API's message, which may quote the request. */
function callFailed(step: string, err: unknown): Error {
  if (err instanceof Anthropic.APIUserAbortError) return new Error(`Claude call cancelled in ${step}`);
  if (!(err instanceof Anthropic.APIError)) return new Error(`Claude call failed in ${step}: ${err instanceof Error ? err.name : 'unknown error'}`);
  // Too many or too detailed stills. The same video makes the same request every time.
  if (err.status === 413) return new NoUsableAnswer(`Too much to send to Claude in ${step}`);
  return new Error(`Claude call failed in ${step}: ${[err.status ?? 'no connection', err.type, err.requestID].filter(Boolean).join(' ')}`);
}

/** Puts text from a stranger between tags it can't close. Hearts (<3) stay. */
export function asData(tag: string, text: string): string {
  return `<${tag}>\n${text.replace(/<(?!3)/g, '‹')}\n</${tag}>`;
}

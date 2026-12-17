import Anthropic from '@anthropic-ai/sdk';
import { policyFetch } from '../lib/fetchPolicy.ts';
import type { SearchProvider, SearchResponse } from './search.ts';

/**
 * Claude's web search server tool, limited to tiktok.com. Anthropic runs the search;
 * we never request TikTok ourselves. Each result gives a readable `url` and `title`
 * (for TikTok video pages the title usually carries the caption); the page text itself
 * comes back encrypted and is not readable by our code.
 */
export function claudeWebSearch(opts: { apiKey?: string | undefined; model: string }): SearchProvider {
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  return {
    name: `claude-web-search (${opts.model})`,
    async search(query: string): Promise<SearchResponse> {
      const message = await client.messages.create({
        model: opts.model,
        max_tokens: 2048,
        output_config: { effort: 'low' },
        tools: [
          {
            type: 'web_search_20260318',
            name: 'web_search',
            allowed_domains: ['tiktok.com'],
            max_uses: 1,
            // Direct calls only: result blocks come back to us unfiltered.
            allowed_callers: ['direct'],
          },
        ],
        messages: [
          {
            role: 'user',
            content: `Run exactly one web search, using exactly this query and nothing else:\n\n${query}\n\nAfter the search, reply with the single word: done.`,
          },
        ],
      });

      let queryRun = query;
      const results: SearchResponse['results'] = [];
      let error: string | undefined;
      for (const block of message.content) {
        if (block.type === 'server_tool_use' && block.name === 'web_search') {
          const q = (block.input as { query?: unknown }).query;
          if (typeof q === 'string') queryRun = q;
        }
        if (block.type === 'web_search_tool_result') {
          if (Array.isArray(block.content)) {
            for (const r of block.content) results.push({ url: r.url, title: r.title, snippet: '' });
          } else {
            error = block.content.error_code;
          }
        }
      }
      // Drop the encrypted page text before keeping the raw response: it is unreadable and large.
      const raw = JSON.parse(JSON.stringify(message, (k, v) => (k === 'encrypted_content' || k === 'encrypted_index' ? '[omitted]' : v)));
      return { queryRun, results, raw, ...(error ? { error } : {}) };
    },
  };
}

/** Brave Search API, as a baseline. Uses `site:tiktok.com` and asks for extra snippets. */
export function braveSearch(opts: { apiKey: string }): SearchProvider {
  const host = 'api.search.brave.com';
  return {
    name: 'brave',
    async search(query: string): Promise<SearchResponse> {
      const q = `site:tiktok.com ${query}`;
      const url = `https://${host}/res/v1/web/search?` + new URLSearchParams({ q, count: '10', extra_snippets: 'true', text_decorations: 'false' });
      const res = await policyFetch(url, { method: 'GET', headers: { accept: 'application/json', 'x-subscription-token': opts.apiKey } }, { kind: 'api', allowedHosts: [host] });
      const raw = (await res.json().catch(() => null)) as {
        web?: { results?: { url: string; title?: string; description?: string; extra_snippets?: string[] }[] };
      } | null;
      if (!res.ok) return { queryRun: q, results: [], raw, error: `HTTP ${res.status}` };
      const results = (raw?.web?.results ?? []).map((r) => ({
        url: r.url,
        title: r.title ?? '',
        // The description only. Extra snippets are other parts of the page and stay in `raw`.
        snippet: r.description ?? '',
      }));
      return { queryRun: q, results, raw };
    },
  };
}

/** A fake provider for tests and dry runs. Never calls the network. */
export function fakeSearch(table: Record<string, SearchResponse['results']>): SearchProvider {
  return {
    name: 'fake',
    async search(query: string) {
      const results = Object.entries(table).find(([k]) => query.includes(k))?.[1] ?? [];
      return { queryRun: query, results, raw: { fake: true, query } };
    },
  };
}

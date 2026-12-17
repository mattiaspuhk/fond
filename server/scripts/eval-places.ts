/**
 * pnpm eval:places [--runs <n>] [--only <part of an id>]
 *
 * Runs the real caption extractor, with live Claude calls, on evals/places/cases/*.json and marks it
 * against the answers in those files. No database. Costs well under a US cent per run.
 *
 * Recorded posts and captions we made up are reported apart: doing well on made-up ones proves little.
 * Map matching isn't marked yet, because there are no Apple or Google keys.
 *
 * Writes evals/results/<date>-<version>.json, except with --only or when a call didn't get through.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { score, type Case, type Score } from '../evals/places/score.ts';
import { parseDelivery } from '../src/instagram/shares.ts';
import type { ExtractionResult, Extractor } from '../src/jobs/extractPost.ts';
import { loadClaudeConfig } from '../src/lib/config.ts';
import { describeError } from '../src/lib/errors.ts';
import { captionExtractor, type CaptionData } from '../src/pipeline/captionExtractor.ts';
import { askClaude, type Usage } from '../src/pipeline/claude.ts';
import type { Sourced } from '../src/pipeline/places.ts';

const args = process.argv.slice(2);
const argValue = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(argValue('--runs') ?? 1);
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number, 1 or more');
const only = argValue('--only');
const here = new URL('..', import.meta.url).pathname;

const cases = readdirSync(join(here, 'evals/places/cases')).filter((f) => f.endsWith('.json')).sort()
  .map((f) => JSON.parse(readFileSync(join(here, 'evals/places/cases', f), 'utf8')) as Case)
  .filter((c) => !only || c.id.includes(only));
if (!cases.length) throw new Error('No cases to run');

const claude = loadClaudeConfig();
const extractor = captionExtractor(askClaude(claude));

type Post = Parameters<Extractor['run']>[0];

/** The same fields the server would have: recorded posts go through the real delivery parser. */
function toPost({ id, input }: Case): Post {
  if (!input.fixture) return { id, platform: input.platform ?? 'instagram', authorHandle: input.author ?? null, caption: input.caption ?? null } as Post;
  const payload: unknown = JSON.parse(readFileSync(join(here, 'fixtures/dm-test', input.fixture), 'utf8'));
  return { id, ...parseDelivery({ id, receivedAt: new Date(), payload }).shares[0]!.post } as unknown as Post;
}

interface Outcome { id: string; kind: Case['kind']; run: number; score?: Score; result?: ExtractionResult; usage: Usage[]; ms: number; error?: string }

async function runCase(c: Case, run: number): Promise<Outcome> {
  const usage: Usage[] = [];
  const started = Date.now();
  const base = { id: c.id, kind: c.kind, run, usage };
  try {
    const result = await extractor.run(toPost(c), { signal: AbortSignal.timeout(240_000), recordUsage: async (u) => { usage.push(u); }, earlier: null, keep: async () => {} });
    // A refused or cut-off answer counts as a wrong one. A call that never got through says nothing about quality.
    return { ...base, result, score: score(c.expected, result), ms: Date.now() - started, ...(result.error ? { error: result.error } : {}) };
  } catch (err) {
    return { ...base, ms: Date.now() - started, error: describeError(err) };
  }
}

const todo = Array.from({ length: runs }, (_, i) => cases.map((c) => [c, i + 1] as const)).flat();
const outcomes: Outcome[] = [];
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let next = todo.shift(); next; next = todo.shift()) outcomes.push(await runCase(...next));
}));
outcomes.sort((a, b) => a.id.localeCompare(b.id) || a.run - b.run);

const sum = (of: Outcome[], pick: (s: Score) => number) => of.reduce((n, o) => n + (o.score ? pick(o.score) : 0), 0);
const share = (a: number, b: number) => (b ? `${a} of ${b} (${Math.round((100 * a) / b)}%)` : 'none expected');
const cost = (of: Outcome[]) => of.flatMap((o) => o.usage).reduce((n, u) => n + u.costUsd, 0);

function summary(of: Outcome[]) {
  const marked = of.filter((o) => o.score);
  return {
    posts: new Set(of.map((o) => o.id)).size,
    'category right': share(sum(of, (s) => Number(s.categoryRight)), marked.length),
    'places found': share(sum(of, (s) => s.foundPlaces), sum(of, (s) => s.expectedPlaces)),
    'places nobody asked for': sum(of, (s) => s.extra.length),
    'right city': share(sum(of, (s) => s.rightCities), sum(of, (s) => s.expectedCities)),
    'wrong city, country or area': sum(of, (s) => s.wrongDetails.length),
    'mislabels (target 0)': marked.length ? sum(of, (s) => s.mislabels.length) : 'not measured',
    'creator labels to check by eye': sum(of, (s) => s.unchecked.length),
    'creator wrote it, marked estimated': sum(of, (s) => s.undersold.length),
    'steps that failed': marked.filter((o) => o.error).length,
    'calls that never got through': of.length - marked.length,
    cost: `$${cost(of).toFixed(6)}`,
    'cost per post': `$${(cost(of) / of.length).toFixed(6)}`,
  };
}

const show = (d: Sourced | null) => (d ? `${d.value} [${d.source}]` : '-');
for (const o of outcomes) {
  const s = o.score;
  const perfect = s && s.categoryRight && s.foundPlaces === s.expectedPlaces && !s.extra.length && !s.mislabels.length && !s.undersold.length && !s.wrongDetails.length && s.rightCities === s.expectedCities && !o.error;
  console.log(`\n${perfect ? 'ok  ' : 'LOOK'} ${o.id}${runs > 1 ? ` run ${o.run}` : ''}: ${o.result?.category ?? 'no result'} "${o.result?.title ?? ''}"${s && !s.categoryRight ? ' WRONG CATEGORY' : ''}${o.error ? ` ERROR ${o.error}` : ''}`);
  for (const p of (o.result?.data as CaptionData | null)?.places ?? []) console.log(`       ${p.name} [${p.source}] city ${show(p.city)}, country ${show(p.country)}, area ${show(p.area_hint)}`);
  if (s?.extra.length) console.log(`       not asked for: ${s.extra.join('; ')}`);
  if (s?.wrongDetails.length) console.log(`       wrong: ${s.wrongDetails.join('; ')}`);
  if (s?.unchecked.length) console.log(`       check by eye: ${s.unchecked.join('; ')}`);
  if (s?.mislabels.length) console.log(`       MISLABELLED as the creator's: ${s.mislabels.join('; ')}`);
  if (s?.undersold.length) console.log(`       marked estimated, but the creator wrote it: ${s.undersold.join('; ')}`);
  if (s && s.foundPlaces < s.expectedPlaces) console.log(`       missed ${s.expectedPlaces - s.foundPlaces} of ${s.expectedPlaces} places`);
}

const report = Object.fromEntries((['real', 'FAKE'] as const).map((kind) => [kind, outcomes.filter((o) => o.kind === kind)]).filter(([, of]) => of!.length).map(([kind, of]) => [kind as string, summary(of as Outcome[])]));
console.log(`\n${extractor.version}, ${claude.model}, ${runs} run${runs > 1 ? 's' : ''} per post`);
for (const [kind, totals] of Object.entries(report)) {
  console.log(`\n${kind === 'real' ? 'Real recorded posts' : 'FAKE captions (made up by us)'}`);
  for (const [name, value] of Object.entries(totals)) console.log(`  ${name.padEnd(36)} ${value}`);
}
console.log(`\nWhole run: $${cost(outcomes).toFixed(6)}`);

const missing = outcomes.filter((o) => !o.score).length;
if (missing) {
  console.log(`\n${missing} of ${outcomes.length} calls never got through, so this run doesn't count and isn't written.`);
  process.exitCode = 1;
} else if (!only) {
  const dir = join(here, 'evals/results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().slice(0, 10)}-${extractor.version}.json`);
  writeFileSync(file, `${JSON.stringify({ version: extractor.version, model: claude.model, runs, report, outcomes }, null, 1)}\n`);
  console.log(`Written to ${file}`);
}

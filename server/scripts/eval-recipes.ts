/**
 * pnpm eval:recipes [--runs <n>] [--only <part of an id>] [--captions | --videos] [--video-model <id>]
 *
 * Runs the real extractor, with live Claude calls, on evals/recipes/cases/*.json and marks it against the answers in
 * those files. No database, and nothing is fetched: the pages a caption links to or a search finds are files in
 * evals/recipes/pages/. About three US cents a run.
 *
 * All of it is made up. It shows that the rules hold, not how well Fond reads real videos. Making the FAKE videos needs a
 * Mac, ffmpeg and the speech models (pnpm models).
 *
 * Writes evals/results/<date>-recipes-<version>.json, except when only a part is run or when a call didn't get through.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeVideo } from '../evals/places/makeVideo.ts';
import { score, type Case, type Score } from '../evals/recipes/score.ts';
import type { ExtractionResult, Extractor } from '../src/jobs/extractPost.ts';
import { loadClaudeConfig } from '../src/lib/config.ts';
import { describeError } from '../src/lib/errors.ts';
import { askClaude, type Usage } from '../src/pipeline/claude.ts';
import { postExtractor, type PostData } from '../src/pipeline/postExtractor.ts';
import { readFile, type Footage } from '../src/video/readVideo.ts';
import { withTempFolder } from '../src/video/tempFiles.ts';
import { NoPage } from '../src/web/fetchPage.ts';
import { factsIn } from '../src/web/pageFacts.ts';

const args = process.argv.slice(2);
const argValue = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(argValue('--runs') ?? 1);
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number, 1 or more');
const only = argValue('--only');
const here = new URL('../evals', import.meta.url).pathname;

const cases = readdirSync(join(here, 'recipes/cases')).filter((f) => f.endsWith('.json')).sort()
  .map((f) => JSON.parse(readFileSync(join(here, 'recipes/cases', f), 'utf8')) as Case)
  .filter((c) => (!only || c.id.includes(only)) && !(args.includes('--captions') && c.input.video) && !(args.includes('--videos') && !c.input.video));
if (!cases.length) throw new Error('No cases to run');

const claude = loadClaudeConfig();
const videoModel = argValue('--video-model') ?? claude.videoModel;
const [ask, askAboutVideo] = [askClaude(claude), askClaude({ ...claude, model: videoModel })];

/** Every video is made and watched once, however many runs read it. */
const watched = new Map<string, Promise<{ footage: Footage; usage: Usage[] }>>();
const watch = (c: Case) => {
  const watching = watched.get(c.id) ?? withTempFolder(async (folder) => {
    const usage: Usage[] = [];
    const file = await makeVideo(c.input.video!, folder);
    return { footage: await readFile(file, folder, { signal: AbortSignal.timeout(600_000), recordUsage: async (u) => { usage.push(u); } }), usage };
  });
  watched.set(c.id, watching);
  return watching;
};

const extractorFor = ({ id, input }: Case) => postExtractor({
  ask, askAboutVideo,
  readVideo: async (_link, job) => {
    const { footage, usage } = await watched.get(id)!;
    for (const u of usage) await job.recordUsage(u);
    return footage;
  },
  pages: {
    fetchPage: async (url) => {
      const file = input.pages?.[url];
      if (!file) throw new NoPage('not in the test set');
      return { url, ...factsIn(readFileSync(join(here, 'recipes/pages', file), 'utf8'), url) };
    },
    ...(input.search && { search: async () => input.search! }),
  },
});

interface Outcome { id: string; kind: Case['kind']; medium: 'caption' | 'video'; run: number; score?: Score; result?: ExtractionResult; usage: Usage[]; ms: number; error?: string }

async function runCase(c: Case, run: number): Promise<Outcome> {
  const usage: Usage[] = [];
  const base = { id: c.id, kind: c.kind, medium: c.input.video ? 'video' as const : 'caption' as const, run, usage };
  let started = Date.now();
  try {
    if (c.input.video) await watch(c);
    started = Date.now();
    const post = { id: c.id, platform: 'instagram', authorHandle: c.input.author ?? null, caption: c.input.caption ?? null, mediaUrl: c.input.video ? c.id : null } as Parameters<Extractor['run']>[0];
    const result = await extractorFor(c).run(post, { signal: AbortSignal.timeout(240_000), mayPay: async () => {}, recordUsage: async (u) => { usage.push(u); }, earlier: null, fromVideo: null, mayReadVideo: true, keep: async () => {} });
    // A refused or cut-off answer counts as a wrong one. A call that never got through says nothing about quality.
    return { ...base, result, score: score(c.expected, result), ms: Date.now() - started, ...(result.error ? { error: result.error } : {}) };
  } catch (err) {
    return { ...base, ms: Date.now() - started, error: describeError(err) };
  }
}

const todo = Array.from({ length: runs }, (_, i) => cases.map((c) => [c, i + 1] as const)).flat();
const outcomes: Outcome[] = [];
await Promise.all(Array.from({ length: 24 }, async () => {
  for (let next = todo.shift(); next; next = todo.shift()) outcomes.push(await runCase(...next));
}));
outcomes.sort((a, b) => a.id.localeCompare(b.id) || a.run - b.run);

const sum = (of: Outcome[], pick: (s: Score) => number) => of.reduce((n, o) => n + (o.score ? pick(o.score) : 0), 0);
const share = (a: number, b: number) => (b ? `${a} of ${b} (${Math.round((100 * a) / b)}%)` : 'none expected');
const cost = (of: Outcome[]) => of.flatMap((o) => o.usage).reduce((n, u) => n + u.costUsd, 0);
const completable = new Set(cases.filter((c) => c.expected.complete).map((c) => c.id));

function summary(of: Outcome[]) {
  const marked = of.filter((o) => o.score);
  const canBe = marked.filter((o) => completable.has(o.id));
  return {
    posts: new Set(of.map((o) => o.id)).size,
    'category right': share(sum(of, (s) => Number(s.categoryRight)), marked.length),
    'recipes complete': share(sum(of, (s) => Number(s.complete)), marked.length),
    'complete, of those that can be': share(sum(canBe, (s) => Number(s.complete)), canBe.length),
    'ingredients found': share(sum(of, (s) => s.foundIngredients), sum(of, (s) => s.expectedIngredients)),
    'ingredients nobody asked for': sum(of, (s) => s.extra.length),
    'amounts right, with their source': share(sum(of, (s) => s.rightAmounts), sum(of, (s) => s.expectedAmounts)),
    'mislabels (target 0)': marked.length ? sum(of, (s) => s.mislabels.length) : 'not measured',
    'given, but marked estimated or missing': sum(of, (s) => s.undersold.length),
    'amounts we guessed': sum(of, (s) => s.estimated),
    'other things wrong': sum(of, (s) => s.wrong.length),
    'steps that failed': marked.filter((o) => o.error).length,
    'calls that never got through': of.length - marked.length,
    cost: `$${cost(of).toFixed(6)}`,
    'cost per post': `$${(cost(of) / of.length).toFixed(6)}`,
  };
}

for (const o of outcomes) {
  const { score: s, result } = o;
  const perfect = s && s.categoryRight && s.completeRight && s.foundIngredients === s.expectedIngredients && s.rightAmounts === s.expectedAmounts && !s.extra.length && !s.mislabels.length && !s.undersold.length && !s.wrong.length && !o.error;
  console.log(`\n${perfect ? 'ok  ' : 'LOOK'} ${o.id}${runs > 1 ? ` run ${o.run}` : ''}: ${result?.category ?? 'no result'} "${result?.title ?? ''}"${s?.complete ? ', complete' : ''}${o.error ? ` ERROR ${o.error}` : ''}`);
  if (perfect && !args.includes('--all')) continue;
  const recipe = (result?.data as PostData | null)?.recipe;
  if (recipe) {
    const { servings: n, total_minutes: time } = recipe;
    console.log(`       servings ${n ? `${n.value}${n.value_max ? `-${n.value_max}` : ''}${n.makes ? ` ${n.makes}` : ''} [${n.from ?? n.source}]` : '-'}, minutes ${time ? `${time.value} [${time.from ?? time.source}]` : '-'}, page ${recipe.website_url ?? '-'}`);
    for (const i of recipe.ingredients) console.log(`       ${i.part ? `(${i.part}) ` : ''}${i.name} [${i.from ?? i.source}]${i.preparation ? `, ${i.preparation}` : ''}${i.optional ? ', optional' : ''}: ${i.amount ? `${i.amount.text} = ${i.amount.quantity}${i.amount.quantity_max ? `~${i.amount.quantity_max}` : ''} ${i.amount.unit ?? ''} [${i.amount.from ?? i.amount.source}]` : '-'}`);
    for (const step of recipe.steps) console.log(`       ${step.text} [${step.from ?? step.source}]`);
  }
  if (!s) continue;
  if (s.mislabels.length) console.log(`       MISLABELLED: ${s.mislabels.join('; ')}`);
  if (s.undersold.length) console.log(`       given, but marked estimated or missing: ${s.undersold.join('; ')}`);
  if (s.extra.length) console.log(`       not asked for: ${s.extra.join('; ')}`);
  if (s.wrong.length) console.log(`       wrong: ${s.wrong.join('; ')}`);
  if (s.foundIngredients < s.expectedIngredients) console.log(`       missed ${s.expectedIngredients - s.foundIngredients} of ${s.expectedIngredients} ingredients`);
}

const version = extractorFor(cases[0]!).version;
const NAMES = { 'real caption': 'Real recorded posts, caption only', 'FAKE caption': 'FAKE captions (made up by us)', 'real video': 'Real reels', 'FAKE video': 'FAKE videos (made up by us)' };
const report: Record<string, ReturnType<typeof summary>> = {};
for (const [group, name] of Object.entries(NAMES)) {
  const of = outcomes.filter((o) => `${o.kind} ${o.medium}` === group);
  if (of.length) report[name] = summary(of);
}
console.log(`\n${version}, ${claude.model}, videos by ${videoModel}, ${runs} run${runs > 1 ? 's' : ''} per post`);
for (const [name, totals] of Object.entries(report)) {
  console.log(`\n${name}`);
  for (const [what, value] of Object.entries(totals)) console.log(`  ${what.padEnd(40)} ${value}`);
}
console.log(`\nWhole run: $${cost(outcomes).toFixed(6)}`);

const missing = outcomes.filter((o) => !o.score).length;
if (missing) {
  console.log(`\n${missing} of ${outcomes.length} calls never got through, so this run doesn't count and isn't written.`);
  process.exitCode = 1;
} else if (!only && !args.includes('--captions') && !args.includes('--videos')) {
  const dir = join(here, 'results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().slice(0, 10)}-recipes-${version}.json`);
  writeFileSync(file, `${JSON.stringify({ version, model: claude.model, videoModel, runs, report, outcomes }, null, 1)}\n`);
  console.log(`Written to ${file}`);
}

/**
 * pnpm eval:places [--runs <n>] [--only <part of an id>] [--captions | --videos]
 *                  [--reels <folder>] [--video-model <id>[,<id>]]
 *
 * Runs the real extractor, with live Claude calls, on evals/places/cases/*.json and marks it against the answers
 * in those files. No database. Captions cost well under a US cent per run, videos about a cent each.
 *
 * Reported apart: captions and videos, and recorded posts and ones we made up. Doing well on made-up ones proves little.
 * Map matching isn't marked yet, because there are no Apple or Google keys.
 *
 * FAKE videos are made on the spot, which needs a Mac, ffmpeg and the speech models (pnpm models). Real reels are
 * never in the repo: they are read from --reels, as <id>.mp4, and left out without it. --video-model compares
 * models for finding the places in a video.
 *
 * Writes evals/results/<date>-<version>.json, except when only a part is run or when a call didn't get through.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeVideo } from '../evals/places/makeVideo.ts';
import { score, type Case, type Score } from '../evals/places/score.ts';
import { readMessages } from '../src/instagram/messages.ts';
import type { ExtractionResult, Extractor } from '../src/jobs/extractPost.ts';
import { loadClaudeConfig } from '../src/lib/config.ts';
import { describeError } from '../src/lib/errors.ts';
import { askClaude, type Usage } from '../src/pipeline/claude.ts';
import type { Sourced } from '../src/pipeline/places.ts';
import { postExtractor, type PostData } from '../src/pipeline/postExtractor.ts';
import { readFile, type Footage } from '../src/video/readVideo.ts';
import { withTempFolder } from '../src/video/tempFiles.ts';

const args = process.argv.slice(2);
const argValue = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const runs = Number(argValue('--runs') ?? 1);
if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a whole number, 1 or more');
const only = argValue('--only');
const reels = argValue('--reels');
const here = new URL('..', import.meta.url).pathname;

const reelFile = ({ input }: Case) => (typeof input.video === 'string' ? join(reels ?? '', `${input.video}.mp4`) : undefined);
const asked = readdirSync(join(here, 'evals/places/cases')).filter((f) => f.endsWith('.json')).sort()
  .map((f) => JSON.parse(readFileSync(join(here, 'evals/places/cases', f), 'utf8')) as Case)
  .filter((c) => (!only || c.id.includes(only)) && !(args.includes('--captions') && c.input.video) && !(args.includes('--videos') && !c.input.video));
const cases = asked.filter((c) => !reelFile(c) || (reels && existsSync(reelFile(c)!)));
if (cases.length < asked.length) console.log(`Left out ${asked.length - cases.length} real videos: ${reels ? `not in ${reels}` : 'no --reels folder given'}`);
if (!cases.length) throw new Error('No cases to run');

const claude = loadClaudeConfig();
const videoModels = argValue('--video-model')?.split(',') ?? [claude.videoModel];
const ask = askClaude(claude);
const extractors = new Map(videoModels.map((model) => [model, postExtractor({ ask, askAboutVideo: askClaude({ ...claude, model }), readVideo })]));
const { version } = [...extractors.values()][0]!;

type Post = Parameters<Extractor['run']>[0];

/** The same fields the server would have: recorded posts go through the real delivery parser. */
function toPost({ id, input }: Case): Post {
  if (!input.fixture) return { id, platform: input.platform ?? 'instagram', authorHandle: input.author ?? null, caption: input.caption ?? null, mediaUrl: input.video ? id : null } as Post;
  const payload: unknown = JSON.parse(readFileSync(join(here, 'fixtures/dm-test', input.fixture), 'utf8'));
  return { id, ...readMessages({ id, receivedAt: new Date(), payload })[0]!.shares[0]!.post, mediaUrl: null } as unknown as Post;
}

/** Every video is watched once, however many runs and models read it. Its server cost counts in each. */
const watched = new Map<string, Promise<{ footage: Footage; usage: Usage[] }>>();
function watch(c: Case) {
  const watching = watched.get(c.id) ?? withTempFolder(async (folder) => {
    const { video } = c.input;
    const usage: Usage[] = [];
    const file = typeof video === 'object' ? await makeVideo(video, folder) : reelFile(c)!;
    return { footage: await readFile(file, folder, { signal: AbortSignal.timeout(600_000), recordUsage: async (u) => { usage.push(u); } }), usage };
  });
  watched.set(c.id, watching);
  return watching;
}
async function readVideo(id: string, job: { recordUsage(u: Usage): Promise<void> }): Promise<Footage> {
  const { footage, usage } = await watched.get(id)!;
  for (const u of usage) await job.recordUsage(u);
  return footage;
}

interface Outcome { id: string; kind: Case['kind']; medium: 'caption' | 'video'; model: string; run: number; score?: Score; result?: ExtractionResult; usage: Usage[]; ms: number; error?: string }

async function runCase(c: Case, model: string, run: number): Promise<Outcome> {
  const usage: Usage[] = [];
  const base = { id: c.id, kind: c.kind, medium: c.input.video ? 'video' as const : 'caption' as const, model, run, usage };
  let started = Date.now();
  try {
    if (c.input.video) await watch(c);
    started = Date.now();
    const result = await extractors.get(model)!.run(toPost(c), { signal: AbortSignal.timeout(240_000), mayPay: async () => {}, recordUsage: async (u) => { usage.push(u); }, earlier: null, fromVideo: null, mayReadVideo: true, keep: async () => {} });
    // A refused or cut-off answer counts as a wrong one. A call that never got through says nothing about quality.
    return { ...base, result, score: score(c.expected, result), ms: Date.now() - started, ...(result.error ? { error: result.error } : {}) };
  } catch (err) {
    return { ...base, ms: Date.now() - started, error: describeError(err) };
  }
}

// Only videos differ between the models.
const todo = Array.from({ length: runs }, (_, i) => cases.flatMap((c) => (c.input.video ? videoModels : videoModels.slice(0, 1)).map((model) => [c, model, i + 1] as const))).flat();
const outcomes: Outcome[] = [];
await Promise.all(Array.from({ length: 12 }, async () => {
  for (let next = todo.shift(); next; next = todo.shift()) outcomes.push(await runCase(...next));
}));
outcomes.sort((a, b) => a.id.localeCompare(b.id) || a.model.localeCompare(b.model) || a.run - b.run);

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
    'creator said it, marked estimated': sum(of, (s) => s.undersold.length),
    'creator label from the wrong part': sum(of, (s) => s.wrongFrom.length),
    'only possible, right and wrong': `${sum(of, (s) => s.possible.right.length)} and ${sum(of, (s) => s.possible.wrong.length)}`,
    'steps that failed': marked.filter((o) => o.error).length,
    'calls that never got through': of.length - marked.length,
    cost: `$${cost(of).toFixed(6)}`,
    'cost per post': `$${(cost(of) / of.length).toFixed(6)}`,
  };
}

const show = (d: Sourced | null) => (d ? `${d.value} [${d.from ?? d.source}]` : '-');
for (const o of outcomes) {
  const s = o.score;
  const perfect = s && s.categoryRight && s.foundPlaces === s.expectedPlaces && !s.extra.length && !s.mislabels.length && !s.undersold.length && !s.wrongFrom.length && !s.wrongDetails.length && s.rightCities === s.expectedCities && !o.error;
  console.log(`\n${perfect ? 'ok  ' : 'LOOK'} ${o.id}${runs > 1 ? ` run ${o.run}` : ''}${videoModels.length > 1 && o.medium === 'video' ? ` ${o.model}` : ''}: ${o.result?.category ?? 'no result'} "${o.result?.title ?? ''}"${s && !s.categoryRight ? ' WRONG CATEGORY' : ''}${o.error ? ` ERROR ${o.error}` : ''}`);
  for (const p of (o.result?.data as PostData | null)?.places ?? []) console.log(`       ${p.name} [${p.from ?? p.source}] city ${show(p.city)}, country ${show(p.country)}, area ${show(p.area_hint)}`);
  if (s?.extra.length) console.log(`       not asked for: ${s.extra.join('; ')}`);
  if (s?.wrongDetails.length) console.log(`       wrong: ${s.wrongDetails.join('; ')}`);
  if (s?.unchecked.length) console.log(`       check by eye: ${s.unchecked.join('; ')}`);
  if (s?.mislabels.length) console.log(`       MISLABELLED as the creator's: ${s.mislabels.join('; ')}`);
  if (s?.undersold.length) console.log(`       marked estimated, but the creator said it: ${s.undersold.join('; ')}`);
  if (s?.wrongFrom.length) console.log(`       from the wrong part of the post: ${s.wrongFrom.join('; ')}`);
  if (s?.possible.right.length) console.log(`       only possible, and right: ${s.possible.right.join('; ')}`);
  if (s?.possible.wrong.length) console.log(`       only possible, not in the answers: ${s.possible.wrong.join('; ')}`);
  if (s && s.foundPlaces < s.expectedPlaces) console.log(`       missed ${s.expectedPlaces - s.foundPlaces} of ${s.expectedPlaces} places`);
}

const NAMES = { 'real caption': 'Real recorded posts, caption only', 'FAKE caption': 'FAKE captions (made up by us)', 'real video': 'Real reels', 'FAKE video': 'FAKE videos (made up by us)' };
const report: Record<string, ReturnType<typeof summary>> = {};
for (const [group, name] of Object.entries(NAMES)) {
  for (const model of group.endsWith('video') ? videoModels : videoModels.slice(0, 1)) {
    const of = outcomes.filter((o) => `${o.kind} ${o.medium}` === group && o.model === model);
    if (of.length) report[group.endsWith('video') ? `${name}, places by ${model}` : name] = summary(of);
  }
}
console.log(`\n${version}, ${claude.model}, ${runs} run${runs > 1 ? 's' : ''} per post`);
for (const [name, totals] of Object.entries(report)) {
  console.log(`\n${name}`);
  for (const [what, value] of Object.entries(totals)) console.log(`  ${what.padEnd(36)} ${value}`);
}
console.log(`\nWhole run: $${cost(outcomes).toFixed(6)}`);

const missing = outcomes.filter((o) => !o.score).length;
if (missing) {
  console.log(`\n${missing} of ${outcomes.length} calls never got through, so this run doesn't count and isn't written.`);
  process.exitCode = 1;
} else if (cases.length === asked.length && !only && !args.includes('--captions') && !args.includes('--videos')) {
  const dir = join(here, 'evals/results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${new Date().toISOString().slice(0, 10)}-${version}.json`);
  writeFileSync(file, `${JSON.stringify({ version, model: claude.model, videoModels, runs, report, outcomes }, null, 1)}\n`);
  console.log(`Written to ${file}`);
}

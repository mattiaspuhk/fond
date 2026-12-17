/**
 * pnpm report:tiktok [--provider claude|brave|both] [--no-search] [--dry-run-fake] [--out <dir>]
 *
 * For each share-sheet delivery: what arrived, whether we can name the creator and the
 * video from it, and whether a licensed search API returns the caption for that exact post.
 * A search result only counts when its URL carries the same video ID.
 *
 * Never requests TikTok. Short links (vm./vt.tiktok.com, tiktok.com/t/) are counted, not resolved.
 *
 * Writes (git-ignored, private):
 *   server/private/tiktok-test/report.csv        full report, including captions
 *   server/private/tiktok-test/search/<provider>/<event>.json   raw search responses, reused on re-runs
 * And (safe to commit):
 *   server/fixtures/share-test/<n>.json           what the phone sent, URL query values redacted
 *   server/fixtures/share-test/summary.md         counts only
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asc } from 'drizzle-orm';
import { connect } from '../src/db/client.ts';
import { shareEvents } from '../src/db/schema.ts';
import { env } from '../src/lib/config.ts';
import { toCsv } from '../src/lib/csv.ts';
import { Sanitizer } from '../src/lib/sanitize.ts';
import { readShare } from '../src/tiktok/shareEvent.ts';
import { captionFromResult, judgeCompleteness, searchForPost, type SearchProvider } from '../src/tiktok/search.ts';
import { braveSearch, claudeWebSearch, fakeSearch } from '../src/tiktok/providers.ts';

const args = process.argv.slice(2);
const fake = args.includes('--dry-run-fake');
const noSearch = args.includes('--no-search');
const argValue = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const providerArg = argValue('--provider') ?? 'both';
if (!['claude', 'brave', 'both'].includes(providerArg)) throw new Error('--provider must be claude, brave or both');
const outArg = argValue('--out');
const here = new URL('..', import.meta.url).pathname;
const privateDir = outArg ?? join(here, 'private', fake ? 'dry-run/tiktok-test' : 'tiktok-test');
const fixturesDir = fake || outArg ? join(privateDir, 'share-test-fixtures') : join(here, 'fixtures', 'share-test');

interface Row { id: string; receivedAt: Date; rawBody: string; parsed: unknown; contentType: string | null }

async function loadRows(): Promise<Row[]> {
  if (fake) {
    const dir = join(here, 'fixtures', 'fake', 'share');
    return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f, i) => {
      const rawBody = readFileSync(join(dir, f), 'utf8');
      return { id: `fake-${i + 1}`, receivedAt: new Date(Date.UTC(2026, 11, 16, 13, i)), rawBody, parsed: JSON.parse(rawBody), contentType: 'application/json' };
    });
  }
  const { db, close } = connect(env.required('DATABASE_URL'));
  try {
    return await db.select().from(shareEvents).orderBy(asc(shareEvents.receivedAt));
  } finally {
    await close();
  }
}

function providers(): SearchProvider[] {
  if (noSearch) return [];
  if (fake) {
    // FAKE search results for a dry run: one exact hit, one similar-but-different video (a miss).
    return [fakeSearch({
      '7000000000000000001': [{ url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000001', title: 'FAKE caption: Best bao in Soho, 12 Example St #london #bao | TikTok', snippet: '' }],
      '7000000000000000002': [{ url: 'https://www.tiktok.com/@fake.creator/video/7000000000000000999', title: 'FAKE similar video, different ID | TikTok', snippet: '' }],
    })];
  }
  const out: SearchProvider[] = [];
  const want = (p: string) => providerArg === 'both' || providerArg === p;
  if (want('claude')) out.push(claudeWebSearch({ apiKey: env.optional('ANTHROPIC_API_KEY'), model: env.optional('SEARCH_MODEL') ?? 'claude-haiku-5-5' }));
  const brave = env.optional('BRAVE_API_KEY');
  if (want('brave') && brave) out.push(braveSearch({ apiKey: brave }));
  if (want('brave') && !brave && providerArg === 'brave') throw new Error('BRAVE_API_KEY is not set');
  return out;
}

const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

async function cachedSearch(p: SearchProvider, eventId: string, plan: { handle: string | null; videoId: string }) {
  const dir = join(privateDir, 'search', slug(p.name));
  const file = join(dir, `${eventId}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as Awaited<ReturnType<typeof searchForPost>>;
  const r = await searchForPost(p, plan);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(r, null, 2));
  return r;
}

const rows = await loadRows();
const ps = providers();
mkdirSync(privateDir, { recursive: true });
mkdirSync(fixturesDir, { recursive: true });
const sanitizer = new Sanitizer();

const report: Record<string, string>[] = [];
const counts = { total: 0, full: 0, idOnly: 0, short: 0, none: 0, photo: 0, withExtraText: 0, searched: 0, hits: {} as Record<string, number>, complete: {} as Record<string, number> };
const shapes = new Map<string, number>();

let n = 0;
for (const row of rows) {
  n++;
  counts.total++;
  const r = readShare(row.rawBody, row.parsed);
  const t = r.tiktok;
  if (r.handleAndId === 'yes') counts.full++;
  else if (r.handleAndId === 'id only') counts.idOnly++;
  else if (r.handleAndId === 'no: short link') counts.short++;
  else counts.none++;
  if (t?.kind === 'photo') counts.photo++;
  if (r.extraText) counts.withExtraText++;
  if (t) shapes.set(t.shape, (shapes.get(t.shape) ?? 0) + 1);

  const line: Record<string, string> = {
    n: String(n),
    received: row.receivedAt.toISOString(),
    content_type: row.contentType ?? '',
    sent_keys: row.parsed && typeof row.parsed === 'object' && !Array.isArray(row.parsed) ? Object.keys(row.parsed).join(' ') : '(not a JSON object)',
    input_type: row.parsed && typeof row.parsed === 'object' && 'input_type' in row.parsed ? String((row.parsed as { input_type: unknown }).input_type) : '',
    url_count: String(r.urls.length),
    tiktok_link_shape: t?.shape ?? '',
    query_keys: t?.queryKeys.join(' ') ?? '',
    handle: t?.handle ?? '',
    video_id: t?.videoId ?? '',
    handle_and_id: r.handleAndId,
    extra_text_length: String([...r.extraText].length),
    extra_text: r.extraText,
  };

  for (const p of ps) {
    const key = slug(p.name);
    if (!t?.videoId) {
      line[`${key}:hit`] = 'not searched (no video ID)';
      continue;
    }
    counts.searched++;
    try {
      const res = await cachedSearch(p, row.id, { handle: t.handle, videoId: t.videoId });
      const hit = res.hit;
      line[`${key}:queries`] = res.attempts.map((a) => a.response.queryRun).join(' || ');
      line[`${key}:hit`] = hit ? 'yes' : 'no';
      line[`${key}:other_videos_returned`] = String(res.attempts.reduce((s, a) => s + a.outcome.otherVideoIds.length, 0));
      if (hit?.outcome.match) {
        counts.hits[key] = (counts.hits[key] ?? 0) + 1;
        const caption = captionFromResult(hit.outcome.match);
        const j = judgeCompleteness(caption);
        counts.complete[`${key}:${j.verdict}`] = (counts.complete[`${key}:${j.verdict}`] ?? 0) + 1;
        line[`${key}:result_url`] = hit.outcome.match.url;
        line[`${key}:caption_length`] = String([...caption].length);
        line[`${key}:completeness`] = `${j.verdict} (${j.reason})`;
        line[`${key}:caption`] = caption;
      }
      const errs = res.attempts.map((a) => a.response.error).filter(Boolean);
      if (errs.length) line[`${key}:errors`] = errs.join('; ');
    } catch (e) {
      line[`${key}:hit`] = `error: ${(e as Error).message}`;
    }
  }
  line['matches_app_caption (fill in by hand)'] = '';
  report.push(line);

  // Fixture: what the phone sent, with URL query values redacted.
  const safe = row.parsed !== null ? JSON.stringify(sanitizer.value(row.parsed), null, 2) : JSON.stringify({ _raw_text: sanitizer.value(row.rawBody) }, null, 2);
  writeFileSync(join(fixturesDir, `${n}.json`), safe + '\n');
}

// Every row gets every column, so the CSV lines up.
const allKeys = [...new Set(report.flatMap((r) => Object.keys(r)))];
const filled = report.map((r) => Object.fromEntries(allKeys.map((k) => [k, r[k] ?? ''])));
writeFileSync(join(privateDir, 'report.csv'), toCsv(filled));

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const withId = counts.full + counts.idOnly;
const summary = [
  `# TikTok share test: summary${fake ? ' (FAKE DRY RUN)' : ''}`,
  '',
  `Shares received: ${counts.total}`,
  `- Creator handle and video ID readable: ${counts.full} (${pct(counts.full, counts.total)})`,
  `- Video ID only: ${counts.idOnly}`,
  `- Short link, no video ID (not resolved, by policy): ${counts.short} (${pct(counts.short, counts.total)})`,
  `- No TikTok link found: ${counts.none}`,
  `- Photo posts: ${counts.photo}`,
  `- Arrived with words besides the link: ${counts.withExtraText}`,
  '',
  'Link shapes:',
  ...[...shapes].map(([s, c]) => `- \`${s}\`: ${c}`),
  '',
  'Search (only posts with a video ID were searched; a hit needs the same video ID in the result URL):',
  ...(ps.length ? ps.map((p) => {
    const k = slug(p.name);
    return `- ${p.name}: ${counts.hits[k] ?? 0} of ${withId} exact hits (${pct(counts.hits[k] ?? 0, withId)})` +
      ['looks complete', 'cut', 'unclear', 'empty or generic'].map((v) => `; ${v}: ${counts.complete[`${k}:${v}`] ?? 0}`).join('');
  }) : ['- not run']),
  '',
  'Completeness is a heuristic. Compare each caption with the TikTok app and fill in the last column of the private report.',
].join('\n');
writeFileSync(join(fixturesDir, 'summary.md'), summary + '\n');

console.table(filled.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !/caption$|extra_text$|queries|result_url|received/.test(k)))));
console.log('\n' + summary);
console.log(`\nPrivate report: ${join(privateDir, 'report.csv')}\nFixtures: ${fixturesDir}`);

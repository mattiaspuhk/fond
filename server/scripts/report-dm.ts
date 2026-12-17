/**
 * pnpm report:dm
 *
 * Reads valid Meta deliveries and prints one row per shared item. Writes
 *   server/fixtures/dm-test/report.csv           (sender IDs replaced with fakes)
 *   server/fixtures/dm-test/<n>.json             (one message per file, sanitised, re-signed)
 *   server/fixtures/dm-test/signatures.json      (X-Hub-Signature-256 for each file, test secret)
 * Run it the same day the reels are sent: CDN links in payloads usually expire within hours.
 *
 * Options: --dry-run-fake  use the FAKE fixtures in fixtures/fake/ instead of the database,
 *                          and write to a scratch folder instead of fixtures/dm-test/.
 *          --out <dir>     write somewhere other than fixtures/dm-test/ (e.g. for a local test database)
 *          --no-head       don't HEAD-request CDN links (for fake rows in a local database)
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { connect } from '../src/db/client.ts';
import { webhookEvents } from '../src/db/schema.ts';
import { required } from '../src/lib/config.ts';
import { FetchBlockedError, policyFetch } from '../src/lib/fetchPolicy.ts';
import { Sanitizer } from '../src/lib/sanitize.ts';
import { signBody } from '../src/meta/signature.ts';
import { captionCut, extractItems, linkKindFromContentType, linkKindFromShape, type DeliveryRow } from '../src/instagram/dmReport.ts';
import { toCsv } from '../src/lib/csv.ts';
import { FIXTURE_TEST_SECRET } from '../src/lib/fixtureSecret.ts';

const fake = process.argv.includes('--dry-run-fake');
const here = new URL('..', import.meta.url).pathname;
const outArg = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : undefined;
const noHead = fake || process.argv.includes('--no-head');
const outDir = outArg ?? (fake ? join(here, 'private', 'dry-run', 'dm-test') : join(here, 'fixtures', 'dm-test'));

async function loadRows(): Promise<DeliveryRow[]> {
  if (fake) {
    const dir = join(here, 'fixtures', 'fake', 'meta');
    return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f, i) => ({
      id: `fake-${i + 1}`,
      receivedAt: new Date(Date.UTC(2026, 11, 16, 12, i)),
      payload: JSON.parse(readFileSync(join(dir, f), 'utf8')),
    }));
  }
  const { db, close } = connect(required('DATABASE_URL'));
  try {
    const rows = await db.select().from(webhookEvents).where(eq(webhookEvents.signatureValid, true)).orderBy(asc(webhookEvents.receivedAt));
    return rows.map((r) => ({ id: r.id, receivedAt: r.receivedAt, payload: r.payload }));
  } finally {
    await close();
  }
}

/** HEAD a CDN link that Meta's payload handed us, following up to 3 redirects, never to a page. */
async function headKind(url: string): Promise<{ kind: string; detail: string }> {
  if (noHead) return { kind: 'unknown', detail: 'not checked (--no-head or fake run)' };
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    try {
      const res = await policyFetch(current, { method: 'HEAD' }, { kind: 'official-api-media-head' });
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, current).toString();
        continue;
      }
      const ct = res.headers.get('content-type');
      return { kind: linkKindFromContentType(ct), detail: `HEAD ${res.status} ${ct ?? 'no content-type'}${hop ? ` after ${hop} redirect(s) to ${new URL(current).hostname}` : ''}` };
    } catch (e) {
      if (e instanceof FetchBlockedError) return { kind: 'page', detail: `redirects to a page, not requested: ${e.message}` };
      return { kind: 'unknown', detail: `HEAD failed: ${(e as Error).message}` };
    }
  }
  return { kind: 'unknown', detail: 'too many redirects' };
}

const rows = await loadRows();
const items = extractItems(rows);
const sanitizer = new Sanitizer();
const captionLengths = items.filter((i) => i.caption !== null).map((i) => [...i.caption!].length);

const table: Record<string, string>[] = [];
mkdirSync(outDir, { recursive: true });
const signatures: Record<string, string> = {};

const seen = new Map<string, number>();
let n = 0;
for (const item of items) {
  n++;
  const key = item.videoId ?? item.mediaId ?? item.shortcode;
  const dupeOf = key ? seen.get(key) : undefined;
  if (key && dupeOf === undefined) seen.set(key, n);
  let linkKind = '';
  let linkDetail = '';
  if (item.url) {
    const s = linkKindFromShape(item.url);
    if (s.needsHead) {
      const h = await headKind(item.url);
      linkKind = h.kind;
      linkDetail = h.detail;
    } else {
      linkKind = s.kind;
      linkDetail = 'from host and path';
    }
  }
  table.push({
    n: String(n),
    received: item.received.toISOString(),
    sender: item.senderId ? sanitizer.fakeId(item.senderId) : '',
    kind: item.kind,
    flags: item.flags.join(' '),
    video_id: item.videoId ?? '',
    media_id: item.mediaId ?? '',
    link_shape: item.linkShape ?? '',
    shortcode: item.shortcode ?? '',
    caption_length: item.caption === null ? '' : String([...item.caption].length),
    caption_cut: item.caption === null ? '' : captionCut(item.caption, captionLengths),
    link_kind: linkKind,
    link_check: linkDetail,
    thumbnail: item.thumbnailUrls.length ? `yes (${item.thumbnailUrls.length})` : 'no',
    extra_fields: item.extraFields.join(' '),
    text_length: item.text === null ? '' : String([...item.text].length),
    same_post_as: dupeOf ? `#${dupeOf}` : '',
  });

  // Fixture: this one message as a single-message delivery, sanitised and re-signed.
  const body = JSON.stringify(
    sanitizer.value({ object: 'instagram', entry: [{ id: item.entryId, time: item.timestamp, messaging: [item.messaging] }] }),
    null,
    2,
  ) + '\n';
  const file = `${n}.json`;
  if (item.attachmentIndex === null || item.attachmentIndex === 0) {
    writeFileSync(join(outDir, file), body);
    signatures[file] = signBody(body, FIXTURE_TEST_SECRET);
  }
}

writeFileSync(join(outDir, 'report.csv'), toCsv(table));
writeFileSync(join(outDir, 'signatures.json'), JSON.stringify({ _note: `Signed with the test secret "${FIXTURE_TEST_SECRET}", not a real one.`, ...signatures }, null, 2) + '\n');

console.table(table.map(({ n, kind, flags, video_id, shortcode, caption_length, caption_cut, link_kind, thumbnail, extra_fields }) => ({ n, kind, flags, video_id, shortcode, caption_length, caption_cut, link_kind, thumbnail, extra_fields })));
console.log(`\n${items.length} item(s) from ${rows.length} valid deliveries. Wrote ${outDir}`);

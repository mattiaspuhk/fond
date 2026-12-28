/**
 * What only a real Postgres can show: the other tests use an in-memory one with a single connection, so
 * nothing ever overlaps. Skipped unless TEST_DATABASE_URL is set:
 *   TEST_DATABASE_URL=postgres://fond:fond@localhost:5433/fond pnpm test realPostgres
 * Makes its own database on that server and removes it afterwards.
 */
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimLink, newLinkCode } from '../src/accounts/accounts.ts';
import { connect, runMigrations, type Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { extractPost, placeholderExtractor, type Extractor } from '../src/jobs/extractPost.ts';
import { processWebhook } from '../src/jobs/processWebhook.ts';
import { createBoss, EXTRACT_POST, ensureQueues } from '../src/jobs/queue.ts';
import { startWorkers } from '../src/jobs/workers.ts';
import { newId } from '../src/lib/ids.ts';

const server = process.env.TEST_DATABASE_URL;

describe.skipIf(!server)('on a real Postgres', () => {
  const name = `fond_test_${Date.now()}`;
  let admin: postgres.Sql, sql: postgres.Sql, db: Db, url: string, close: () => Promise<void>;

  beforeAll(async () => {
    admin = postgres(server!, { max: 1 });
    await admin.unsafe(`create database ${name}`);
    url = Object.assign(new URL(server!), { pathname: `/${name}` }).toString();
    await Promise.all([runMigrations(url), runMigrations(url)]); // web and worker start together
    sql = postgres(url, { max: 2, onnotice: () => {} });
    ({ db, close } = connect(url));
  });
  afterAll(async () => {
    await close?.();
    await sql?.end();
    await admin.unsafe(`drop database if exists ${name} with (force)`);
    await admin.end();
  });

  it('120 overlapping deliveries of 10 reels from 12 people make 10 posts and 120 saves', async () => {
    const ids = await Promise.all(Array.from({ length: 120 }, (_, i) => {
      const reel = Math.floor(i / 12), person = i % 12; // neighbours share a reel, so the same one is saved at the same moment
      const id = `1000000000000000${reel}`, link = `https://www.instagram.com/reel/FAKE${reel}/`;
      const content = [
        { text: link },
        { attachments: [{ type: 'unsupported_type', payload: { url: `https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=${id}&signature=FAKE` } }] },
        { attachments: [{ type: 'ig_reel', payload: { url: link, title: 'FAKE caption', reel_video_id: id } }] },
      ][(person + reel) % 3]!;
      const payload = { object: 'instagram', entry: [{ id: 'FAKE_ACCOUNT', messaging: [{ sender: { id: `FAKE_${person}` }, timestamp: Date.now(), message: { mid: `FAKE_${i}`, ...content } }] }] };
      return drizzleStore(db).insertWebhookEvent({ signatureValid: true, signedWith: null, object: 'instagram', payload, headers: {}, rawBody: '' });
    }));
    const queue = { extractPost: async () => {}, sendReply: async () => {} };
    await Promise.all(ids.map((id) => processWebhook(db, queue, id, placeholderExtractor)));
    const [n] = await sql`select (select count(*)::int from posts) posts, (select count(*)::int from saves) saves, (select count(*)::int from users) users, (select count(*)::int from post_keys) keys`;
    expect(n).toEqual({ posts: 10, saves: 120, users: 12, keys: 20 });
  });

  it.each([['the first extraction', false], ['one with nothing left to do', true]])('a save that lands while %s is waiting is not missed', async (_name, extractedBefore) => {
    const id = newId();
    await sql`insert into posts (id, platform, media_url) values (${id}, 'instagram', 'https://example.com')`;
    if (extractedBefore) await extractPost(db, id, placeholderExtractor, new AbortController().signal);
    let job: Promise<void> | undefined;
    await sql.begin(async (tx) => {
      // What a save does: lock the post, add to it, and skip adding a job because one is waiting. That job starts now.
      await tx`select 1 from posts where id = ${id} for update`;
      await tx`update posts set caption = 'FAKE caption', content_version = 2 where id = ${id}`;
      job = extractPost(db, id, placeholderExtractor, new AbortController().signal);
      await new Promise((r) => setTimeout(r, 200));
    });
    await job;
    expect(await sql`select content_version, title from extractions where post_id = ${id} and is_current`).toEqual([{ content_version: 2, title: 'FAKE caption' }]);
  });

  it('two people who open the same link at the same moment do not both get the account', async () => {
    for (let round = 0; round < 10; round++) {
      const [instagram, ann, bob] = [newId(), newId(), newId()];
      await sql`insert into users ${sql([{ id: instagram, ig_sender_id: `FAKE_LINK_${round}`, apple_sub: null }, { id: ann, ig_sender_id: null, apple_sub: `FAKE_ANN_${round}` }, { id: bob, ig_sender_id: null, apple_sub: `FAKE_BOB_${round}` }])}`;
      const code = await newLinkCode(db, instagram);
      const got = await Promise.all([claimLink(db, ann, code), claimLink(db, bob, code)]);
      expect(got.filter((g) => typeof g !== 'string')).toHaveLength(1);
      expect(got).toContain('instagram_taken');
      expect(await sql`select count(*)::int n from users where id in ${sql([instagram, ann, bob])}`).toEqual([{ n: 2 }]);
    }
  });

  it('extractions that never answer do not hold up the next one', async () => {
    const boss = createBoss({ connectionString: url, max: 2, supervise: false, schedule: false });
    await boss.start();
    await ensureQueues(boss);
    const ids = Array.from({ length: 5 }, newId); // one more than run at once
    const run: Extractor['run'] = (post, job) => (post.id === ids[4] ? placeholderExtractor.run(post, job) : new Promise(() => {}));
    for (const id of ids) {
      await sql`insert into posts (id, platform) values (${id}, 'instagram')`;
      await boss.send(EXTRACT_POST, { postId: id }, { singletonKey: id, retryLimit: 0, expireInSeconds: 1 });
    }
    await startWorkers(boss, db, { version: 'hangs', run });
    await expect.poll(async () => (await sql`select status from extractions where post_id = ${ids[4]!}`).map((e) => e.status), { timeout: 8000 }).toEqual(['done']);
    await boss.stop({ graceful: false });
  }, 12_000);

  it('records a job whose worker died on the last try', async () => {
    const boss = createBoss({ connectionString: url, max: 2, supervise: false, schedule: false });
    await boss.start();
    await ensureQueues(boss);
    const id = newId();
    await sql`insert into posts (id, platform) values (${id}, 'instagram')`;
    await boss.send(EXTRACT_POST, { postId: id }, { singletonKey: id, retryLimit: 0, expireInSeconds: 1 });
    await boss.fetch(EXTRACT_POST); // taken, and never finished
    await new Promise((r) => setTimeout(r, 1200));
    await boss.supervise(EXTRACT_POST);
    await startWorkers(boss, db, placeholderExtractor);
    await expect.poll(async () => (await sql`select status from extractions where post_id = ${id}`).map((e) => e.status), { timeout: 5000 }).toEqual(['failed']);
    await boss.stop({ graceful: false });
  });
});

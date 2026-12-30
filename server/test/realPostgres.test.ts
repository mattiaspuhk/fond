/**
 * What only a real Postgres can show: the other tests use an in-memory one with a single connection, so
 * nothing ever overlaps. Skipped unless TEST_DATABASE_URL is set:
 *   TEST_DATABASE_URL=postgres://fond:fond@localhost:5433/fond pnpm test realPostgres
 * Makes its own database on that server and removes it afterwards.
 */
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { claimLink, newLinkCode } from '../src/accounts/accounts.ts';
import { startImport, type Import } from '../src/accounts/addSaves.ts';
import { createApiToken } from '../src/accounts/apiTokens.ts';
import { searchSaves } from '../src/accounts/searchSaves.ts';
import { deletePerson } from '../src/accounts/deletePerson.ts';
import { connectCreator, disconnectCreator } from '../src/creators/accounts.ts';
import type { Instagram } from '../src/creators/instagram.ts';
import { syncCreator } from '../src/creators/sync.ts';
import { connect, runMigrations, type Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { extractPost, placeholderExtractor, type Extractor } from '../src/jobs/extractPost.ts';
import { processWebhook } from '../src/jobs/processWebhook.ts';
import { createBoss, EXTRACT_POST, ensureQueues, jobQueue } from '../src/jobs/queue.ts';
import { runImport } from '../src/jobs/runImport.ts';
import { startWorkers } from '../src/jobs/workers.ts';
import { encrypt } from '../src/lib/encrypt.ts';
import { newId } from '../src/lib/ids.ts';
import { allowAgent, disconnect, listConnections, swapCode, swapRefreshToken, useAccessToken } from '../src/oauth/connections.ts';
import { everyRow, TEST_KEY } from './helpers.ts';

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

  /** Someone new saves it. */
  const save = async (by: postgres.Sql | postgres.TransactionSql, postId: string) => {
    const user = newId();
    await by`insert into users (id, ig_sender_id) values (${user}, ${user})`;
    await by`insert into saves (id, user_id, post_id, source, saved_at) values (${newId()}, ${user}, ${postId}, 'ig_dm', now())`;
  };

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
    if (extractedBefore) {
      await save(sql, id);
      await extractPost(db, id, placeholderExtractor, new AbortController().signal);
    }
    let job: Promise<unknown> | undefined;
    await sql.begin(async (tx) => {
      // What a save does: lock the post, add to it, and skip adding a job because one is waiting. That job starts now.
      await tx`select 1 from posts where id = ${id} for update`;
      await tx`update posts set caption = 'FAKE caption', content_version = 2 where id = ${id}`;
      if (!extractedBefore) await save(tx, id); // nobody had it saved until now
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

  it('a code or a refresh token that comes twice at the same moment works at most once, and ends the connection', async () => {
    for (let round = 0; round < 20; round++) {
      const userId = newId(), clientId = 'https://agent.fakecorp.com/client', verifier = 'FAKE-verifier';
      await sql`insert into users (id) values (${userId})`;
      const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
      const code = () => allowAgent(db, { userId, clientId, clientName: 'FAKE', redirectUri: 'http://localhost/callback', resource: 'https://fond.test/mcp', codeChallenge });
      const twice = async <T>(work: () => Promise<T | null>) => (await Promise.all([work(), work()])).filter((got) => got !== null);
      const stolen = await code();
      expect(await twice(() => swapCode(db, { code: stolen, clientId, verifier }))).toHaveLength(1);
      expect(await listConnections(db, userId)).toEqual([]);
      const { refresh, access } = (await swapCode(db, { code: await code(), clientId, verifier }))!;
      // With the agent reading at the same time, and the person disconnecting it. None of them may get stuck on another.
      const [connection] = await listConnections(db, userId);
      const [got] = await Promise.all([
        twice(() => swapRefreshToken(db, { token: refresh, clientId })), twice(() => useAccessToken(db, access, 'https://fond.test/mcp')),
        round % 2 ? disconnect(db, userId, connection!.id) : null,
      ]);
      expect(got.length).toBeLessThanOrEqual(1);
      expect(await listConnections(db, userId)).toEqual([]);
    }
  });

  it('of two files at the same moment one is taken, and old links are found by Postgres and by us alike', async () => {
    const id = newId();
    await sql`insert into users ${sql([{ id, apple_sub: 'FAKE_TWICE' }])}`;
    const file = JSON.stringify({ saved_saved_media: ['A', 'B'].map((code, i) => ({ title: `fake.cook${i}`, string_map_data: { a: { href: `https://www.instagram.com/p/FAKEtwice${code}/`, timestamp: 1_690_000_000 } } })) });
    const both = await Promise.all([1, 2].map(() => startImport(db, { runImport: async () => {} }, id, file)));
    expect(both.filter((one) => one === 'still_importing')).toHaveLength(1);
    await runImport(db, { extractPost: async () => {} }, (both.find((one) => typeof one === 'object') as Import).id, placeholderExtractor, new AbortController().signal);
    await sql`update saves set note = ${"Zoë's 寿司"} where user_id = ${id} and author_handle = 'fake.cook1'`;
    const found = async (words: string) => (await searchSaves(db, id, { words })).saves.map((s) => s.author);
    expect(await found('fake cook')).toHaveLength(2);
    expect([await found('cook0'), await found('zoes'), await found('寿司'), await found('ook')]).toEqual([['fake.cook0'], ['fake.cook1'], ['fake.cook1'], []]);
  });

  it('linking while an import is going loses none of its saves', async () => {
    const [instagram, app] = [newId(), newId()];
    await sql`insert into users ${sql([{ id: instagram, ig_sender_id: 'FAKE_IMPORTER', apple_sub: null }, { id: app, ig_sender_id: null, apple_sub: 'FAKE_IMPORTER' }])}`;
    const file = JSON.stringify({ saved_saved_media: Array.from({ length: 1000 }, (_, i) => ({ title: 'fake', string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/FAKEimport${i}/`, timestamp: 1_690_000_000 } } })) });
    const { id } = await startImport(db, { runImport: async () => {} }, app, file) as Import;
    const run = () => runImport(db, { extractPost: async () => {} }, id, placeholderExtractor, new AbortController().signal);
    const importing = run().then(() => 'done', () => 'again'); // the queue tries again
    await new Promise((r) => setTimeout(r, 100));
    expect(typeof await claimLink(db, app, await newLinkCode(db, instagram))).toBe('object');
    if ((await importing) === 'again') await run();
    expect(await sql`select user_id, status, added from imports where id = ${id}`).toEqual([{ user_id: instagram, status: 'done', added: 1000 }]);
    expect(await sql`select count(*)::int n from saves where user_id = ${instagram}`).toEqual([{ n: 1000 }]);
  });

  it('extractions that never answer do not hold up the next one', async () => {
    const boss = createBoss({ connectionString: url, max: 2, supervise: false, schedule: false });
    await boss.start();
    await ensureQueues(boss);
    const ids = Array.from({ length: 5 }, newId); // one more than run at once
    const run: Extractor['run'] = (post, job) => (post.id === ids[4] ? placeholderExtractor.run(post, job) : new Promise(() => {}));
    for (const id of ids) {
      await sql`insert into posts (id, platform) values (${id}, 'instagram')`;
      await save(sql, id);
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

  describe('deleting someone', () => {
    const noJobs = { extractPost: async () => {}, sendReply: async () => {} };
    const share = (sender: string, reel: string, mid: string) => ({
      sender: { id: sender }, recipient: { id: 'FAKE_FOND' }, timestamp: Date.now() - 1000,
      message: { mid, attachments: [{ type: 'ig_reel', payload: { url: `https://www.instagram.com/reel/${reel}/`, title: `FAKE caption ${reel}` } }] },
    });
    const store = (...messaging: object[]) => {
      const payload = { object: 'instagram', entry: [{ id: 'FAKE_FOND', messaging }] };
      return drizzleStore(db).insertWebhookEvent({ signatureValid: true, signedWith: null, object: 'instagram', payload, headers: {}, rawBody: JSON.stringify(payload) });
    };
    const everything = () => everyRow((query) => sql.unsafe(query));
    const captions = async () => (await sql`select caption from posts where caption like 'FAKE caption GONE%' order by 1`).map((p) => p.caption);

    it('one of two people who saved the same post: nothing of theirs is left in any table, and the other keeps everything', async () => {
      const boss = createBoss({ connectionString: url, max: 2, supervise: false, schedule: false });
      await boss.start();
      await ensureQueues(boss);
      const queue = jobQueue(boss);
      const wanted = { mayAnswer: () => true };
      await processWebhook(db, queue, await store(share('FAKE_GONE_ADA', 'GONE1', 'FAKE_MID_ADA_1'), share('FAKE_STAYS_BOB', 'GONE1', 'FAKE_MID_BOB_1')), placeholderExtractor, wanted);
      await processWebhook(db, queue, await store(share('FAKE_GONE_ADA', 'GONE2', 'FAKE_MID_ADA_2')), placeholderExtractor, wanted);
      const [ada] = await sql`update users set ig_username = 'fake.ada', apple_sub = 'FAKE_APPLE_ADA', apple_refresh_token = ${encrypt('FAKE_REFRESH', TEST_KEY)} where ig_sender_id = 'FAKE_GONE_ADA' returning id`;
      await sql`update saves set note = 'FAKE_NOTE_ADA' where user_id = ${ada!.id}`;
      await sql`insert into sessions (token_hash, user_id) values ('FAKE_SESSION_ADA', ${ada!.id})`;
      await createApiToken(db, ada!.id, 'FAKE_AGENT_ADA');
      await newLinkCode(db, ada!.id);
      for (const mid of ['FAKE_MID_ADA_1', 'FAKE_MID_ADA_2']) await queue.sendReply(mid, db);
      for (const { id } of await sql`select id from posts where caption like 'FAKE caption GONE%'`) await extractPost(db, id, placeholderExtractor, new AbortController().signal);

      const [alone] = await sql`select id from posts where caption = 'FAKE caption GONE2'`;
      await sql`update extractions set category = 'recipe', data = ${sql.json({ recipe: { ingredients: [{ name: 'FAKE_ORZO_ADA' }], website_url: 'https://fakekitchen.com/_ADA' } })} where post_id = ${alone!.id}`;
      await queue.readLater(alone!.id, new Date(Date.now() + 86_400_000));

      const traces = new RegExp(`_ADA|${alone!.id}|fake\\.ada|${ada!.id}`, 'g');
      const before = await everything();
      expect(before.match(traces)!.length).toBeGreaterThan(20);
      expect(before).toMatch(/pgboss\.\w+: .*FAKE_MID_ADA_1/);

      const disconnected: string[] = [];
      const done = await deletePerson(db, { userId: ada!.id }, { encryptionKey: TEST_KEY, disconnect: async (token) => { disconnected.push(token); } });
      expect(done).toMatchObject({ found: true, leftAtApple: false });
      expect(disconnected).toEqual(['FAKE_REFRESH']);
      const after = await everything();
      expect(after.match(traces)).toBeNull();
      expect(await captions()).toEqual(['FAKE caption GONE1']);
      expect(after).not.toContain('FAKE caption GONE2'); // nor in what was found in it
      expect(await sql`select count(*)::int saves, count(e.title)::int read from saves s join users u on u.id = s.user_id join extractions e on e.post_id = s.post_id where u.ig_sender_id = 'FAKE_STAYS_BOB'`).toEqual([{ saves: 1, read: 1 }]);
      expect(after).toContain('FAKE_MID_BOB_1');
      await boss.stop({ graceful: false });
    });

    it('while their messages are arriving and being handled: none of it comes back', async () => {
      for (let round = 0; round < 10; round++) {
        const [ada, bob] = [`FAKE_RACE_ADA_${round}`, `FAKE_RACE_BOB_${round}`];
        const arrive = async (i: number) => {
          await new Promise((r) => setTimeout(r, i * 2));
          const messages = [share(ada, `RACE${round}x${i}`, `MID_${ada}_${i}`), share(bob, `RACE${round}x${i}`, `MID_${bob}_${i}`)];
          await processWebhook(db, noJobs, await store(...(i % 2 ? messages : messages.reverse())), placeholderExtractor);
        };
        const remove = async () => { await new Promise((r) => setTimeout(r, round * 2)); await deletePerson(db, { senderId: ada }, null); };
        await Promise.all([...Array.from({ length: 8 }, (_, i) => arrive(i)), remove()]);
        expect(await everything()).not.toContain(ada);
        expect(await sql`select count(*)::int n from saves s join users u on u.id = s.user_id where u.ig_sender_id = ${bob}`).toEqual([{ n: 8 }]);
      }
    }, 20_000);

    it('while someone else saves the only post they had: the save and its post are both there', async () => {
      for (let round = 0; round < 10; round++) {
        const [ada, bob, reel] = [`FAKE_LAST_ADA_${round}`, `FAKE_LAST_BOB_${round}`, `LAST${round}`];
        await processWebhook(db, noJobs, await store(share(ada, reel, `MID_${ada}`)), placeholderExtractor);
        const saving = await store(share(bob, reel, `MID_${bob}`));
        await Promise.all([deletePerson(db, { senderId: ada }, null), processWebhook(db, noJobs, saving, placeholderExtractor)]);
        expect(await sql`select p.caption, count(k.key)::int keys from saves s join users u on u.id = s.user_id join posts p on p.id = s.post_id join post_keys k on k.post_id = p.id where u.ig_sender_id = ${bob} group by 1`).toEqual([{ caption: `FAKE caption ${reel}`, keys: 1 }]);
        expect(await everything()).not.toContain(ada);
      }
    }, 20_000);

    it('while their old saves are being brought in: none of it comes back', async () => {
      const boss = createBoss({ connectionString: url, max: 2, supervise: false, schedule: false });
      await boss.start();
      await ensureQueues(boss);
      const queue = jobQueue(boss);
      for (let round = 0; round < 10; round++) {
        const id = newId(), signal = new AbortController().signal;
        await sql`insert into users (id, apple_sub) values (${id}, ${`FAKE_IMPORT_ADA_${round}`})`;
        const file = JSON.stringify({ saved_saved_media: Array.from({ length: 500 }, (_, i) => ({ title: 'fake', string_map_data: { 'Saved on': { href: `https://www.instagram.com/p/ADAimport${round}x${i}/`, timestamp: 1_690_000_000 } } })) });
        const { id: importId } = await startImport(db, queue, id, file) as Import;
        const run = () => runImport(db, queue, importId, placeholderExtractor, signal);
        const importing = run().catch(() => {}); // the part it was at has nobody to save for
        await new Promise((r) => setTimeout(r, round * 25));
        await deletePerson(db, { userId: id }, null);
        await importing;
        await run(); // the queue tries again, and there is nothing to do
        const left = await everything();
        for (const trace of [id, importId, 'ADAimport']) expect(left).not.toContain(trace);
      }
      await boss.stop({ graceful: false });
    }, 30_000);

    it('while the post is being read: the job ends quietly and leaves nothing', async () => {
      await processWebhook(db, noJobs, await store(share('FAKE_READING_ADA', 'READING', 'MID_READING')), placeholderExtractor);
      const [post] = await sql`select id from posts where caption = 'FAKE caption READING'`;
      const run: Extractor['run'] = async (p, job) => {
        await deletePerson(db, { senderId: 'FAKE_READING_ADA' }, null);
        await job.recordUsage({ provider: 'anthropic', step: 'places', model: 'FAKE', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0.01 });
        return placeholderExtractor.run(p, job);
      };
      await extractPost(db, post!.id, { version: 'FAKE', run }, new AbortController().signal);
      const left = await everything();
      expect(left).not.toMatch(/READING/);
      expect(await sql`select count(*)::int n from usage_events where post_id is null and user_id is null and cost_usd = 0.01`).toEqual([{ n: 1 }]);
    });

    it("a creator who disconnects while their posts are matched and read: nothing of theirs comes back, and nobody's result is lost", async () => {
      const jobs = { extractPost: async () => {}, syncCreator: async () => {} };
      for (let round = 0; round < 10; round++) {
        const reels = Array.from({ length: 6 }, (_, i) => `CREATOR${round}x${i}`);
        await processWebhook(db, noJobs, await store(...reels.map((reel) => share('FAKE_SAVER', reel, `MID_${reel}`))), placeholderExtractor);
        const ids = (await sql<{ id: string }[]>`select id from posts where caption like ${`FAKE caption CREATOR${round}x%`}`).map((p) => p.id);
        const read = (id: string) => extractPost(db, id, placeholderExtractor, new AbortController().signal);
        await Promise.all(ids.map(read));

        const account = { id: `FAKE_CREATOR_${round}`, username: 'fake.leaving' };
        const instagram: Instagram = {
          signInUrl: () => '', signIn: async () => { throw new Error('unused'); }, renew: async () => { throw new Error('unused'); }, accounts: async () => [account], ownComments: async () => ['FAKE_LEAVING_COMMENT'],
          async *media() { yield reels.map((reel) => ({ id: `9${reel}`, caption: 'FAKE_LEAVING_CAPTION', url: `https://www.instagram.com/reel/${reel}/`, postedAt: new Date() })); },
        };
        await connectCreator(db, jobs, { token: 'FAKE', expiresAt: null, metaUserId: null, accounts: [account] }, account, TEST_KEY);
        const [creator] = await sql<{ id: string }[]>`select id from creator_accounts where ig_account_id = ${account.id}`;
        const sync = () => syncCreator(db, jobs, { instagram, encryptionKey: TEST_KEY }, creator!.id);
        if (round % 2) await sync(); // half the time they were all matched before

        const after = async (ms: number, run: () => Promise<unknown>) => { await new Promise((r) => setTimeout(r, ms)); await run(); };
        const ended = await Promise.allSettled([sync(), ...ids.map((id, i) => after(i * 2, () => read(id))), after(round * 2, () => disconnectCreator(db, jobs, creator!.id))]);
        // Only this may fail, and only because the creator is gone. The queue then tries again.
        for (const end of ended) if (end.status === 'rejected') expect(String(end.reason.cause?.message)).toMatch(/creator_(account|post)_id/);
        await Promise.all([sync(), ...ids.map(read)]);
        expect(await everything()).not.toMatch(/LEAVING|fake\.leaving|FAKE_CREATOR_/);
        expect(await sql`select count(*)::int n from extractions where is_current and title like ${`FAKE caption CREATOR${round}x%`}`).toEqual([{ n: 6 }]);
      }
    }, 20_000);
  });
});

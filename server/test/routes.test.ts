import { inspect } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { shareEvents, webhookEvents } from '../src/db/schema.ts';
import { signBody } from '../src/meta/signature.ts';
import { TEST_SECRET, TEST_SHARE_TOKEN, TEST_VERIFY, testApp } from './helpers.ts';

let t: Awaited<ReturnType<typeof testApp>>;
beforeEach(async () => { t = await testApp(); });
afterEach(async () => { await t.close(); });

// FAKE delivery, made up for tests.
const delivery = JSON.stringify({
  object: 'instagram',
  entry: [{ id: 'FAKE_RECIPIENT', time: 1765000000000, messaging: [{ sender: { id: 'FAKE_SENDER_1' }, recipient: { id: 'FAKE_RECIPIENT' }, timestamp: 1765000000000, message: { mid: 'FAKE_MID', text: 'hi' } }] }],
});

describe('GET /health', () => {
  it('returns 200 and the commit', async () => {
    const res = await t.app.request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, commit: 'testsha' });
  });

  it('returns 503 when the database does not answer', async () => {
    await t.close();
    const res = await t.app.request('/health');
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ ok: false, commit: 'testsha' });
    t = await testApp();
  });

  it('does not wait for a database that hangs', async () => {
    const app = createApp({ store: { check: () => new Promise(() => {}), insertWebhookEvent: async () => '', insertShareEvent: async () => '' }, metaAppSecret: 'x', metaVerifyToken: 'x', shareCaptureToken: 'x', gitCommit: 'x' });
    vi.useFakeTimers();
    const asked = app.request('/health');
    await vi.advanceTimersByTimeAsync(3000);
    expect((await asked).status).toBe(503);
    vi.useRealTimers();
  });
});

describe('GET /webhooks/meta (setup check)', () => {
  it('echoes the challenge as plain text for the right token', async () => {
    const res = await t.app.request(`/webhooks/meta?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY}&hub.challenge=1158201444`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(await res.text()).toBe('1158201444');
  });

  it('returns 403 for the wrong token', async () => {
    const res = await t.app.request('/webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1');
    expect(res.status).toBe(403);
  });

  it('returns 403 when the mode is not subscribe', async () => {
    const res = await t.app.request(`/webhooks/meta?hub.mode=unsubscribe&hub.verify_token=${TEST_VERIFY}&hub.challenge=1`);
    expect(res.status).toBe(403);
  });
});

describe('POST /webhooks/meta', () => {
  it('stores a validly signed delivery whole and answers 200', async () => {
    const res = await t.app.request('/webhooks/meta', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(delivery, TEST_SECRET) },
      body: delivery,
    });
    expect(res.status).toBe(200);
    const rows = await t.db.select().from(webhookEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.signatureValid).toBe(true);
    expect(rows[0]!.object).toBe('instagram');
    expect(rows[0]!.payload).toEqual(JSON.parse(delivery));
    expect(rows[0]!.rawBody).toBe(delivery);
    expect((rows[0]!.headers as Record<string, string>)['x-hub-signature-256']).toBe(signBody(delivery, TEST_SECRET));
  });

  it('stores a badly signed delivery with signature_valid = false and answers 401', async () => {
    const res = await t.app.request('/webhooks/meta', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(delivery, 'wrong-secret') },
      body: delivery,
    });
    expect(res.status).toBe(401);
    const rows = await t.db.select().from(webhookEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.signatureValid).toBe(false);
    expect(rows[0]!.rawBody).toBe(''); // anyone can send these, so what they sent isn't kept
  });

  it('treats a missing signature header as invalid', async () => {
    const res = await t.app.request('/webhooks/meta', { method: 'POST', body: delivery });
    expect(res.status).toBe(401);
    expect((await t.db.select().from(webhookEvents))[0]!.signatureValid).toBe(false);
  });

  it('checks the signature on raw bytes, so re-serialised JSON fails', async () => {
    const reformatted = JSON.stringify(JSON.parse(delivery), null, 2);
    const res = await t.app.request('/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signBody(delivery, TEST_SECRET) },
      body: reformatted,
    });
    expect(res.status).toBe(401);
  });

  it('keeps non-ASCII bytes exactly (Meta escapes unicode, but we must not depend on it)', async () => {
    const body = delivery.replace('"hi"', '"café 🍜"');
    const res = await t.app.request('/webhooks/meta', {
      method: 'POST',
      headers: { 'x-hub-signature-256': signBody(body, TEST_SECRET) },
      body,
    });
    expect(res.status).toBe(200);
    expect((await t.db.select().from(webhookEvents))[0]!.rawBody).toBe(body);
  });

  it('stores a delivery with characters that Postgres refuses in jsonb', async () => {
    const body = delivery.replace('"hi"', '"a\\u0000b\\ud83d"');
    const res = await t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(body, TEST_SECRET) }, body });
    expect(res.status).toBe(200);
    const [row] = await t.db.select().from(webhookEvents);
    expect(JSON.stringify(row!.payload)).toContain('ab\ufffd');
    expect(row!.rawBody).toBe(body);
  });

  it('answers 500 when it cannot store a delivery, without printing the message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await t.close();
    const res = await t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(delivery, TEST_SECRET) }, body: delivery });
    expect(res.status).toBe(500);
    expect(log).toHaveBeenCalledOnce();
    expect(inspect(log.mock.calls)).toMatch(/Database query failed/);
    expect(inspect(log.mock.calls, { depth: 9 })).not.toContain('FAKE');
    log.mockRestore();
    t = await testApp();
  });

  it('stores a body that is not JSON', async () => {
    const res = await t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody('not json', TEST_SECRET) }, body: 'not json' });
    expect(res.status).toBe(200);
    const rows = await t.db.select().from(webhookEvents);
    expect(rows[0]!.payload).toEqual({ _unparseable_body: true });
    expect(rows[0]!.object).toBeNull();
  });
});

describe('POST /capture/share', () => {
  // FAKE share-sheet body, made up for tests.
  const body = JSON.stringify({ shared: 'FAKE caption text https://www.tiktok.com/@fake.creator/video/7000000000000000001?_r=1', urls: ['https://www.tiktok.com/@fake.creator/video/7000000000000000001?_r=1'] });

  it('stores exactly what was sent, without the Authorization header', async () => {
    const res = await t.app.request('/capture/share', {
      method: 'POST',
      headers: { authorization: `Bearer ${TEST_SHARE_TOKEN}`, 'content-type': 'application/json', 'user-agent': 'Shortcuts/1' },
      body,
    });
    expect(res.status).toBe(201);
    const rows = await t.db.select().from(shareEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rawBody).toBe(body);
    expect(rows[0]!.parsed).toEqual(JSON.parse(body));
    expect(rows[0]!.contentType).toBe('application/json');
    const headers = rows[0]!.headers as Record<string, string>;
    expect(headers.authorization).toBeUndefined();
    expect(headers['user-agent']).toBe('Shortcuts/1');
  });

  it('stores a non-JSON body as raw text', async () => {
    const res = await t.app.request('/capture/share', { method: 'POST', headers: { authorization: `Bearer ${TEST_SHARE_TOKEN}`, 'content-type': 'text/plain' }, body: 'https://vm.tiktok.com/FAKE123/' });
    expect(res.status).toBe(201);
    const rows = await t.db.select().from(shareEvents);
    expect(rows[0]!.rawBody).toBe('https://vm.tiktok.com/FAKE123/');
    expect(rows[0]!.parsed).toBeNull();
  });

  it('refuses a missing or wrong token and stores nothing', async () => {
    expect((await t.app.request('/capture/share', { method: 'POST', body })).status).toBe(401);
    expect((await t.app.request('/capture/share', { method: 'POST', headers: { authorization: 'Bearer wrong' }, body })).status).toBe(401);
    expect(await t.db.select().from(shareEvents)).toHaveLength(0);
  });

  it('refuses an empty body', async () => {
    const res = await t.app.request('/capture/share', { method: 'POST', headers: { authorization: `Bearer ${TEST_SHARE_TOKEN}` }, body: '' });
    expect(res.status).toBe(400);
  });
});

describe('webhook secrets', () => {
  it('accepts a body signed with the Instagram app secret and records which secret matched', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const schema = await import('../src/db/schema.ts');
    const { migrationsFolder } = await import('../src/db/client.ts');
    const { drizzleStore } = await import('../src/db/store.ts');
    const { createApp } = await import('../src/app.ts');
    const client = new PGlite();
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder });
    const app = createApp({ store: drizzleStore(db as never), metaAppSecret: 'meta-secret', instagramAppSecret: 'ig-secret', metaVerifyToken: 'v', shareCaptureToken: 's', gitCommit: 'x' });

    const res = await app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(delivery, 'ig-secret') }, body: delivery });
    expect(res.status).toBe(200);
    const res2 = await app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(delivery, 'meta-secret') }, body: delivery });
    expect(res2.status).toBe(200);
    const rows = await db.select().from(schema.webhookEvents);
    expect(rows.map((r) => r.signedWith).sort()).toEqual(['instagram_app_secret', 'meta_app_secret']);
    await client.close();
  });
});

describe('GET /privacy', () => {
  it('serves the placeholder privacy page', async () => {
    const res = await t.app.request('/privacy');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Fond privacy notice');
  });
});

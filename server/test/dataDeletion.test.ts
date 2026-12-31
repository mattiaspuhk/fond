import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { users } from '../src/db/schema.ts';
import { newId } from '../src/lib/ids.ts';
import { readSignedRequest } from '../src/meta/signedRequest.ts';
import { TEST_SECRET, testApp } from './helpers.ts';

/** Signs like Meta's page describes, with a FAKE secret. */
const signed = (payload: unknown, secret = TEST_SECRET): string => {
  const body = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload)).toString('base64url');
  return `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}`;
};
const about = (user_id: unknown) => ({ algorithm: 'HMAC-SHA256', issued_at: 1798600000, user_id });

describe('a signed request', () => {
  it('says who it is about when Meta signed it with either secret', () => {
    expect(readSignedRequest(signed(about('FAKE_ANN'), 'second'), ['first', 'second'])).toEqual({ userId: 'FAKE_ANN' });
    expect(readSignedRequest(signed(about(123)), [TEST_SECRET])).toEqual({ userId: '123' });
  });
  const good = signed(about('FAKE_ANN'));
  it.each([
    ['another secret', signed(about('FAKE_ANN'), 'wrong')],
    ['a payload that was swapped', `${good.split('.')[0]}.${signed(about('FAKE_BOB')).split('.')[1]}`],
    ['no signature', `.${good.split('.')[1]}`],
    ['one part', 'FAKE'], ['three parts', `${good}.x`], ['nothing', ''],
    ['another algorithm', signed({ ...about('FAKE_ANN'), algorithm: 'none' })],
    ['nobody', signed(about(undefined))], ['an empty ID', signed(about(''))], ['an object as ID', signed(about({}))],
    ['no JSON', signed('x')], ['null', signed('null')],
  ])('is refused with %s', (_what, request) => {
    expect(readSignedRequest(request, [TEST_SECRET])).toBeNull();
  });
});

describe("Meta's data deletion callback", () => {
  let t: Awaited<ReturnType<typeof testApp>>;
  beforeEach(async () => { t = await testApp(); });
  afterEach(async () => { await t.close(); });
  const ask = (signed_request: string) => t.app.request('https://fond.example/webhooks/meta/data-deletion', { method: 'POST', body: new URLSearchParams({ signed_request }) });

  it('deletes the person and answers with a page that says so, without saying who', async () => {
    await t.db.insert(users).values([{ id: newId(), igSenderId: 'FAKE_ANN' }, { id: newId(), igSenderId: 'FAKE_BOB' }]);
    const res = await ask(signed(about('FAKE_ANN')));
    expect(res.status).toBe(200);
    const { url, confirmation_code } = (await res.json()) as { url: string; confirmation_code: string };
    expect(url).toBe(`https://fond.example/data-deletion/${confirmation_code}`);
    expect((await t.db.select().from(users)).map((u) => u.igSenderId)).toEqual(['FAKE_BOB']);

    const page = await t.app.request(url);
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('no-store');
    const text = await page.text();
    expect(text).toContain('Your Fond data is deleted');
    expect(text).not.toContain('FAKE_ANN');
  });

  it('is honest when there was nobody with that number', async () => {
    const { url } = (await (await ask(signed(about('FAKE_NOBODY')))).json()) as { url: string };
    expect(await (await t.app.request(url)).text()).toContain('We found nothing to delete');
  });

  it('deletes nobody without a valid signature', async () => {
    await t.db.insert(users).values({ id: newId(), igSenderId: 'FAKE_ANN' });
    expect((await ask(signed(about('FAKE_ANN'), 'wrong'))).status).toBe(400);
    expect((await t.app.request('/webhooks/meta/data-deletion', { method: 'POST' })).status).toBe(400);
    expect(await t.db.select().from(users)).toHaveLength(1);
  });

  it('knows no other codes', async () => {
    for (const code of ['x', 'FAKE_CODE', '%00']) expect((await t.app.request(`/data-deletion/${code}`)).status).toBe(404);
  });
});

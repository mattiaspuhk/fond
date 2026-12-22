import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_TEXT_BYTES, sendText } from '../src/meta/sendMessage.ts';

const from = { accessToken: 'FAKE_TOKEN', accountId: 'FAKE_FOND', graphVersion: 'v27.0' };
const send = (text = 'Saved') => sendText(from, 'FAKE_A', text);
/** Stands in for Meta. No test here sends anything. */
const meta = (answer: () => Response | Error) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
  const a = answer();
  if (a instanceof Error) throw a;
  return a;
});
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const error = (code: number, error_subcode?: number, more: object = {}) => json({ error: { message: 'Text about FAKE_A', type: 'OAuthException', code, error_subcode, ...more } }, 400);
const noConnection = (code: string) => () => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

afterEach(() => { vi.restoreAllMocks(); });

describe('sending a message', () => {
  it('posts the text to the person, with the token in a header and not in the address', async () => {
    const fetch = meta(json({ recipient_id: 'FAKE_A', message_id: 'FAKE_MID' }));
    expect(await send('Saved 🍜')).toEqual({ outcome: 'sent', messageId: 'FAKE_MID' });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://graph.facebook.com/v27.0/FAKE_FOND/messages');
    expect(init!.method).toBe('POST');
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer FAKE_TOKEN');
    expect(JSON.parse(String(init!.body))).toEqual({ recipient: { id: 'FAKE_A' }, message: { text: 'Saved 🍜' } });
  });

  it('counts bytes, and refuses a message that is empty or too long before asking Meta', async () => {
    const fetch = meta(json({ message_id: 'FAKE_MID' }));
    await expect(send('  ')).rejects.toThrow(RangeError);
    await expect(send('é'.repeat(MAX_TEXT_BYTES / 2 + 1))).rejects.toThrow(RangeError);
    expect(fetch).not.toHaveBeenCalled();
    expect(await send('é'.repeat(MAX_TEXT_BYTES / 2))).toMatchObject({ outcome: 'sent' });
  });
});

describe('when it does not go through', () => {
  it.each([
    [10, 2534022, 'window_closed'], [10, 2018278, 'window_closed'],
    [551, undefined, 'unreachable'], [551, 1545041, 'unreachable'], [10, 2018108, 'unreachable'], [200, 1545041, 'unreachable'],
    [100, 2534037, 'rejected'], [10, undefined, 'rejected'], [200, undefined, 'rejected'],
  ])('error %s/%s will not be tried again: %s', async (code, subcode, why) => {
    meta(error(code, subcode));
    expect(await send()).toMatchObject({ outcome: 'refused', why });
  });

  it.each([1, 2, 4, 190, 613])('error %s can be tried again', async (code) => {
    meta(error(code));
    expect(await send()).toMatchObject({ outcome: 'try_again' });
  });

  it('so can one Meta calls temporary, and too many requests', async () => {
    meta(error(100, 99, { is_transient: true }));
    expect(await send()).toMatchObject({ outcome: 'try_again' });
    meta(json({ error: { code: 80002 } }, 429));
    expect(await send()).toMatchObject({ outcome: 'try_again' });
  });

  it('a connection that was never made can be tried again', async () => {
    meta(noConnection('ENOTFOUND'));
    expect(await send()).toMatchObject({ outcome: 'try_again' });
  });

  it('without a clear answer it may have arrived, so it is not tried again', async () => {
    for (const answer of [noConnection('ECONNRESET'), () => new DOMException('Too slow', 'TimeoutError'), () => new Response('<html>', { status: 502 }), json({}), json(null)]) {
      meta(answer);
      expect(await send()).toMatchObject({ outcome: 'unknown' });
    }
  });

  it("the error holds Meta's codes, and nobody's words, ID or token", async () => {
    meta(error(10, 2534022));
    expect(await send('Private words')).toMatchObject({ error: 'Meta error 10/2534022 (HTTP 400)' });
  });
});

import { createLocalJWKSet, exportJWK, exportPKCS8, generateKeyPair, jwtVerify, SignJWT, type JWK } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { appleDisconnect, appleOnTheWeb, appleSignIn, SignInRefused, type AppleOnTheWeb, type CheckSignIn } from '../src/accounts/apple.ts';
import { hashToken } from '../src/lib/tokens.ts';

const APPLE = 'https://appleid.apple.com';
const nonce = 'FAKE_NONCE_0123456789';
let check: CheckSignIn, web: AppleOnTheWeb;
/** Stands in for Apple's own key. ours is the one that signs Fond's client secret. */
let apples: CryptoKeyPair, ours: CryptoKeyPair, stranger: CryptoKeyPair, publicKey: JWK;

beforeAll(async () => {
  [apples, ours, stranger] = await Promise.all([generateKeyPair('RS256'), generateKeyPair('ES256', { extractable: true }), generateKeyPair('RS256')]);
  publicKey = { ...(await exportJWK(apples.publicKey)), kid: 'FAKE_KID', alg: 'RS256' };
  const keys = { teamId: 'FAKETEAM01', bundleId: 'example.fake.fond', keyId: 'FAKEKEY001', privateKey: await exportPKCS8(ours.privateKey) };
  check = appleSignIn(keys, createLocalJWKSet({ keys: [publicKey] }));
  web = appleOnTheWeb(keys, 'example.fake.fond.web', 'https://fond.test/oauth/apple', createLocalJWKSet({ keys: [publicKey] }));
});
afterEach(() => { vi.restoreAllMocks(); });

const token = (over: object = {}, { key = apples.privateKey, alg = 'RS256' }: { key?: CryptoKey | Uint8Array; alg?: string } = {}) => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ iss: APPLE, aud: 'example.fake.fond', sub: 'FAKE_SUB', iat: now, exp: now + 600, nonce: hashToken(nonce), ...over }).setProtectedHeader({ alg, kid: 'FAKE_KID' }).sign(key);
};
/** Stands in for Apple's token address. Nothing here goes to Apple. */
const apple = (answer: object, status = 200) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(answer), { status }));
const signIn = async (identityToken: string, sent = nonce) => check({ identityToken, authorizationCode: 'FAKE_CODE', nonce: sent });

it('a real sign-in gives the person and a refresh token, and shows Apple who is asking', async () => {
  const fetch = apple({ id_token: await token(), refresh_token: 'FAKE_REFRESH' });
  expect(await signIn(await token())).toEqual({ sub: 'FAKE_SUB', refreshToken: 'FAKE_REFRESH' });

  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe(`${APPLE}/auth/token`);
  const sent = new URLSearchParams(String(init!.body));
  expect(Object.fromEntries([...sent].filter(([k]) => k !== 'client_secret'))).toEqual({ grant_type: 'authorization_code', code: 'FAKE_CODE', client_id: 'example.fake.fond' });
  const { payload, protectedHeader } = await jwtVerify(sent.get('client_secret')!, ours.publicKey, { audience: APPLE, issuer: 'FAKETEAM01', subject: 'example.fake.fond' });
  expect(protectedHeader).toMatchObject({ alg: 'ES256', kid: 'FAKEKEY001' });
  expect(payload.exp! - payload.iat!).toBeLessThanOrEqual(15_777_000); // Apple's limit
});

describe('refuses, without asking Apple,', () => {
  const past = Math.floor(Date.now() / 1000) - 60;
  it.each<[string, () => Promise<string>]>([
    ['a token for another app', () => token({ aud: 'example.other.app' })],
    ['one that Apple did not make', () => token({ iss: 'https://example.com' })],
    ['one that is too old', () => token({ exp: past })],
    ['one for another sign-in', () => token({ nonce: hashToken('FAKE_OTHER_NONCE') })],
    ['one without a nonce', () => token({ nonce: undefined })],
    ['one whose nonce was not hashed', () => token({ nonce })],
    ['one without a person', () => token({ sub: undefined })],
    ['one without an end', () => token({ exp: undefined })],
    ["one signed with someone else's key", () => token({}, { key: stranger.privateKey })],
    ["one signed with Apple's public key as a password", () => token({}, { key: new TextEncoder().encode(JSON.stringify(publicKey)), alg: 'HS256' })],
    ['something that is no token', async () => 'nonsense'],
  ])('%s', async (_what, made) => {
    const fetch = apple({});
    await expect(signIn(await made())).rejects.toThrow(SignInRefused);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the code', () => {
  it('that was used before is refused', async () => {
    apple({ error: 'invalid_grant' }, 400);
    await expect(signIn(await token())).rejects.toThrow(SignInRefused);
  });

  it("that belongs to someone else is refused", async () => {
    apple({ id_token: await token({ sub: 'FAKE_OTHER' }), refresh_token: 'FAKE_REFRESH' });
    await expect(signIn(await token())).rejects.toThrow(SignInRefused);
  });

  it.each([[{ error: 'invalid_client' }, 400, 'Apple answered 400 (invalid_client)'], [{ error: 'Text about FAKE_SUB' }, 500, 'Apple answered 500 (no error code)'], [{ id_token: 'x' }, 200, 'Apple answered 200 (no error code)']])('%j is our problem or Apple\'s, not a refusal', async (answer, status, message) => {
    apple(answer, status);
    const failed = await signIn(await token()).catch((err: unknown) => err);
    expect(failed).not.toBeInstanceOf(SignInRefused);
    expect((failed as Error).message).toBe(message);
  });
});

describe('on a web page', () => {
  const forWeb = { aud: 'example.fake.fond.web' };
  it('sends people to Apple, which gets only the hash of the nonce', () => {
    const url = new URL(web.start('FAKE_STATE', nonce));
    expect(url.origin + url.pathname).toBe(`${APPLE}/auth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ client_id: 'example.fake.fond.web', redirect_uri: 'https://fond.test/oauth/apple', response_type: 'code', response_mode: 'query', state: 'FAKE_STATE', nonce: hashToken(nonce) });
  });

  it('gives the person who came back, and shows Apple which page is asking', async () => {
    const fetch = apple({ id_token: await token(forWeb), refresh_token: 'FAKE_REFRESH' });
    expect(await web.finish('FAKE_CODE', nonce)).toEqual({ sub: 'FAKE_SUB' });
    const sent = new URLSearchParams(String(fetch.mock.calls[0]![1]!.body));
    expect(Object.fromEntries([...sent].filter(([k]) => k !== 'client_secret'))).toEqual({ grant_type: 'authorization_code', code: 'FAKE_CODE', client_id: 'example.fake.fond.web', redirect_uri: 'https://fond.test/oauth/apple' });
    await jwtVerify(sent.get('client_secret')!, ours.publicKey, { audience: APPLE, issuer: 'FAKETEAM01', subject: 'example.fake.fond.web' });
  });

  it.each<[string, object]>([['the app instead', {}], ['another visit', { ...forWeb, nonce: hashToken('FAKE_OTHER_NONCE') }]])('refuses a token for %s', async (_what, over) => {
    apple({ id_token: await token(over), refresh_token: 'FAKE_REFRESH' });
    await expect(web.finish('FAKE_CODE', nonce)).rejects.toThrow(SignInRefused);
  });

  it('refuses a code that was used before', async () => {
    apple({ error: 'invalid_grant' }, 400);
    await expect(web.finish('FAKE_CODE', nonce)).rejects.toThrow(SignInRefused);
  });
});

it("not reaching Apple's keys is not a refusal", async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
  const live = appleSignIn({ teamId: 'FAKETEAM01', bundleId: 'example.fake.fond', keyId: 'FAKEKEY001', privateKey: '' });
  const failed = await live({ identityToken: await token(), authorizationCode: 'x', nonce }).catch((err: unknown) => err);
  expect(failed).toBeInstanceOf(Error);
  expect(failed).not.toBeInstanceOf(SignInRefused);
});

describe('disconnecting', () => {
  const keys = async () => ({ teamId: 'FAKETEAM01', bundleId: 'example.fake.fond', keyId: 'FAKEKEY001', privateKey: await exportPKCS8(ours.privateKey) });

  it('sends Apple the refresh token, and shows who is asking', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 200 }));
    await appleDisconnect(await keys())('FAKE_REFRESH');
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${APPLE}/auth/revoke`);
    const { client_secret, ...sent } = Object.fromEntries(new URLSearchParams(String(init!.body)));
    expect(sent).toEqual({ client_id: 'example.fake.fond', token: 'FAKE_REFRESH', token_type_hint: 'refresh_token' });
    await jwtVerify(client_secret!, ours.publicKey, { audience: APPLE, issuer: 'FAKETEAM01', subject: 'example.fake.fond' });
  });

  it('fails when Apple says no, without repeating the token', async () => {
    apple({ error: 'invalid_client' }, 400);
    const failed = await appleDisconnect(await keys())('FAKE_REFRESH').catch((err: unknown) => String(err));
    expect(failed).toContain('Apple answered 400');
    expect(failed).not.toContain('FAKE_REFRESH');
  });
});

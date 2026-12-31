/**
 * Checks a Sign in with Apple. The app sends what Apple gave it, and Apple tells us whether it's real.
 * Rules from Apple's "Verifying a user" and "Generate and validate tokens", read 25 December 2026.
 */
import { createRemoteJWKSet, customFetch, decodeJwt, importPKCS8, jwtVerify, SignJWT, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { policyFetch } from '../lib/fetchPolicy.ts';
import { hashToken } from '../lib/tokens.ts';

const APPLE = 'https://appleid.apple.com';
const ask = (url: string, init: RequestInit & { method: string }) => policyFetch(url, init, { kind: 'api', allowedHosts: ['appleid.apple.com'] });

const keysFromApple = (): JWTVerifyGetKey => createRemoteJWKSet(new URL(`${APPLE}/auth/keys`), { [customFetch]: ask });

export interface AppleKeys {
  teamId: string;
  bundleId: string;
  /** The key made for Sign in with Apple in the developer account, and its ID. */
  keyId: string;
  /** The text of its .p8 file. */
  privateKey: string;
}

export interface SignInRequest {
  identityToken: string;
  authorizationCode: string;
  /** Made up by the app for this sign-in. Apple was given its SHA-256, so a stolen token is no use without it. */
  nonce: string;
}

export interface AppleAccount {
  /** Apple's ID for this person in our apps. It never changes. */
  sub: string;
  /** Only needed to disconnect Fond from their Apple account when they delete theirs. */
  refreshToken: string;
}

export type CheckSignIn = (request: SignInRequest) => Promise<AppleAccount>;

/** Signing in on a web page: a visit to Apple and back. */
export interface AppleOnTheWeb {
  /** Where to send the browser. state comes back with it. */
  start(state: string, nonce: string): string;
  /** Who came back. nonce is the one from start. */
  finish(authorizationCode: string, nonce: string): Promise<{ sub: string }>;
}

/** Apple says no, or the token wasn't meant for us. Trying the same one again won't help. */
export class SignInRefused extends Error {}

export function appleSignIn(keys: AppleKeys, applesKeys: JWTVerifyGetKey = keysFromApple()): CheckSignIn {
  return async ({ identityToken, authorizationCode, nonce }) => {
    const { sub } = await verify(identityToken, nonce, keys.bundleId, applesKeys);
    const answer = await exchange(authorizationCode, keys);
    if (decodeJwt(answer.id_token).sub !== sub) throw new SignInRefused('The code belongs to someone else'); // straight from Apple, so no need to check who signed it
    return { sub, refreshToken: answer.refresh_token };
  };
}

/**
 * servicesId stands for Fond's web pages at Apple. It has to be grouped with the app, so that a person has the same sub in
 * both. returnTo has to be registered with it. Rules from Apple's "Request an authorization to the Sign in with Apple
 * server", read 30 December 2026. We ask for no name or email, so the answer may come back in the address.
 */
export function appleOnTheWeb(appKeys: AppleKeys, servicesId: string, returnTo: string, applesKeys: JWTVerifyGetKey = keysFromApple()): AppleOnTheWeb {
  return {
    start: (state, nonce) => `${APPLE}/auth/authorize?${new URLSearchParams({ client_id: servicesId, redirect_uri: returnTo, response_type: 'code', response_mode: 'query', state, nonce: hashToken(nonce) })}`,
    async finish(authorizationCode, nonce) {
      // Apple gives a refresh token too. Nobody needs it: the app's own is the one that disconnects Fond later.
      const { id_token } = await exchange(authorizationCode, { ...appKeys, bundleId: servicesId }, returnTo);
      return verify(id_token, nonce, servicesId, applesKeys);
    },
  };
}

async function verify(identityToken: string, nonce: string, bundleId: string, applesKeys: JWTVerifyGetKey): Promise<{ sub: string }> {
  let claims: JWTPayload;
  try {
    // Apple's page says ES256, but all of its keys were RS256 when this was written.
    ({ payload: claims } = await jwtVerify(identityToken, applesKeys, { issuer: APPLE, audience: bundleId, algorithms: ['RS256', 'ES256'], requiredClaims: ['sub', 'exp', 'nonce'] }));
  } catch (err) {
    const code = (err as { code?: string }).code ?? '';
    if (/^ERR_(JWT|JWS|JOSE_ALG|JWKS_NO_MATCHING)/.test(code)) throw new SignInRefused(`Bad identity token (${code})`);
    throw err; // Apple's keys can't be reached
  }
  if (claims.nonce !== hashToken(nonce)) throw new SignInRefused('The nonce is for another sign-in');
  return { sub: claims.sub! };
}

/** A code works once, for five minutes. */
async function exchange(code: string, keys: AppleKeys, returnTo?: string): Promise<{ id_token: string; refresh_token: string }> {
  const response = await ask(`${APPLE}/auth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: keys.bundleId, client_secret: await clientSecret(keys), ...(returnTo && { redirect_uri: returnTo }) }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const answer = (await response.json().catch(() => null)) as { id_token?: string; refresh_token?: string; error?: string } | null;
  if (answer?.error === 'invalid_grant') throw new SignInRefused('The code was used before or is too old');
  if (!response.ok || !answer?.id_token || !answer.refresh_token) throw new Error(`Apple answered ${response.status} (${/^[a-z_]{1,40}$/.exec(answer?.error ?? '')?.[0] ?? 'no error code'})`);
  return { id_token: answer.id_token, refresh_token: answer.refresh_token };
}

/**
 * Disconnects Fond from someone's Apple Account, so that signing in again starts from nothing. Rules from Apple's
 * "Token revocation", read 30 December 2026. A token that was no longer valid also counts as done.
 */
export const appleDisconnect = (keys: AppleKeys) => async (refreshToken: string): Promise<void> => {
  const response = await ask(`${APPLE}/auth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: keys.bundleId, client_secret: await clientSecret(keys), token: refreshToken, token_type_hint: 'refresh_token' }).toString(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Apple answered ${response.status} when asked to disconnect`);
};

const clientSecret = async ({ teamId, bundleId, keyId, privateKey }: AppleKeys): Promise<string> =>
  new SignJWT().setProtectedHeader({ alg: 'ES256', kid: keyId }).setIssuer(teamId).setSubject(bundleId).setAudience(APPLE).setIssuedAt().setExpirationTime('5m')
    .sign(await importPKCS8(privateKey, 'ES256'));

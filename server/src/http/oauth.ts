/**
 * How someone lets their own AI agent in without copying a token (OAuth 2.1, as the MCP specification of 28 July 2026
 * asks for): the agent finds these addresses from /mcp, opens the consent page in a browser, and gets a code there
 * that it swaps for tokens. Reading saves is the only thing anyone can allow.
 */
import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { countSaves, userWithApple } from '../accounts/accounts.ts';
import { SignInRefused, type AppleOnTheWeb } from '../accounts/apple.ts';
import type { Db } from '../db/client.ts';
import { users } from '../db/schema.ts';
import { isOnThisMac } from '../lib/config.ts';
import { decrypt, encrypt } from '../lib/encrypt.ts';
import { newToken, safeEqual } from '../lib/tokens.ts';
import { clientFinder, mayReturnTo, TooManyClients, UnknownClient, type AgentClient, type FindClient } from '../oauth/clients.ts';
import { ACCESS_SECONDS, allowAgent, giveBack, isLetIn, swapCode, swapRefreshToken, type AgentTokens } from '../oauth/connections.ts';
import { consentPage, messagePage, PAGE_HEADERS, type Person } from './consentPage.ts';
import { addressOf } from './headers.ts';
import { localPeople, type LocalPrototypeDeps } from './localPrototype.ts';

const SCOPE = 'saves:read';
/** How long someone may take at Apple, and then on the consent page. */
const SIGN_IN_MINUTES = 10;
/** The whole request has to fit in a cookie while someone is at Apple. */
const MAX_REQUEST = 2000;

export interface OAuthDeps {
  db: Db;
  /** The server's public address, without a slash at the end. */
  publicUrl: string;
  /** Signing in on the page with Apple. Left out until there is a Services ID. */
  apple?: { web: AppleOnTheWeb; encryptionKey: Buffer } | undefined;
  /** On one Mac, people choose between their own and the demo saves instead. */
  localPrototype?: LocalPrototypeDeps | undefined;
  findClient?: FindClient | undefined;
}

/** What tokens are for. An agent compares it with the address it was given, so it is always written this way. */
export const mcpAddress = (publicUrl: string): string => `${publicUrl}/mcp`;

/** The answer that starts it all: where to read how to sign in, and what to ask for. */
export const signInFirst = (publicUrl: string, hadToken: boolean): string =>
  `Bearer ${hadToken ? 'error="invalid_token", ' : ''}resource_metadata="${publicUrl}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`;

export function oauthRoutes(deps: OAuthDeps) {
  const { db, publicUrl, apple, localPrototype } = deps;
  const resource = mcpAddress(publicUrl), ownOrigin = new URL(publicUrl).origin;
  const findClient = deps.findClient ?? clientFinder((id) => isLetIn(db, id));
  const app = new Hono();

  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    app.get(path, (c) => c.json({ resource, resource_name: 'Fond', authorization_servers: [publicUrl], scopes_supported: [SCOPE], bearer_methods_supported: ['header'] }));
  }
  app.get('/.well-known/oauth-authorization-server', (c) => c.json({
    issuer: publicUrl,
    authorization_endpoint: `${publicUrl}/oauth/authorize`,
    token_endpoint: `${publicUrl}/oauth/token`,
    revocation_endpoint: `${publicUrl}/oauth/revoke`,
    scopes_supported: [SCOPE],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  }));

  app.use('/oauth/*', async (c, next) => {
    // As in localPrototype.ts: a web page can point its own address at this Mac.
    if (localPrototype && !isOnThisMac(c.req.url)) return c.json({ error: 'not_found' }, 404);
    c.header('cache-control', 'no-store');
    return next();
  });

  // ---- The consent page

  const show = (c: Context, html: string, status: Status = 200) => c.html(html, status, PAGE_HEADERS);
  const sorry = (c: Context, title: string, text: string, status: Status = 400) => show(c, messagePage(title, text), status);

  /**
   * What the agent asks for, or a page that says what's wrong with it. Never sends a mistake back to the agent's
   * address: anyone can make a client, so that would turn Fond's address into a way to send people anywhere.
   */
  const asked = async (c: Context): Promise<Asked | Response> => {
    const wrong = (why: string) => sorry(c, 'This agent asked in a way Fond doesn\'t understand', `Nothing was shared. Whoever makes the agent can fix it: ${why}.`);
    const request = new URL(c.req.url).search.slice(1);
    const sent = onceEach(new URLSearchParams(request));
    if (!sent || request.length > MAX_REQUEST) return wrong('the request is too long or repeats something');
    if (!sent.client_id || !sent.redirect_uri) return wrong('client_id and redirect_uri are needed');
    let client: AgentClient;
    try {
      client = await findClient(sent.client_id, addressOf(c));
    } catch (err) {
      if (err instanceof TooManyClients) return sorry(c, 'Too many agents at once', 'Nothing was shared. Wait a minute, then go back to your agent and start again.', 429);
      if (!(err instanceof UnknownClient)) throw err;
      return wrong(err.message);
    }
    if (!mayReturnTo(client, sent.redirect_uri)) return wrong('the redirect_uri is not one from its client metadata document');
    if (sent.response_type !== 'code') return wrong('response_type has to be code');
    if (sent.code_challenge_method !== 'S256' || !/^[\w-]{43}$/.test(sent.code_challenge ?? '')) return wrong('it has to use PKCE with S256');
    if (sent.resource !== resource) return wrong(`resource has to be ${resource}`);
    return { request, client, redirectUri: sent.redirect_uri, codeChallenge: sent.code_challenge!, state: sent.state };
  };

  /** Who may say yes to this request. Several only on this Mac, where the page asks which. */
  const people = async (c: Context, request: string): Promise<Person[]> => {
    const person = async (who: Person['who'], user: typeof users.$inferSelect): Promise<Person> => ({ who, userId: user.id, username: user.igUsername, saves: await countSaves(db, user.id) });
    if (localPrototype) return Promise.all((await localPeople(localPrototype)).map(({ who, user }) => person(who, user)));
    const signedIn = apple && open(SignedIn, getCookie(c, SIGNED_IN, 'host'), apple.encryptionKey);
    if (signedIn?.request !== request) return [];
    const [user] = await db.select().from(users).where(eq(users.id, signedIn.userId));
    return user ? [await person('me', user)] : [];
  };

  const ask = async (c: Context, { request, client, redirectUri }: Asked) => show(c, consentPage({ client, redirectUri, people: await people(c, request), withApple: apple !== undefined, isLocal: localPrototype !== undefined }));

  app.get('/oauth/authorize', async (c) => {
    const what = await asked(c);
    return what instanceof Response ? what : ask(c, what);
  });

  app.post('/oauth/authorize', async (c) => {
    // Browsers always say where a form was sent from, and a page can't change that.
    if (c.req.header('origin') !== ownOrigin) return sorry(c, 'That didn\'t come from Fond\'s page', 'Nothing was shared. Go back to your agent and start again.', 403);
    const what = await asked(c);
    if (what instanceof Response) return what;
    const { answer, who } = (await c.req.parseBody()) as Record<string, unknown>;

    if (answer === 'deny') {
      signOut(c);
      return c.redirect(back(what, { error: 'access_denied' }), 303);
    }
    if (answer === 'apple' && apple) {
      signOut(c); // they want to be someone else, also when they then cancel at Apple
      const trip = { state: newToken(32), nonce: newToken(32), request: what.request };
      setCookie(c, AT_APPLE, seal(trip, apple.encryptionKey), COOKIE);
      return c.redirect(apple.web.start(trip.state, trip.nonce), 303);
    }
    const person = (await people(c, what.request)).find((p) => p.who === who);
    if (answer !== 'allow' || !person) return ask(c, what); // most likely they signed in too long ago
    const { client, redirectUri, codeChallenge } = what;
    const code = await allowAgent(db, { userId: person.userId, clientId: client.id, clientName: client.name, redirectUri, codeChallenge, resource });
    signOut(c);
    return c.redirect(back(what, { code }), 303);
  });

  const signOut = (c: Context) => { if (apple) deleteCookie(c, SIGNED_IN, COOKIE); };

  const back = ({ redirectUri, state }: Asked, answer: Record<string, string>): string => {
    const url = new URL(redirectUri);
    // iss says who answers, so that an agent that knows several servers can't be made to mix them up (RFC 9207).
    for (const [name, value] of Object.entries({ ...answer, ...(state !== undefined && { state }), iss: publicUrl })) url.searchParams.append(name, value);
    return url.toString();
  };

  if (apple) {
    app.get('/oauth/apple', async (c) => {
      const trip = open(AtApple, getCookie(c, AT_APPLE, 'host'), apple.encryptionKey);
      deleteCookie(c, AT_APPLE, COOKIE);
      const { code, state, error } = c.req.query();
      if (!trip || !state || !safeEqual(state, trip.state)) return sorry(c, 'That took too long', 'Nothing was shared. Go back to your agent and start again.');
      const toConsent = () => c.redirect(`${publicUrl}/oauth/authorize?${trip.request}`, 303);
      if (error || !code) return toConsent(); // they changed their mind at Apple
      let sub: string;
      try {
        ({ sub } = await apple.web.finish(code, trip.nonce));
      } catch (err) {
        if (!(err instanceof SignInRefused)) throw err;
        console.warn(`[sign-in refused] ${err.message}`);
        return sorry(c, 'Apple didn\'t confirm that it\'s you', 'Nothing was shared. Go back to your agent and start again.');
      }
      const user = await userWithApple(db, sub);
      if (!user) return sorry(c, 'You don\'t have a Fond account yet', 'Sign in to the Fond app on your iPhone with the same Apple Account first. Then go back to your agent and start again.', 403);
      setCookie(c, SIGNED_IN, seal({ userId: user.id, request: trip.request }, apple.encryptionKey), COOKIE);
      return toConsent();
    });
  }

  // ---- What the agent itself asks for

  const refuse = (c: Context, error: string) => c.json({ error }, 400);
  const give = (c: Context, tokens: AgentTokens | null) =>
    tokens ? c.json({ access_token: tokens.access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: tokens.refresh, scope: SCOPE }) : refuse(c, 'invalid_grant');

  app.post('/oauth/token', async (c) => {
    const sent = await form(c);
    if (!sent?.grant_type) return refuse(c, 'invalid_request');
    if (sent.resource !== undefined && sent.resource !== resource) return refuse(c, 'invalid_target');
    if (sent.grant_type === 'authorization_code') {
      const { code, client_id: clientId, code_verifier: verifier, redirect_uri: redirectUri } = sent;
      if (!code || !clientId || !verifier) return refuse(c, 'invalid_request');
      return give(c, await swapCode(db, { code, clientId, verifier, redirectUri, resource }));
    }
    if (sent.grant_type === 'refresh_token') {
      const { refresh_token: token, client_id: clientId } = sent;
      if (!token || !clientId) return refuse(c, 'invalid_request');
      return give(c, await swapRefreshToken(db, { token, clientId, resource }));
    }
    return refuse(c, 'unsupported_grant_type');
  });

  // Always says yes: whether a token was real is nobody's business (RFC 7009).
  app.post('/oauth/revoke', async (c) => {
    const sent = await form(c);
    if (!sent?.token) return refuse(c, 'invalid_request');
    await giveBack(db, sent.token);
    return c.body(null, 200);
  });
  return app;
}

/** What an agent asks someone to allow, once it has been checked. */
interface Asked {
  /** As it came in the address, to come back to after Apple. */
  request: string;
  client: AgentClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | undefined;
}

type Status = 200 | 400 | 403 | 429;
type Sent = Partial<Record<string, string>>;
/** Null when something is there twice. Two readers could then each see another one. */
function onceEach(params: URLSearchParams): Sent | null {
  const names = [...params.keys()];
  return new Set(names).size === names.length ? Object.fromEntries(params) : null;
}

const form = async (c: Context): Promise<Sent | null> =>
  /^application\/x-www-form-urlencoded\b/i.test(c.req.header('content-type') ?? '') ? onceEach(new URLSearchParams(await c.req.text())) : null;

// Both cookies are encrypted, so nobody can write one but us. Lax: a form on another site can't bring them along.
const AT_APPLE = 'fond_at_apple', SIGNED_IN = 'fond_signed_in';
const COOKIE = { prefix: 'host', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', maxAge: SIGN_IN_MINUTES * 60 } as const;
const AtApple = z.object({ state: z.string(), nonce: z.string(), request: z.string(), until: z.number() });
/** For the one request they signed in for: another agent has to ask them again. */
const SignedIn = z.object({ userId: z.string(), request: z.string(), until: z.number() });

const seal = (what: object, key: Buffer): string => encrypt(JSON.stringify({ ...what, until: Date.now() + SIGN_IN_MINUTES * 60_000 }), key);
function open<T extends { until: number }>(shape: z.ZodType<T>, sealed: string | undefined, key: Buffer): T | null {
  if (!sealed) return null;
  try {
    const what = shape.parse(JSON.parse(decrypt(sealed, key)));
    return what.until > Date.now() ? what : null;
  } catch {
    return null;
  }
}

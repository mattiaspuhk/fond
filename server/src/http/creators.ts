/** The pages where a creator connects their Instagram, sees their posts and disconnects. For a browser, not the app. */
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { connectCreator, creatorOf, disconnectCreator, finishSignIn, forgetCreator, SESSION_DAYS, SIGN_IN_MINUTES, signOut, startSignIn } from '../creators/accounts.ts';
import { savedByWords, WHAT_CREATORS_SEE } from '../creators/counts.ts';
import type { SignedIn } from '../creators/instagram.ts';
import type { CreatorQueue } from '../creators/jobs.ts';
import { postsOf } from '../creators/posts.ts';
import { STAND_IN_PATH, standInCode, standInCreators } from '../creators/standIn.ts';
import type { CreatorAccess } from '../creators/sync.ts';
import type { Db } from '../db/client.ts';
import { isOnThisMac } from '../lib/config.ts';
import { reportError } from '../lib/errors.ts';
import { limiter } from '../lib/limiter.ts';
import { safeEqual } from '../lib/tokens.ts';
import { whoAsked } from './dataDeletion.ts';
import { connectPage, PAGE_HEADERS, postsPage, standInPage, type Notice } from './creatorPages.ts';
import { addressOf } from './headers.ts';

export interface Creators extends CreatorAccess {
  queue: CreatorQueue;
  /** The creators are made up. */
  isStandIn: boolean;
}

export interface CreatorRoutesDeps extends Creators {
  db: Db;
  /** What Meta signs its callbacks with. */
  secrets: string[];
  /** The server's public address. Only the stand-in does without. */
  publicUrl?: string | undefined;
}

const SESSION = 'fond_creator';
const STATE = 'fond_creator_state';
const CALLBACK = '/creators/callback';
/** For each address. Every press of Connect keeps a row until it runs out. */
const CONNECTS_A_MINUTE = 20;

export function creatorRoutes({ db, queue, instagram, encryptionKey, secrets, publicUrl, isStandIn }: CreatorRoutesDeps) {
  const app = new Hono();
  const tooMany = limiter(CONNECTS_A_MINUTE);
  const originOf = (c: Context) => (!isStandIn && publicUrl) || new URL(c.req.url).origin;
  // "lax" lets the cookie come along when Meta sends them back, and not when another site posts a form here.
  const cookie = (c: Context, path: string, maxAge: number) => ({ path, maxAge, httpOnly: true, sameSite: 'Lax', secure: originOf(c).startsWith('https:') }) as const;
  const signedIn = async (c: Context) => {
    const session = getCookie(c, SESSION);
    return session ? creatorOf(db, session) : null;
  };

  app.use('/creators/*', async (c, next) => {
    // A web page can point its own address at this Mac. The browser then still sends that address.
    if (isStandIn && !isOnThisMac(c.req.url)) return c.notFound();
    for (const [name, value] of Object.entries(PAGE_HEADERS)) c.header(name, value);
    c.header('cache-control', 'no-store');
    return next();
  });
  // As for the other forms in app.ts.
  app.on('POST', ['/creators/*', '/webhooks/meta/deauthorize'], bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.text('Payload too large', 413) }));
  app.use('/creators/*', csrf({ origin: (origin, c) => origin === originOf(c) }));

  app.get('/creators', async (c) => ((await signedIn(c)) ? c.redirect('/creators/posts') : c.html(connectPage(noticeFrom(c.req.query('notice')), isStandIn))));

  app.post('/creators/connect', async (c) => {
    if (tooMany(addressOf(c))) return c.html(connectPage('too-many', isStandIn), 429);
    const state = await startSignIn(db);
    setCookie(c, STATE, state, cookie(c, CALLBACK, SIGN_IN_MINUTES * 60));
    return c.redirect(instagram.signInUrl({ redirectUri: originOf(c) + CALLBACK, state }), 303);
  });

  app.get(CALLBACK, async (c) => {
    const back = (notice: Notice) => c.redirect(`/creators?notice=${notice}`, 303);
    const { state, code, error } = c.req.query();
    const expected = getCookie(c, STATE);
    deleteCookie(c, STATE, { path: CALLBACK });
    // Without this check, a link could sign someone in to an account that isn't theirs. The second part makes it work once.
    if (!state || !expected || !safeEqual(state, expected) || !(await finishSignIn(db, state))) return back('expired');
    if (error === 'access_denied') return back('declined');
    if (!code) return back('failed');
    let answer: SignedIn;
    try {
      answer = await instagram.signIn(code, originOf(c) + CALLBACK);
    } catch (err) {
      reportError(err, { source: 'creator sign-in' });
      return back('failed');
    }
    const [account, ...more] = answer.accounts;
    if (!account) return back('no-account');
    if (more.length) return back('several');
    setCookie(c, SESSION, await connectCreator(db, queue, answer, account, encryptionKey), cookie(c, '/creators', SESSION_DAYS * 86_400));
    return c.redirect('/creators/posts', 303);
  });

  app.get('/creators/posts', async (c) => {
    const creator = await signedIn(c);
    return creator ? c.html(postsPage(creator, await postsOf(db, creator.id))) : c.redirect('/creators');
  });

  app.get('/creators/export', async (c) => {
    const creator = await signedIn(c);
    if (!creator) return c.redirect('/creators');
    const posts = (await postsOf(db, creator.id)).map(({ url, caption, comments, postedAt, title, category, savedBy, now, before }) =>
      ({ url, posted_at: postedAt, caption, your_comments: comments, category, title, saved_by: savedByWords(savedBy), details: now, details_before: before }));
    c.header('content-disposition', 'attachment; filename="fond-creator.json"');
    return c.json({ instagram: { id: creator.igAccountId, username: creator.username }, connected_at: creator.connectedAt, last_looked_at: creator.lastSyncedAt, about: WHAT_CREATORS_SEE, posts });
  });

  app.post('/creators/sign-out', async (c) => {
    const session = getCookie(c, SESSION);
    if (session) await signOut(db, session);
    deleteCookie(c, SESSION, { path: '/creators' });
    return c.redirect('/creators', 303);
  });

  app.post('/creators/disconnect', async (c) => {
    const creator = await signedIn(c);
    if (creator) await disconnectCreator(db, queue, creator.id);
    deleteCookie(c, SESSION, { path: '/creators' });
    return c.redirect(creator ? '/creators?notice=disconnected' : '/creators', 303);
  });

  // They removed Fond in Meta's settings, which is the same as disconnecting here.
  app.post('/webhooks/meta/deauthorize', async (c) => {
    const removed = await whoAsked(c, secrets);
    if (!removed) return c.json({ error: 'bad_request' }, 400);
    await forgetCreator(db, queue, removed.userId);
    return c.json({ ok: true });
  });

  if (isStandIn) {
    app.get(STAND_IN_PATH, (c) => {
      const back = (answer: Record<string, string>) => `${CALLBACK}?${new URLSearchParams({ ...answer, state: c.req.query('state') ?? '' })}`;
      return c.html(standInPage(standInCreators().map((creator) => ({ ...creator, link: back({ code: standInCode(creator) }) })), back({ error: 'access_denied' })));
    });
  }
  return app;
}

const NOTICES = new Set<string>(['expired', 'declined', 'failed', 'no-account', 'several', 'disconnected'] satisfies Notice[]);
const noticeFrom = (value: string | undefined): Notice | undefined => (value && NOTICES.has(value) ? (value as Notice) : undefined);

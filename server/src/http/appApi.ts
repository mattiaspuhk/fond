/** What the iPhone app calls, all under /v1. pnpm openapi writes it down in openapi.json. */
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { claimLink, countSaves, previewLink, setMapsApp, signedInUser, signIn, signOut, type LinkRefusal } from '../accounts/accounts.ts';
import { SignInRefused, type CheckSignIn } from '../accounts/apple.ts';
import { deletePerson } from '../accounts/deletePerson.ts';
import { exportAccount } from '../accounts/exportAccount.ts';
import { createApiToken, listApiTokens, revokeApiToken, type ApiToken } from '../accounts/apiTokens.ts';
import { importOf, oneSave, saveLink, startImport, type FileRefused, type Import, type LinkRefused } from '../accounts/addSaves.ts';
import { changeSave, deleteSave } from '../accounts/changeSave.ts';
import { listSaves, type ListedPlace, type ListedSave, type SavesPage as Page } from '../accounts/savesList.ts';
import { overview, searchSaves } from '../accounts/searchSaves.ts';
import type { Db } from '../db/client.ts';
import type { users } from '../db/schema.ts';
import type { JobQueue } from '../jobs/queue.ts';
import { CATEGORIES } from '../lib/categories.ts';
import { usualCity } from '../lib/cities.ts';
import { encrypt } from '../lib/encrypt.ts';
import { limiter } from '../lib/limiter.ts';
import { MAPS_APPS } from '../lib/mapsLink.ts';
import { disconnect, listConnections, type AgentConnection as Connection } from '../oauth/connections.ts';
import { TIP_KINDS } from '../pipeline/details.ts';
import { SOURCES } from '../pipeline/evidence.ts';
import { bearer } from './headers.ts';

export const IMPORTS_PATH = '/v1/imports';
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
/** For each person. More than anyone taps, and few enough that nobody can fill the queue. */
const LINKS_PER_MINUTE = 30;
const IMPORTS_PER_MINUTE = 5;
/** The app searches while someone types. */
const SEARCHES_PER_MINUTE = 120;

export interface AppApiDeps {
  db: Db;
  queue: Pick<JobQueue, 'extractPost' | 'runImport'>;
  checkSignIn: CheckSignIn;
  /** Takes Fond out of someone's Apple Account, with the refresh token from when they signed in. */
  disconnectApple: (refreshToken: string) => Promise<void>;
  /** 32 bytes. For Apple's refresh tokens. */
  encryptionKey: Buffer;
  /** Whether an agent can be let in by signing in, without a token. */
  agentsCanSignIn: boolean;
}

type User = typeof users.$inferSelect;

// What we don't know is left out, never null: next to a named schema, the generator drops "or null" from openapi.json,
// and the app would then fail on it.
const MapsApp = z.enum(MAPS_APPS).openapi('MapsApp');
const Me = z.object({
  /** Left out until an Instagram account is linked. Its username is left out when Instagram didn't tell us. */
  instagram: z.object({ username: z.string().optional() }).openapi('InstagramAccount').optional(),
  save_count: z.int(),
  /** Where "Open in Maps" goes. */
  maps_app: MapsApp,
}).openapi('Me');
const MeChange = z.object({ maps_app: MapsApp }).openapi('MeChange');
const SignedIn = z.object({ session_token: z.string(), me: Me }).openapi('SignedIn');
const LinkPreview = z.object({ username: z.string().optional(), save_count: z.int() }).openapi('LinkPreview');
const LinkCode = z.object({ code: z.string().min(1).max(100) }).openapi('LinkCode');

/** user: they said so themselves, in the app. */
const Source = z.enum([...SOURCES, 'user']).openapi('Source');
const Detail = z.object({ value: z.string(), source: Source }).openapi('Detail');
const Place = z.object({
  name: z.string(), source: Source,
  /** Street and number, when a web page gave it. */
  address: Detail.optional(), area: Detail.optional(), city: Detail.optional(), country: Detail.optional(),
  /** Left out unless it was a guess and the person said it's right. The source stays "estimated", because the creator still didn't say it. */
  confirmed: z.literal(true).optional(),
  /** What a change goes by. Left out when that's just the name. */
  found_name: z.string().optional(),
  apple_place_id: z.string().optional(),
  /** The name to list its city under, when that's another one: London for the City of London. The city itself stays as it was said. */
  usual_city: z.string().optional(),
}).openapi('Place');
const Recipe = z.object({
  /** up_to: the upper end of a range. makes: what is counted when it isn't people, such as "cookies". */
  servings: z.object({ value: z.number(), up_to: z.number().optional(), makes: z.string().optional(), source: Source }).openapi('Servings').optional(),
  minutes: z.object({ value: z.int(), source: Source }).openapi('Minutes').optional(),
  /** An amount is left out when nobody gave one. */
  ingredients: z.array(z.object({
    name: z.string(), source: Source, part: z.string().optional(), amount: Detail.optional(), preparation: z.string().optional(), optional: z.boolean(),
  }).openapi('Ingredient')),
  steps: z.array(Detail),
  website_url: z.string().optional(),
}).openapi('Recipe');
/** place: the found_name or name of the one it's about, when the post has several. */
const Tip = z.object({ kind: z.enum(TIP_KINDS).openapi('TipKind'), text: z.string(), source: Source, place: z.string().optional() }).openapi('Tip');
const Category = z.enum(CATEGORIES).openapi('Category');
const Save = z.object({
  id: z.uuid(), saved_at: z.iso.datetime(), category: Category, title: Detail.optional(), places: z.array(Place),
  /** In Fond's words, from what the post says. line: why it's worth coming back to, for its card. about: a few sentences. */
  line: z.string().optional(), about: z.string().optional(), tips: z.array(Tip),
  /** Left out when Fond didn't look for one. Without ingredients when it did and found none. */
  recipe: Recipe.optional(),
  /** link_only: an old save from Instagram's export, of which nothing but the link is known. */
  state: z.enum(['reading', 'read', 'unreadable', 'link_only']),
  /** Only with "reading". Today's spending limit is reached, and Fond goes on reading then. */
  paused_until: z.iso.datetime().optional(), url: z.string().optional(),
  /** Left out when it isn't known, which is usual. */
  author: z.string().optional(),
  /** Left out unless it's a web page. site: "example.com". image: the address of the page's own picture. */
  website: z.object({ site: z.string(), image: z.string().optional() }).openapi('Website').optional(),
  note: z.string().optional(), done: z.boolean(),
}).openapi('Save');
/** Names are the person's own words. Apple's terms allow keeping its Place ID, but not its names, addresses or coordinates. */
const PlaceChange = z.object({
  found_name: z.string().min(1).max(500), name: z.string().max(500).optional(), city: z.string().max(200).optional(), apple_place_id: z.string().max(200).optional(),
}).refine(({ name, apple_place_id }) => name?.trim() || !apple_place_id).openapi('PlaceChange');
const SaveChange = z.object({ category: Category.optional(), note: z.string().max(2000).optional(), done: z.boolean().optional(), confirmed_place: z.string().max(500).optional(), place: PlaceChange.optional() })
  .refine((change) => Object.values(change).some((value) => value !== undefined)).openapi('SaveChange');
const SavesPage = z.object({
  saves: z.array(Save), next: z.uuid().optional(),
  /** How many saves are only a link. They aren't among these. Only on the first page of the board. */
  link_count: z.int().optional(),
}).openapi('SavesPage');
/** What was pasted or shared: a link, or words with one in them. */
const NewLink = z.object({ link: z.string().max(5000) }).openapi('NewLink');
/** is_new: false when they had it already. */
const SavedLink = z.object({ save: Save, is_new: z.boolean() }).openapi('SavedLink');
const ImportState = z.object({
  id: z.uuid(), status: z.enum(['saving', 'done', 'failed']), total: z.int(), done: z.int(),
  /** added: how many weren't there before. known: how many of those Fond had read already. skipped: what else was in the file. */
  added: z.int(), known: z.int(), skipped: z.int(),
}).openapi('Import');
const PastImport = z.object({ ...ImportState.shape, started_at: z.iso.datetime(), finished_at: z.iso.datetime().optional() }).openapi('PastImport');
const Search = z.object({ words: z.string().max(200).optional(), category: Category.optional(), city: z.string().max(200).optional(), after: z.uuid().optional() })
  .refine(({ words, category, city }) => words?.trim() || category || city).openapi('Search');
const Overview = z.object({
  categories: z.array(z.object({ category: Category, count: z.int() }).openapi('CategoryCount')),
  /** probably: in how many of them the city is only a guess. */
  cities: z.array(z.object({ name: z.string(), count: z.int(), probably: z.int() }).openapi('CityCount')),
}).openapi('Overview');
const AgentToken = z.object({
  id: z.uuid(), name: z.string(), created_at: z.iso.datetime(),
  /** Left out until an agent has used it. */
  last_used_at: z.iso.datetime().optional(),
}).openapi('AgentToken');
/** The token itself is in this answer and never in another. */
const NewAgentToken = z.object({ token: z.string(), saved: AgentToken }).openapi('NewAgentToken');
const AgentTokens = z.object({ tokens: z.array(AgentToken) }).openapi('AgentTokens');
const AgentName = z.object({ name: z.string().max(100) }).refine(({ name }) => name.trim() && !name.includes('\0')).openapi('AgentName');

/** An agent someone let in by signing in. The name is its own claim, the site is where it really comes from. */
const AgentConnection = z.object({
  id: z.uuid(), name: z.string(), site: z.string(), created_at: z.iso.datetime(),
  /** Left out until it has read something. */
  last_used_at: z.iso.datetime().optional(),
}).openapi('AgentConnection');
/** Their Instagram account, saves and agents, as the app shows them. */
const Export = z.object({
  exported_at: z.iso.datetime(), account_made_at: z.iso.datetime(), instagram: Me.shape.instagram, maps_app: MapsApp,
  saves: z.array(Save),
  /** The files of old saves they brought in, newest first. The posts in them are among the saves. */
  imports: z.array(PastImport),
  /** Those with a token, and those that were let in by signing in. */
  agents: z.array(AgentToken), agent_connections: z.array(AgentConnection),
}).openapi('Export');
/** left_at_apple: Apple couldn't be asked to disconnect Fond, so only the person can still do it. */
const Deleted = z.object({ left_at_apple: z.boolean() }).openapi('Deleted');
/** can_sign_in: whether new ones can be added this way. Otherwise only with a token. */
const AgentConnections = z.object({ can_sign_in: z.boolean(), connections: z.array(AgentConnection) }).openapi('AgentConnections');

const REFUSALS = ['link_expired', 'already_linked', 'instagram_taken'] as const satisfies readonly LinkRefusal[];
const LINKS_REFUSED = ['not_a_link', 'from_instagram', 'from_tiktok'] as const satisfies readonly LinkRefused[];
const FILES_REFUSED = ['unknown_file', 'collections_file', 'too_many_posts', 'still_importing', 'too_many_old_saves'] as const satisfies readonly FileRefused[];
const ApiError = z.object({ error: z.enum(['bad_request', 'signed_out', 'sign_in_refused', 'not_found', 'too_big', 'too_many_requests', ...REFUSALS, ...LINKS_REFUSED, ...FILES_REFUSED]) }).openapi('ApiError');

const json = <T extends z.ZodType>(schema: T, description: string) => ({ description, content: { 'application/json': { schema } } });
const body = <T extends z.ZodType>(schema: T) => ({ body: { required: true, content: { 'application/json': { schema } } } });
const security = [{ session: [] }];
const signedOut = { 401: json(ApiError, 'Signed out') };
const notFound = { 404: json(ApiError, 'Not one of theirs') };
const byId = z.object({ id: z.uuid() });
const tooMany = { 429: json(ApiError, 'Too many in a minute. retry-after says how many seconds to wait') };
const badRequest = { 400: json(ApiError, 'Not a request the app makes') };
const refusedLink = { 409: json(ApiError, 'One of the two accounts is linked to another one'), 410: json(ApiError, 'The code is unknown or too old') };

const routes = {
  signIn: createRoute({
    method: 'post', path: '/v1/auth/apple', operationId: 'signIn',
    request: body(z.object({ identity_token: z.string().max(10_000), authorization_code: z.string().max(2000), nonce: z.string().min(16).max(200) }).openapi('AppleSignIn')),
    responses: { 200: json(SignedIn, 'Signed in'), 401: json(ApiError, 'Apple did not confirm it'), ...badRequest },
  }),
  signOut: createRoute({ method: 'delete', path: '/v1/session', operationId: 'signOut', security, responses: { 204: { description: 'Signed out' }, ...signedOut } }),
  me: createRoute({ method: 'get', path: '/v1/me', operationId: 'getMe', security, responses: { 200: json(Me, 'The signed-in person'), ...signedOut } }),
  changeMe: createRoute({
    method: 'patch', path: '/v1/me', operationId: 'changeMe', security, request: body(MeChange),
    responses: { 200: json(Me, 'Changed'), ...signedOut, ...badRequest },
  }),
  export: createRoute({ method: 'get', path: '/v1/me/export', operationId: 'exportMe', security, responses: { 200: json(Export, 'Everything the app shows them, in one file'), ...signedOut } }),
  deleteMe: createRoute({
    method: 'delete', path: '/v1/me', operationId: 'deleteMe', security,
    responses: { 200: json(Deleted, 'The account and everything about them is gone, and they are signed out everywhere'), ...signedOut },
  }),
  saves: createRoute({
    method: 'get', path: '/v1/saves', operationId: 'listSaves', security, request: { query: z.object({ after: z.uuid().optional(), only: z.enum(['links']).optional() }) },
    responses: { 200: json(SavesPage, 'Newest first. Pass next as after to get the page below. Those that are only a link come with only=links'), ...signedOut, ...badRequest },
  }),
  // Sending it twice is fine: a page they have already is only found again.
  saveLink: createRoute({
    method: 'post', path: '/v1/saves', operationId: 'saveLink', security, request: body(NewLink),
    responses: { 200: json(SavedLink, 'Saved. The page is read after this, which the state says'), 422: json(ApiError, 'Not something to save this way'), ...tooMany, ...signedOut, ...badRequest },
  }),
  save: createRoute({
    method: 'get', path: '/v1/saves/{id}', operationId: 'getSave', security, request: { params: byId },
    responses: { 200: json(Save, 'One save'), ...signedOut, ...notFound, ...badRequest },
  }),
  startImport: createRoute({
    method: 'post', path: IMPORTS_PATH, operationId: 'startImport', security,
    request: { body: { required: true, content: { 'application/octet-stream': { schema: z.any().openapi({ type: 'string', format: 'binary' }) } } } },
    responses: { 202: json(ImportState, "Started. The file is Instagram's saved_posts.json, 20 MB at most, and isn't kept"), 413: json(ApiError, 'Too big'), 422: json(ApiError, 'Not a file Fond can read'), ...tooMany, ...signedOut },
  }),
  import: createRoute({
    method: 'get', path: `${IMPORTS_PATH}/{id}`, operationId: 'getImport', security, request: { params: byId },
    responses: { 200: json(ImportState, 'How far it is'), ...signedOut, ...notFound, ...badRequest },
  }),
  // POST, so that what someone looks for stays out of access logs.
  search: createRoute({
    method: 'post', path: '/v1/search', operationId: 'searchSaves', security, request: body(Search),
    responses: { 200: json(SavesPage, 'Those with the words in their name first, then newest first. Pass next as after to get the page below'), ...tooMany, ...signedOut, ...badRequest },
  }),
  overview: createRoute({
    method: 'get', path: '/v1/overview', operationId: 'getOverview', security,
    responses: { 200: json(Overview, 'How many saves each category and city has, without the empty ones'), ...tooMany, ...signedOut },
  }),
  changeSave: createRoute({
    method: 'patch', path: '/v1/saves/{id}', operationId: 'changeSave', security, request: { params: byId, ...body(SaveChange) },
    responses: { 204: { description: 'Changed. An empty note or confirmed_place takes it away. A place with only its found_name goes back to what Fond found' }, ...signedOut, ...notFound, ...badRequest },
  }),
  deleteSave: createRoute({
    method: 'delete', path: '/v1/saves/{id}', operationId: 'deleteSave', security, request: { params: byId },
    responses: { 204: { description: 'Deleted, or it already was' }, ...signedOut, ...notFound, ...badRequest },
  }),
  agentTokens: createRoute({
    method: 'get', path: '/v1/agent-tokens', operationId: 'listAgentTokens', security,
    responses: { 200: json(AgentTokens, 'The agents that can read their saves, newest first'), ...signedOut },
  }),
  createAgentToken: createRoute({
    method: 'post', path: '/v1/agent-tokens', operationId: 'createAgentToken', security, request: body(AgentName),
    responses: { 200: json(NewAgentToken, 'Made. The token can not be read again later'), ...signedOut, ...badRequest },
  }),
  revokeAgentToken: createRoute({
    method: 'delete', path: '/v1/agent-tokens/{id}', operationId: 'revokeAgentToken', security, request: { params: byId },
    responses: { 204: { description: 'Revoked, or it already was' }, ...signedOut, ...notFound, ...badRequest },
  }),
  agentConnections: createRoute({
    method: 'get', path: '/v1/agent-connections', operationId: 'listAgentConnections', security,
    responses: { 200: json(AgentConnections, 'The agents they let in by signing in, newest first'), ...signedOut },
  }),
  disconnectAgent: createRoute({
    method: 'delete', path: '/v1/agent-connections/{id}', operationId: 'disconnectAgent', security, request: { params: byId },
    responses: { 204: { description: 'Disconnected' }, ...signedOut, 404: json(ApiError, 'Not one of theirs, or it was gone already'), ...badRequest },
  }),
  // POST, so that the code stays out of access logs.
  previewLink: createRoute({
    method: 'post', path: '/v1/link/preview', operationId: 'previewLink', security, request: body(LinkCode),
    responses: { 200: json(LinkPreview, 'Whose Instagram it is. Show this and ask before claiming'), ...signedOut, ...refusedLink, ...badRequest },
  }),
  claimLink: createRoute({
    method: 'post', path: '/v1/link/claim', operationId: 'claimLink', security, request: body(LinkCode),
    responses: { 200: json(Me, 'Linked'), ...signedOut, ...refusedLink, ...badRequest },
  }),
};

export function appApiRoutes({ db, queue, checkSignIn, disconnectApple, encryptionKey, agentsCanSignIn }: AppApiDeps) {
  const app = new OpenAPIHono<{ Variables: { user: User } }>({
    // The default answer repeats what was sent.
    defaultHook: (result, c) => (result.success ? undefined : c.json({ error: 'bad_request' as const }, 400)),
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'session', { type: 'http', scheme: 'bearer' });

  app.use('/v1/*', async (c, next) => {
    c.header('cache-control', 'no-store');
    if (c.req.path === routes.signIn.path) return next();
    const token = bearer(c);
    const user = token && (await signedInUser(db, token));
    if (!user) return c.json({ error: 'signed_out' as const }, 401);
    c.set('user', user);
    return next();
  });

  const atMost = (most: number): MiddlewareHandler<{ Variables: { user: User } }> => {
    const secondsToWait = limiter(most);
    return async (c, next) => {
      const wait = secondsToWait(c.get('user').id);
      return wait ? c.json({ error: 'too_many_requests' as const }, 429, { 'retry-after': String(wait) }) : next();
    };
  };
  app.on('POST', routes.saveLink.path, atMost(LINKS_PER_MINUTE));
  app.on('POST', IMPORTS_PATH, atMost(IMPORTS_PER_MINUTE)); // before the body is read
  app.on('POST', routes.search.path, atMost(SEARCHES_PER_MINUTE));
  app.on('GET', routes.overview.path, atMost(SEARCHES_PER_MINUTE));

  const meOf = async (user: User) => ({ instagram: user.igSenderId ? { username: user.igUsername ?? undefined } : undefined, save_count: await countSaves(db, user.id), maps_app: user.mapsApp });
  const refuse = (c: Context, why: LinkRefusal) => c.json({ error: why }, why === 'link_expired' ? 410 : 409);

  app.openapi(routes.signIn, async (c) => {
    const { identity_token, authorization_code, nonce } = c.req.valid('json');
    try {
      const { sub, refreshToken } = await checkSignIn({ identityToken: identity_token, authorizationCode: authorization_code, nonce });
      const token = await signIn(db, { appleSub: sub, appleRefreshToken: encrypt(refreshToken, encryptionKey) });
      return c.json({ session_token: token, me: await meOf((await signedInUser(db, token))!) }, 200);
    } catch (err) {
      if (!(err instanceof SignInRefused)) throw err;
      console.warn(`[sign-in refused] ${err.message}`);
      return c.json({ error: 'sign_in_refused' as const }, 401);
    }
  });
  app.openapi(routes.signOut, async (c) => {
    await signOut(db, bearer(c)!);
    return c.body(null, 204);
  });
  app.openapi(routes.me, async (c) => c.json(await meOf(c.get('user')), 200));
  app.openapi(routes.changeMe, async (c) => c.json(await meOf(await setMapsApp(db, c.get('user').id, c.req.valid('json').maps_app)), 200));
  const withUsualCity = (place: ListedPlace) => {
    const usual = usualCity(place);
    return usual === place.city?.value ? place : { ...place, usual_city: usual };
  };
  const shown = ({ savedAt, pausedUntil, ...save }: ListedSave) => ({ ...save, places: save.places.map(withUsualCity), saved_at: savedAt.toISOString(), paused_until: pausedUntil?.toISOString() });
  const page = ({ saves, ...rest }: Page) => ({ saves: saves.map(shown), ...rest });
  app.openapi(routes.saves, async (c) => c.json(page(await listSaves(db, c.get('user').id, c.req.valid('query'))), 200));
  app.openapi(routes.saveLink, async (c) => {
    const saved = await saveLink(db, queue, c.get('user').id, c.req.valid('json').link);
    return typeof saved === 'string' ? c.json({ error: saved }, 422) : c.json({ save: shown(saved.save), is_new: saved.isNew }, 200);
  });
  app.openapi(routes.save, async (c) => {
    const save = await oneSave(db, c.get('user').id, c.req.valid('param').id);
    return save ? c.json(shown(save), 200) : c.json({ error: 'not_found' as const }, 404);
  });
  app.use(IMPORTS_PATH, bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: (c) => c.json({ error: 'too_big' as const }, 413) }));
  const importOnly = ({ id, status, total, done, added, known, skipped }: Import) => ({ id, status, total, done, added, known, skipped });
  const pastImport = (one: Import) => ({ ...importOnly(one), started_at: one.createdAt.toISOString(), finished_at: one.finishedAt?.toISOString() });
  app.openapi(routes.startImport, async (c) => {
    const started = await startImport(db, queue, c.get('user').id, new Uint8Array(await c.req.arrayBuffer()));
    return typeof started === 'string' ? c.json({ error: started }, 422) : c.json(importOnly(started), 202);
  });
  app.openapi(routes.import, async (c) => {
    const found = await importOf(db, c.get('user').id, c.req.valid('param').id);
    return found ? c.json(importOnly(found), 200) : c.json({ error: 'not_found' as const }, 404);
  });
  app.openapi(routes.search, async (c) => c.json(page(await searchSaves(db, c.get('user').id, c.req.valid('json'))), 200));
  app.openapi(routes.overview, async (c) => c.json(await overview(db, c.get('user').id), 200));
  app.openapi(routes.changeSave, async (c) =>
    (await changeSave(db, c.get('user').id, c.req.valid('param').id, c.req.valid('json'))) ? c.body(null, 204) : c.json({ error: 'not_found' as const }, 404));
  app.openapi(routes.deleteSave, async (c) =>
    (await deleteSave(db, c.get('user').id, c.req.valid('param').id)) ? c.body(null, 204) : c.json({ error: 'not_found' as const }, 404));
  const agentToken = ({ id, name, createdAt, lastUsedAt }: ApiToken) => ({ id, name, created_at: createdAt.toISOString(), last_used_at: lastUsedAt?.toISOString() });
  const agentConnection = ({ id, name, clientId, connectedAt, lastUsedAt }: Connection) => ({ id, name, site: new URL(clientId).hostname, created_at: connectedAt.toISOString(), last_used_at: lastUsedAt?.toISOString() });
  app.openapi(routes.export, async (c) => {
    const user = c.get('user');
    const { saves, imports, agents, connections } = await exportAccount(db, user.id);
    const { instagram, maps_app } = await meOf(user);
    return c.json({ exported_at: new Date().toISOString(), account_made_at: user.createdAt.toISOString(), instagram, maps_app, saves: saves.map(shown), imports: imports.map(pastImport), agents: agents.map(agentToken), agent_connections: connections.map(agentConnection) }, 200);
  });
  app.openapi(routes.deleteMe, async (c) => {
    const { leftAtApple } = await deletePerson(db, { userId: c.get('user').id }, { disconnect: disconnectApple, encryptionKey });
    return c.json({ left_at_apple: leftAtApple }, 200);
  });
  app.openapi(routes.agentTokens, async (c) => c.json({ tokens: (await listApiTokens(db, c.get('user').id)).map(agentToken) }, 200));
  app.openapi(routes.createAgentToken, async (c) => {
    const { token, ...saved } = await createApiToken(db, c.get('user').id, c.req.valid('json').name.trim());
    return c.json({ token, saved: agentToken(saved) }, 200);
  });
  app.openapi(routes.revokeAgentToken, async (c) =>
    (await revokeApiToken(db, c.get('user').id, c.req.valid('param').id)) ? c.body(null, 204) : c.json({ error: 'not_found' as const }, 404));
  app.openapi(routes.agentConnections, async (c) => c.json({ can_sign_in: agentsCanSignIn, connections: (await listConnections(db, c.get('user').id)).map(agentConnection) }, 200));
  app.openapi(routes.disconnectAgent, async (c) =>
    (await disconnect(db, c.get('user').id, c.req.valid('param').id)) ? c.body(null, 204) : c.json({ error: 'not_found' as const }, 404));
  app.openapi(routes.previewLink, async (c) => {
    const found = await previewLink(db, c.get('user'), c.req.valid('json').code);
    if (typeof found === 'string') return refuse(c, found);
    return c.json({ username: found.igUsername ?? undefined, save_count: await countSaves(db, found.id) }, 200);
  });
  app.openapi(routes.claimLink, async (c) => {
    const found = await claimLink(db, c.get('user').id, c.req.valid('json').code);
    return typeof found === 'string' ? refuse(c, found) : c.json(await meOf(found), 200);
  });
  return app;
}

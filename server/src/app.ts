import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import type { AppleOnTheWeb } from './accounts/apple.ts';
import type { Db } from './db/client.ts';
import type { EventStore } from './db/store.ts';
import { appApiRoutes, IMPORTS_PATH, type AppApiDeps } from './http/appApi.ts';
import { appLinkRoutes } from './http/appLinks.ts';
import { creatorRoutes, type Creators } from './http/creators.ts';
import { dataDeletionRoutes } from './http/dataDeletion.ts';
import { localPrototypeRoutes, type LocalPrototypeDeps } from './http/localPrototype.ts';
import { mcpRoutes } from './http/mcp.ts';
import { oauthRoutes } from './http/oauth.ts';
import { metaWebhookRoutes, type WebhookSecret } from './http/metaWebhook.ts';
import { pageRoutes } from './http/pages.ts';
import { shareCaptureRoutes } from './http/shareCapture.ts';
import type { JobQueue } from './jobs/queue.ts';
import { reportError } from './lib/errors.ts';
import type { FindClient } from './oauth/clients.ts';

export interface AppDeps {
  store: EventStore;
  /** Queues a stored delivery for processing. Left out, the worker's sweeper picks it up within two minutes. */
  enqueueWebhook?: ((eventId: string) => Promise<void>) | undefined;
  metaAppSecret: string;
  /** Optional: Meta's docs are unclear which secret signs Instagram Login webhooks. */
  instagramAppSecret?: string | undefined;
  metaVerifyToken: string;
  shareCaptureToken: string;
  gitCommit: string;
  contactEmail?: string | undefined;
  /** Lets people's own agents read their saves at /mcp, and Meta ask for someone's data to be deleted. */
  agents?: { db: Db } | undefined;
  /** To have posts read again without a creator who asked to be deleted. */
  queue?: Pick<JobQueue, 'extractPost'> | undefined;
  /** The pages where creators connect their Instagram. Off when left out. */
  creators?: Creators | undefined;
  /** The server's public address, without a slash at the end. With it, people can sign in to let their agents in. */
  publicUrl?: string | undefined;
  /** The iPhone app's API and links. Left out until there is an app to sign in with. */
  iphoneApp?: (Omit<AppApiDeps, 'agentsCanSignIn'> & { teamId: string; bundleId: string }) | undefined;
  /** Signing in with Apple on a web page. Left out until there is a Services ID. Needs iphoneApp. */
  appleOnTheWeb?: AppleOnTheWeb | undefined;
  /** Tells who an AI agent is. Only tests bring their own. */
  findClient?: FindClient | undefined;
  /** Signing in without Apple. Only ever set by isLocalPrototype(). */
  localPrototype?: LocalPrototypeDeps | undefined;
}

const Health = z.object({ ok: z.boolean(), commit: z.string() }).openapi('Health');
const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  responses: {
    200: { description: 'The server and its database are up', content: { 'application/json': { schema: Health } } },
    503: { description: 'The database does not answer', content: { 'application/json': { schema: Health } } },
  },
});
const DATABASE_MS = 3000;

export function createApp(deps: AppDeps) {
  const app = new OpenAPIHono();

  // Hono's own handler would print a failed query with its values: captions, messages and sender IDs.
  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    reportError(err, { route: c.req.path });
    return c.text('Internal Server Error', 500);
  });

  const small = bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.text('Payload too large', 413) });
  // An import has a limit of its own, which comes after signing in.
  app.use('*', (c, next) => (c.req.path === IMPORTS_PATH ? next() : small(c, next)));
  // Anyone can send these forms, and one of 1 MB with many short parts would keep the server busy for seconds: see src/lib/address.ts.
  const form = bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.text('Payload too large', 413) });
  app.on('POST', ['/oauth/*', '/webhooks/meta/data-deletion'], form);

  app.openapi(healthRoute, async (c) => {
    let timer: NodeJS.Timeout | undefined;
    const tooLate = new Promise<false>((resolve) => { timer = setTimeout(resolve, DATABASE_MS, false); });
    const ok = await Promise.race([deps.store.check().then(() => true, () => false), tooLate]);
    clearTimeout(timer);
    return c.json({ ok, commit: deps.gitCommit }, ok ? 200 : 503);
  });

  const secrets: WebhookSecret[] = [{ name: 'meta_app_secret', value: deps.metaAppSecret }];
  if (deps.instagramAppSecret) secrets.push({ name: 'instagram_app_secret', value: deps.instagramAppSecret });
  app.route('/', metaWebhookRoutes({ store: deps.store, enqueue: deps.enqueueWebhook, secrets, verifyToken: deps.metaVerifyToken }));
  app.route('/', pageRoutes(deps.contactEmail, Boolean(deps.creators)));
  app.route('/', shareCaptureRoutes({ store: deps.store, token: deps.shareCaptureToken }));

  const { publicUrl, localPrototype } = deps;
  const appleWeb = deps.appleOnTheWeb && deps.iphoneApp && { web: deps.appleOnTheWeb, encryptionKey: deps.iphoneApp.encryptionKey };
  if (deps.agents) {
    app.route('/', mcpRoutes({ ...deps.agents, publicUrl }));
    if (publicUrl) app.route('/', oauthRoutes({ ...deps.agents, publicUrl, apple: appleWeb, localPrototype, findClient: deps.findClient }));
    const apple = deps.iphoneApp ? { disconnect: deps.iphoneApp.disconnectApple, encryptionKey: deps.iphoneApp.encryptionKey } : null;
    app.route('/', dataDeletionRoutes({ db: deps.agents.db, secrets: secrets.map((s) => s.value), apple, publicUrl, contactEmail: deps.contactEmail, queue: deps.queue }));
    if (deps.creators) app.route('/', creatorRoutes({ ...deps.creators, db: deps.agents.db, secrets: secrets.map((s) => s.value), publicUrl }));
  }
  if (deps.iphoneApp) {
    app.route('/', appApiRoutes({ ...deps.iphoneApp, agentsCanSignIn: Boolean(publicUrl && (appleWeb || localPrototype)) }));
    app.route('/', appLinkRoutes(deps.iphoneApp));
  }
  if (localPrototype) app.route('/', localPrototypeRoutes(localPrototype));

  return app;
}

export function openApiDocument(app: ReturnType<typeof createApp>) {
  return app.getOpenAPI31Document({ openapi: '3.1.0', info: { title: 'Fond server', version: '0.1.0' } });
}

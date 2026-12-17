import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import type { EventStore } from './db/store.ts';
import { metaWebhookRoutes, type WebhookSecret } from './http/metaWebhook.ts';
import { pageRoutes } from './http/pages.ts';
import { shareCaptureRoutes } from './http/shareCapture.ts';

export interface AppDeps {
  store: EventStore;
  metaAppSecret: string;
  /** Optional: Meta's docs are unclear which secret signs Instagram Login webhooks. */
  instagramAppSecret?: string | undefined;
  metaVerifyToken: string;
  shareCaptureToken: string;
  gitCommit: string;
  contactEmail?: string | undefined;
}

const healthRoute = createRoute({
  method: 'get',
  path: '/health',
  responses: {
    200: {
      description: 'The server is up',
      content: { 'application/json': { schema: z.object({ ok: z.literal(true), commit: z.string() }).openapi('Health') } },
    },
  },
});

export function createApp(deps: AppDeps) {
  const app = new OpenAPIHono();

  app.use('*', bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.text('Payload too large', 413) }));

  app.openapi(healthRoute, (c) => c.json({ ok: true as const, commit: deps.gitCommit }, 200));

  const secrets: WebhookSecret[] = [{ name: 'meta_app_secret', value: deps.metaAppSecret }];
  if (deps.instagramAppSecret) secrets.push({ name: 'instagram_app_secret', value: deps.instagramAppSecret });
  app.route('/', metaWebhookRoutes({ store: deps.store, secrets, verifyToken: deps.metaVerifyToken }));
  app.route('/', pageRoutes(deps.contactEmail));
  app.route('/', shareCaptureRoutes({ store: deps.store, token: deps.shareCaptureToken }));

  return app;
}

export function openApiDocument(app: ReturnType<typeof createApp>) {
  return app.getOpenAPI31Document({ openapi: '3.1.0', info: { title: 'Stash server', version: '0.1.0' } });
}

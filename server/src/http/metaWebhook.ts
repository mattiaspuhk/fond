import { Hono } from 'hono';
import type { EventStore } from '../db/store.ts';
import { verifySignature } from '../meta/signature.ts';
import { safeEqual } from '../lib/tokens.ts';
import { safeHeaders } from './headers.ts';

export interface WebhookSecret {
  name: 'meta_app_secret' | 'instagram_app_secret';
  value: string;
}

export function metaWebhookRoutes(deps: { store: EventStore; secrets: WebhookSecret[]; verifyToken: string }) {
  const app = new Hono();

  // Meta's setup check.
  app.get('/webhooks/meta', (c) => {
    const mode = c.req.query('hub.mode');
    const token = c.req.query('hub.verify_token');
    const challenge = c.req.query('hub.challenge');
    if (mode === 'subscribe' && token !== undefined && safeEqual(token, deps.verifyToken) && challenge !== undefined) {
      return c.text(challenge, 200);
    }
    return c.text('Forbidden', 403);
  });

  // Deliveries. Read the raw bytes before any JSON parsing, check the signature,
  // store the delivery whatever the result, and do nothing else.
  app.post('/webhooks/meta', async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const header = c.req.header('x-hub-signature-256');
    // Meta's docs don't say whether the Meta app secret or the Instagram app secret signs
    // Instagram Login webhooks, so we accept either and record which one matched.
    const matched = deps.secrets.find((s) => verifySignature(bytes, header, s.value));
    const valid = matched !== undefined;
    const rawBody = new TextDecoder().decode(bytes);

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      payload = { _unparseable_body: true };
    }
    const object =
      payload && typeof payload === 'object' && typeof (payload as { object?: unknown }).object === 'string'
        ? (payload as { object: string }).object
        : null;

    await deps.store.insertWebhookEvent({
      signatureValid: valid,
      signedWith: matched?.name ?? null,
      object,
      payload,
      headers: safeHeaders(c.req.raw.headers),
      rawBody,
    });

    return valid ? c.text('OK', 200) : c.text('Invalid signature', 401);
  });

  return app;
}

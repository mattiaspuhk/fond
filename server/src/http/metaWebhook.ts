import { Hono } from 'hono';
import type { EventStore } from '../db/store.ts';
import { peopleIn } from '../instagram/people.ts';
import { verifySignature } from '../meta/signature.ts';
import { reportError } from '../lib/errors.ts';
import { parseForJsonb } from '../lib/json.ts';
import { safeEqual } from '../lib/tokens.ts';
import { safeHeaders } from './headers.ts';

export interface WebhookSecret {
  name: 'meta_app_secret' | 'instagram_app_secret';
  value: string;
}

export function metaWebhookRoutes(deps: { store: EventStore; enqueue?: ((eventId: string) => Promise<void>) | undefined; secrets: WebhookSecret[]; verifyToken: string }) {
  const app = new Hono();
  const countUnsigned = counter();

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
  // store the delivery, queue it if it's valid, and do nothing else.
  app.post('/webhooks/meta', async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const header = c.req.header('x-hub-signature-256');
    // Meta's docs don't say whether the Meta app secret or the Instagram app secret signs
    // Instagram Login webhooks, so we accept either and record which one matched.
    const matched = deps.secrets.find((s) => verifySignature(bytes, header, s.value));
    if (!matched) {
      countUnsigned();
      return c.text('Invalid signature', 401);
    }
    const rawBody = new TextDecoder().decode(bytes);

    let payload: unknown;
    try {
      payload = parseForJsonb(rawBody);
    } catch {
      payload = { _unparseable_body: true };
    }
    const object =
      payload && typeof payload === 'object' && typeof (payload as { object?: unknown }).object === 'string'
        ? (payload as { object: string }).object
        : null;

    const eventId = await deps.store.insertWebhookEvent({
      signatureValid: true,
      signedWith: matched.name,
      object,
      payload,
      headers: safeHeaders(c.req.raw.headers),
      rawBody,
      senderIds: peopleIn(payload),
    });

    if (deps.enqueue) {
      // The delivery is already stored, so a queue problem must not make Meta send it again.
      await deps.enqueue(eventId).catch((err) => reportError(err, { source: 'enqueue webhook', eventId }));
    }

    return c.text('OK', 200);
  });

  return app;
}

/**
 * Anyone can post here, so a delivery that Meta didn't sign is counted and not stored. One line a minute at most. A
 * steady trickle after changing a secret means that real ones are being refused.
 */
function counter(): () => void {
  let refused = 0;
  return () => {
    if (refused++ > 0) return;
    setTimeout(() => {
      console.warn(`[webhook] refused ${refused} without a valid signature in the last minute`);
      refused = 0;
    }, 60_000).unref();
  };
}

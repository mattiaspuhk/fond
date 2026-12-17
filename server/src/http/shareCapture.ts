import { Hono } from 'hono';
import type { EventStore } from '../db/store.ts';
import { safeEqual } from '../lib/tokens.ts';
import { parseForJsonb } from '../lib/json.ts';
import { safeHeaders } from './headers.ts';

/**
 * Stores exactly what a phone's share sheet sent (via an iPhone Shortcut for now).
 * Token-protected with `Authorization: Bearer <SHARE_CAPTURE_TOKEN>`. Requests without
 * the right token are refused and not stored. Nothing is parsed beyond trying JSON,
 * and no URL in the body is ever requested.
 */
export function shareCaptureRoutes(deps: { store: EventStore; token: string }) {
  const app = new Hono();

  app.post('/capture/share', async (c) => {
    const auth = c.req.header('authorization') ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (!m || !safeEqual(m[1]!, deps.token)) return c.json({ error: 'unauthorized' }, 401);

    const rawBody = await c.req.text();
    if (rawBody.trim() === '') return c.json({ error: 'empty body' }, 400);

    let parsed: unknown = null;
    try {
      parsed = parseForJsonb(rawBody);
    } catch {
      // Not JSON. The raw body is still stored as it came.
    }

    const id = await deps.store.insertShareEvent({
      contentType: c.req.header('content-type') ?? null,
      rawBody,
      parsed,
      headers: safeHeaders(c.req.raw.headers),
    });
    return c.json({ ok: true, id }, 201);
  });

  return app;
}

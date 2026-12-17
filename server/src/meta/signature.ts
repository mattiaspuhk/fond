import { createHmac, timingSafeEqual } from 'node:crypto';

export function signBody(body: Uint8Array | string, secret: string): string {
  return 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
}

/**
 * Checks Meta's X-Hub-Signature-256 header (`sha256=<hex>`) against the raw body bytes,
 * in constant time. Returns false for a missing or malformed header.
 */
export function verifySignature(body: Uint8Array, header: string | undefined | null, secret: string): boolean {
  if (!header) return false;
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(header.trim());
  if (!match) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(match[1]!.toLowerCase(), 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

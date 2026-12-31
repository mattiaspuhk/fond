import { isIPv4, isIPv6 } from 'node:net';
import type { Context } from 'hono';

const SECRET_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'x-api-key']);

/** Request headers as a plain object, minus anything secret. The Meta signature header is kept. */
export function safeHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (!SECRET_HEADERS.has(key.toLowerCase())) out[key.toLowerCase()] = value;
  });
  return out;
}

/** The token a request signs in with. */
export const bearer = (c: Context): string | null => /^Bearer (\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? null;

/**
 * Whom to count a request for when there is a limit for each address. Only X-Real-IP will do: Railway's proxy writes it
 * over whatever was sent. X-Forwarded-For has no fixed length there, and CF-Connecting-IP and Forwarded come through as
 * the sender wrote them. An IPv6 connection comes with a whole network of addresses, so its first 48 bits count as one.
 * Requests without a clear address, such as those on one Mac, count as one too.
 */
export function addressOf(c: Context): string {
  const sent = (c.req.header('x-real-ip') ?? '').replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIPv4(sent)) return sent;
  if (!isIPv6(sent) || sent.includes('%')) return 'unknown';
  // A URL writes every address in one way only: no zeros in front, and "::" for the longest row of zeros.
  const [front] = new URL(`http://[${sent}]`).hostname.slice(1, -1).split('::');
  return [...front!.split(':'), '0', '0'].slice(0, 3).map((part) => part || '0').join(':');
}

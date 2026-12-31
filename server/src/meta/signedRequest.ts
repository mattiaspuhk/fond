/**
 * Who Meta's data deletion callback is about. Rules from Meta's "Data Deletion Request Callback", read 30 December
 * 2026: signed_request is "<signature>.<payload>", both base64url, and the signature is over the encoded payload.
 */
import { verifySignature } from './signature.ts';

/** Null when Meta didn't sign it, or it doesn't say who. */
export function readSignedRequest(signedRequest: string, secrets: string[]): { userId: string } | null {
  const [signature, payload, ...more] = signedRequest.split('.');
  if (!signature || !payload || more.length) return null;
  const header = `sha256=${Buffer.from(signature, 'base64url').toString('hex')}`;
  if (!secrets.some((secret) => verifySignature(Buffer.from(payload), header, secret))) return null;
  try {
    const { algorithm, user_id } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { algorithm?: unknown; user_id?: unknown };
    if (algorithm !== 'HMAC-SHA256' || (typeof user_id !== 'string' && typeof user_id !== 'number') || user_id === '') return null;
    return { userId: String(user_id) };
  } catch {
    return null;
  }
}

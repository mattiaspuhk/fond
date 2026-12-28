import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Constant-time string comparison (hashes first, so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** A secret to hand to someone. Keep only its hash. Letters and digits, so it survives in a link. */
export const newToken = (bytes: number): string => randomBytes(bytes).toString('hex');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

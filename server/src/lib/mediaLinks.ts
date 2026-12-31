/** Meta's signed links to media files, as a webhook sends them. They expire, and never point at a page. */
import { parsedAddress } from './address.ts';

/** Meta's servers for signed media files. */
export const isMediaHost = (host: string): boolean => /(^|\.)(fbsbx\.com|fbcdn\.net|cdninstagram\.com)$/.test(host.toLowerCase());

/** The media ID inside a signed link such as lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=... */
export function assetIdFrom(raw: string): string | null {
  const u = parsedAddress(raw);
  if (u?.hostname.toLowerCase() !== 'lookaside.fbsbx.com') return null;
  const id = u.searchParams.get('asset_id');
  return id && /^\d+$/.test(id) ? id : null;
}

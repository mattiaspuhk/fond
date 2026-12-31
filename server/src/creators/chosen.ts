import type { loadCreatorsConfig } from '../lib/config.ts';
import { metaInstagram } from './meta.ts';
import { standInInstagram } from './standIn.ts';
import type { CreatorAccess } from './sync.ts';

/** The real Instagram or the made-up one, as FOND_CREATORS says. */
export function instagramFor(config: ReturnType<typeof loadCreatorsConfig>): (CreatorAccess & { isStandIn: boolean }) | null {
  if (!config) return null;
  const isStandIn = config.mode === 'stand-in';
  return { isStandIn, instagram: isStandIn ? standInInstagram() : metaInstagram(config), encryptionKey: config.encryptionKey };
}

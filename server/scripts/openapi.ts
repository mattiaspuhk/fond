import { writeFileSync } from 'node:fs';
import { createApp, openApiDocument } from '../src/app.ts';
import type { Db } from '../src/db/client.ts';

const noStore = {
  insertWebhookEvent: async () => '',
  insertShareEvent: async () => '',
};
// Only the list of routes is read, so none of this is ever used.
const iphoneApp = { db: {} as Db, checkSignIn: async () => ({ sub: '', refreshToken: '' }), encryptionKey: Buffer.alloc(32), teamId: 'x', bundleId: 'x' };
const app = createApp({ store: noStore, metaAppSecret: 'x', metaVerifyToken: 'x', shareCaptureToken: 'x', gitCommit: 'x', iphoneApp });
writeFileSync(new URL('../openapi.json', import.meta.url), JSON.stringify(openApiDocument(app), null, 2) + '\n');
console.log('Wrote server/openapi.json');

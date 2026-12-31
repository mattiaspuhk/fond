import { writeFileSync } from 'node:fs';
import { createApp, openApiDocument } from '../src/app.ts';
import type { Db } from '../src/db/client.ts';

const noStore = {
  check: async () => {},
  insertWebhookEvent: async () => '',
  insertShareEvent: async () => '',
};
// Only the list of routes is read, so none of this is ever used.
const iphoneApp = { db: {} as Db, queue: { extractPost: async () => {}, runImport: async () => {} }, checkSignIn: async () => ({ sub: '', refreshToken: '' }), disconnectApple: async () => {}, encryptionKey: Buffer.alloc(32), teamId: 'x', bundleId: 'x' };
const app = createApp({ store: noStore, metaAppSecret: 'x', metaVerifyToken: 'x', shareCaptureToken: 'x', gitCommit: 'x', iphoneApp });
// The app's client is generated from the second one.
for (const file of ['../openapi.json', '../../ios/FondKit/Sources/FondKit/openapi.json']) writeFileSync(new URL(file, import.meta.url), JSON.stringify(openApiDocument(app), null, 2) + '\n');
console.log('Wrote openapi.json for the server and for the app');

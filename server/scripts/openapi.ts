import { writeFileSync } from 'node:fs';
import { createApp, openApiDocument } from '../src/app.ts';

const noStore = {
  insertWebhookEvent: async () => '',
  insertShareEvent: async () => '',
};
const app = createApp({ store: noStore, metaAppSecret: 'x', metaVerifyToken: 'x', shareCaptureToken: 'x', gitCommit: 'x' });
writeFileSync(new URL('../openapi.json', import.meta.url), JSON.stringify(openApiDocument(app), null, 2) + '\n');
console.log('Wrote server/openapi.json');

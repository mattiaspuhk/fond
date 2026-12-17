/**
 * pnpm replay:fake [base URL]
 *
 * Posts the FAKE fixtures to a running server (default http://localhost:3000), signing the
 * Meta ones with your local META_APP_SECRET and sending the share ones with SHARE_CAPTURE_TOKEN.
 * For local testing only. Never point this at production: it would mix fake rows with real ones.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../src/lib/config.ts';
import { signBody } from '../src/meta/signature.ts';

const base = process.argv[2] ?? 'http://localhost:3000';
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) {
  throw new Error('replay:fake only posts to localhost, so fake rows never reach production.');
}
const dir = new URL('../fixtures/fake/', import.meta.url).pathname;
const secret = env.required('META_APP_SECRET');
const token = env.required('SHARE_CAPTURE_TOKEN');

for (const f of readdirSync(join(dir, 'meta')).sort()) {
  const body = readFileSync(join(dir, 'meta', f), 'utf8');
  const res = await fetch(`${base}/webhooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, secret) }, body });
  console.log(`meta/${f}: ${res.status}`);
}
for (const f of readdirSync(join(dir, 'share')).sort()) {
  const body = readFileSync(join(dir, 'share', f), 'utf8');
  const res = await fetch(`${base}/capture/share`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body });
  console.log(`share/${f}: ${res.status}`);
}

/**
 * pnpm meta:subscribe
 *
 * Meta's webhook setup asks each Instagram professional account to subscribe the app to
 * the `messages` field. This does that through the official Graph API, then lists the
 * subscription. It follows "API setup with Unified login", the only setup new apps get:
 * graph.facebook.com with the account ID and a system-user token.
 *
 * Needs META_ACCESS_TOKEN and META_INSTAGRAM_ACCOUNT_ID (both from the Meta dashboard)
 * in server/.env. Never paste the token into a chat or commit it.
 */
import { env } from '../src/lib/config.ts';
import { policyFetch } from '../src/lib/fetchPolicy.ts';

const token = env.required('META_ACCESS_TOKEN');
const account = env.required('META_INSTAGRAM_ACCOUNT_ID');
const version = env.optional('META_GRAPH_VERSION') ?? 'v27.0';
const host = 'graph.facebook.com';
const api = async (path: string, method: 'GET' | 'POST', params: Record<string, string> = {}) => {
  const r = await policyFetch(
    `https://${host}/${version}/${path}?${new URLSearchParams(params)}`,
    { method, headers: { authorization: `Bearer ${token}` } },
    { kind: 'api', allowedHosts: [host] },
  );
  const body: unknown = await r.json().catch(() => null);
  if (!r.ok) process.exitCode = 1;
  return `${r.status} ${JSON.stringify(body)}`;
};

console.log('Account:', await api(account, 'GET', { fields: 'id,username' }));
console.log('Subscribe to messages:', await api(`${account}/subscribed_apps`, 'POST', { subscribed_fields: 'messages' }));
console.log('Current subscriptions:', await api(`${account}/subscribed_apps`, 'GET'));

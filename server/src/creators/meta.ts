/**
 * A creator's Instagram, through Meta's official API with "Unified Login", the kind of login Fond's Meta app has. Read
 * in Meta's docs on 30 December 2026: "Get started" and "Authentication" under Unified Login, "Facebook Login for
 * Business", IG Media and IG Comment. The specs name Instagram's own login (instagram_business_basic), but new apps
 * can't set that up any more, and the docs say it doesn't return captions.
 *
 * Nothing here has been tried against Meta: other people's accounts need its app review. What the docs leave open is
 * marked "not documented".
 */
import { createHmac } from 'node:crypto';
import { policyFetch } from '../lib/fetchPolicy.ts';
import { TokenRefused, type Account, type Instagram, type Media } from './instagram.ts';

const HOST = 'graph.facebook.com';
const DAY = 86_400_000;
/** Newest first, so an old post may not be found. Asking for all of someone's posts would take too many calls. */
const MAX_MEDIA = 1000;
const PAGE = 50;
/** They come newest first, so under a post with more, an early comment of the creator is missed. */
const MAX_COMMENT_PAGES = 10;

export interface MetaApp {
  appId: string;
  appSecret: string;
  /** The login configuration in Meta's dashboard. It holds the permissions and whether tokens run out. */
  configId: string;
  /** Such as v27.0. */
  graphVersion: string;
}

interface Listed<T> { data?: T[]; paging?: { cursors?: { after?: string }; next?: string } }
interface Comment { text?: string; username?: string; from?: { username?: string }; replies?: Listed<Comment> }

export function metaInstagram({ appId, appSecret, configId, graphVersion }: MetaApp): Instagram {
  async function ask<T>(method: 'GET' | 'POST', path: string, params: Record<string, string>, token?: string): Promise<T> {
    const proof = token && { appsecret_proof: createHmac('sha256', appSecret).update(token).digest('hex') };
    const response = await policyFetch(`https://${HOST}/${graphVersion}/${path}?${new URLSearchParams({ ...params, ...proof })}`, {
      method, ...(token && { headers: { authorization: `Bearer ${token}` } }), signal: AbortSignal.timeout(15_000),
    }, { kind: 'api', allowedHosts: [HOST] });
    const body = (await response.json().catch(() => null)) as (T & { error?: { code?: number } }) | null;
    const code = body?.error?.code;
    if (code === 190) throw new TokenRefused('Meta error 190');
    // Not Meta's own text, which could repeat a token or a caption.
    if (!response.ok || !body || code !== undefined) throw new Error(`Meta answered ${response.status} (error ${code ?? 'without a code'})`);
    return body;
  }

  async function* pages<T>(path: string, params: Record<string, string>, token: string): AsyncGenerator<T[]> {
    for (let after: string | undefined; ;) {
      const { data = [], paging } = await ask<Listed<T>>('GET', path, { ...params, ...(after && { after }) }, token);
      yield data;
      after = paging?.cursors?.after;
      if (!paging?.next || !after) return;
    }
  }

  async function accounts(token: string): Promise<Account[]> {
    const { data = [] } = await ask<Listed<Account>>('GET', 'me/assigned_instagram_accounts', { fields: 'id,username' }, token);
    return data;
  }

  return {
    signInUrl: ({ redirectUri, state }) =>
      `https://www.facebook.com/${graphVersion}/dialog/oauth?${new URLSearchParams({ client_id: appId, config_id: configId, redirect_uri: redirectUri, response_type: 'code', state })}`,

    async signIn(code, redirectUri) {
      const now = Date.now();
      // Meta's pages don't agree on whether redirect_uri belongs here. The general one says it must be the same as before.
      const { access_token: token, expires_in } = await ask<{ access_token?: string; expires_in?: number }>('GET', 'oauth/access_token', { client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code });
      if (!token) throw new Error('Meta gave no token');
      const { id } = await ask<{ id?: string }>('GET', 'me', { fields: 'id' }, token);
      return { token, expiresAt: expires_in ? new Date(now + expires_in * 1000) : null, metaUserId: id ?? null, accounts: await accounts(token) };
    },

    // Only for a configuration whose tokens run out. It then also needs the permission business_management. The docs call
    // this making a new token; whether the old one goes on working is not documented.
    async renew(token) {
      const now = Date.now();
      const { client_business_id } = await ask<{ client_business_id?: string }>('GET', 'me', { fields: 'client_business_id' }, token);
      if (!client_business_id) throw new Error("Meta didn't say which business the token is for");
      const { access_token } = await ask<{ access_token?: string }>('POST', `${encodeURIComponent(client_business_id)}/system_user_access_tokens`, { set_token_expires_in_60_days: 'true' }, token);
      if (!access_token) throw new Error('Meta gave no token');
      return { token: access_token, expiresAt: new Date(now + 60 * DAY) };
    },

    accounts,

    async *media(token, accountId) {
      let seen = 0;
      for await (const page of pages<{ id: string; caption?: string; permalink?: string; timestamp: string }>(`${encodeURIComponent(accountId)}/media`, { fields: 'id,caption,permalink,timestamp', limit: String(PAGE) }, token)) {
        yield page.flatMap(({ id, caption, permalink, timestamp }): Media[] => (permalink ? [{ id, caption: caption?.trim() || null, url: permalink, postedAt: new Date(timestamp) }] : []));
        if ((seen += page.length) >= MAX_MEDIA) return;
      }
    },

    async ownComments(token, mediaId, { username }) {
      const mine: string[] = [];
      const isMine = (c: Comment) => (c.from?.username ?? c.username)?.toLowerCase() === username.toLowerCase();
      let left = MAX_COMMENT_PAGES;
      for await (const page of pages<Comment>(`${encodeURIComponent(mediaId)}/comments`, { fields: 'text,username,from,replies{text,username,from}', limit: String(PAGE) }, token)) {
        for (const comment of page) mine.push(...[comment, ...(comment.replies?.data ?? [])].filter(isMine).flatMap((c) => c.text?.trim() || []));
        if (--left === 0) break;
      }
      return mine;
    },
  };
}

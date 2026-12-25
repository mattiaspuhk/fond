import { policyFetch } from '../lib/fetchPolicy.ts';
import type { Sender } from './sendMessage.ts';

const HOST = 'graph.facebook.com';

/** The @name of someone who wrote to Fond. Null when Meta doesn't say. */
export async function usernameOf({ accessToken, graphVersion }: Sender, senderId: string): Promise<string | null> {
  try {
    const response = await policyFetch(`https://${HOST}/${graphVersion}/${encodeURIComponent(senderId)}?fields=username`, {
      method: 'GET', headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000),
    }, { kind: 'api', allowedHosts: [HOST] });
    const { username } = (await response.json()) as { username?: unknown };
    return typeof username === 'string' && username ? username : null;
  } catch {
    return null;
  }
}

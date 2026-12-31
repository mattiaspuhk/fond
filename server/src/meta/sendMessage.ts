/**
 * Sends a text message from the Fond account, through Meta's official API.
 *
 * Meta documents this call for Instagram Login (graph.instagram.com). Fond uses Unified login, whose own page on
 * messages was empty on 22 December 2026, so the address below follows the rule for its other calls:
 * graph.facebook.com with the account ID. Meta accepted a real message there on 28 December 2026, sent after a save to
 * the shared collection.
 */
import { policyFetch } from '../lib/fetchPolicy.ts';

const HOST = 'graph.facebook.com';
const TIMEOUT_MS = 15_000;

/** Meta counts bytes, not characters. An emoji is four or more. */
export const MAX_TEXT_BYTES = 1000;
export const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

export interface Sender {
  accessToken: string;
  /** The Fond Instagram account's ID. */
  accountId: string;
  /** Such as v27.0. */
  graphVersion: string;
}

export type SendResult =
  | { outcome: 'sent'; messageId: string }
  /** Meta won't deliver this one, now or later. "rejected" means something is wrong on our side. */
  | { outcome: 'refused'; why: 'window_closed' | 'unreachable' | 'rejected'; error: string }
  /** Not sent. It can be tried again later. */
  | { outcome: 'try_again'; error: string }
  /** No clear answer, so it may have arrived. Never send it again: a missing reply is better than two. */
  | { outcome: 'unknown'; error: string };

export async function sendText({ accessToken, accountId, graphVersion }: Sender, recipientId: string, text: string): Promise<SendResult> {
  if (!text.trim() || byteLength(text) > MAX_TEXT_BYTES) throw new RangeError(`A message holds 1 to ${MAX_TEXT_BYTES} bytes, not ${byteLength(text)}`);

  let response: Response;
  try {
    response = await policyFetch(`https://${HOST}/${graphVersion}/${accountId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: { id: recipientId }, message: { text } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }, { kind: 'api', allowedHosts: [HOST] });
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code ?? '';
    if (NEVER_CONNECTED.has(code)) return { outcome: 'try_again', error: `No connection to Meta (${code})` };
    if (err instanceof TypeError || (err as Error).name === 'TimeoutError') return { outcome: 'unknown', error: `No answer from Meta (${code || (err as Error).name})` };
    throw err;
  }

  const body = (await response.json().catch(() => null)) as { message_id?: unknown; error?: MetaError } | null;
  if (response.ok && typeof body?.message_id === 'string') return { outcome: 'sent', messageId: body.message_id };
  if (!body?.error) return { outcome: 'unknown', error: `Meta answered ${response.status} without a message ID or an error` };
  return readError(body.error, response.status);
}

const NEVER_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

interface MetaError { code?: number; error_subcode?: number; is_transient?: boolean }

// From Meta's list of error codes for sending messages, checked 22 December 2026.
const WINDOW_CLOSED = new Set(['10/2534022', '10/2018278']);
const UNREACHABLE = new Set(['10/2018108', '200/1545041']);
/** Unknown error, temporary failure, too many requests (4 and 613), and a token that needs renewing (190). */
const TRY_AGAIN = new Set([1, 2, 4, 190, 613]);

function readError({ code = 0, error_subcode, is_transient }: MetaError, status: number): SendResult {
  const id = error_subcode ? `${code}/${error_subcode}` : String(code);
  const error = `Meta error ${id} (HTTP ${status})`; // not Meta's own text, which could repeat ours
  if (WINDOW_CLOSED.has(id)) return { outcome: 'refused', why: 'window_closed', error };
  if (code === 551 || UNREACHABLE.has(id)) return { outcome: 'refused', why: 'unreachable', error };
  if (is_transient || status === 429 || TRY_AGAIN.has(code)) return { outcome: 'try_again', error };
  return { outcome: 'refused', why: 'rejected', error };
}

/**
 * Which AI agent is asking to be let in. An agent says who it is with an https address, where a small document gives
 * its name and the addresses it may be sent back to (OAuth Client ID Metadata Documents, the way that the MCP
 * specification of 28 July 2026 asks for). Whoever owns the address wrote it, so the name in it is only a claim.
 */
import { z } from 'zod';
import { checkFetch, FetchBlockedError, userAgent } from '../lib/fetchPolicy.ts';
import { limiter } from '../lib/limiter.ts';
import { get, NoPage, one, textOf, type Answer, type Get } from '../web/fetchPage.ts';

const TIMEOUT_MS = 5_000;
const MAX_BYTES = 64 * 1024;
const KEEP_SECONDS = 3600;
/** Also when it allows less. One sign-in needs the document up to four times, and many people can share an address. */
const KEEP_AT_LEAST_SECONDS = 60;
const KEEP_AT_MOST_SECONDS = 86_400;
const MAX_KEPT = 200;
/**
 * Anyone can make us ask for a document, so there are limits. The one for each address keeps a stranger from using up
 * the one for everybody. Whole offices and phone networks share an address, but agents we remember don't count.
 */
const A_MINUTE_FOR_AN_ADDRESS = 20;
const A_MINUTE_FOR_ALL = 300;

export interface AgentClient {
  /** The address of its document. */
  id: string;
  /** Its own claim, safe to show as text. */
  name: string;
  redirectUris: string[];
}

/** We can't tell who is asking. Its message says why, for whoever makes the agent, and never repeats what the document says. */
export class UnknownClient extends Error {}

/** Nothing is wrong with this one. It only has to wait. */
export class TooManyClients extends Error {}

/** from: the address that the request came from. */
export type FindClient = (id: string, from: string) => Promise<AgentClient>;

/**
 * Remembers the documents it has read for as long as they allow, but at least a minute and at most a day. Never
 * remembers a failure. Made-up agents can't push out one that somebody has let in, or use up its turn.
 */
export function clientFinder(isLetIn: (id: string) => Promise<boolean>, ask: Get = get): FindClient {
  const kept = new Map<string, { client: AgentClient; until: number; letIn: boolean }>();
  const [tooManyFrom, tooManyInAll] = [limiter(A_MINUTE_FOR_AN_ADDRESS), limiter(A_MINUTE_FOR_ALL)];
  return async (id, from) => {
    const known = kept.get(id);
    if (known && known.until > Date.now()) return known.client;
    kept.delete(id);
    if (!isClientId(id)) throw new UnknownClient('client_id has to be the https address of a client metadata document');
    const letIn = await isLetIn(id);
    if (letIn ? tooManyFrom(`${from} ${id}`) : tooManyFrom(from) || tooManyInAll('all')) throw new TooManyClients();
    const { client, seconds } = await read(ask, id);
    if (kept.size >= MAX_KEPT) kept.delete(([...kept].find(([, one]) => !one.letIn) ?? [...kept][0]!)[0]);
    kept.set(id, { client, until: Date.now() + seconds * 1000, letIn });
    return client;
  };
}

/** Written the one way a browser would write it, so that two spellings can't pass for each other. */
function isClientId(id: string): boolean {
  if (id.length > 500 || !URL.canParse(id)) return false;
  const url = new URL(id);
  return url.href === id && url.pathname !== '/' && !id.includes('#') && checkFetch(id, 'GET', { kind: 'client-metadata' }).allowed;
}

async function read(ask: Get, id: string): Promise<{ client: AgentClient; seconds: number }> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let answer: Answer | undefined;
  try {
    answer = await ask(id, { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': userAgent() }, signal);
    // A redirect counts as a failure too: the specification forbids following one, and it could lead anywhere.
    if (answer.status !== 200) throw new UnknownClient(`the client metadata document answered ${answer.status}`);
    if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(one(answer.headers['content-type']))) throw new UnknownClient('the client metadata document is not JSON');
    return { client: clientFrom(id, await textOf(answer, MAX_BYTES)), seconds: secondsToKeep(one(answer.headers['cache-control'])) };
  } catch (err) {
    if (err instanceof UnknownClient) throw err;
    if (err instanceof NoPage) throw new UnknownClient(`the client metadata document could not be read: ${err.message}`);
    if (err instanceof FetchBlockedError) throw new UnknownClient('the client metadata document is not at a public address');
    throw new UnknownClient(signal.aborted ? 'the client metadata document took too long' : 'the client metadata document could not be read');
  } finally {
    answer?.body.on('error', () => {}).destroy();
  }
}

const Document = z.object({
  client_id: z.string(),
  client_name: z.string().min(1),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(50),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  client_secret: z.undefined().optional(),
});

function clientFrom(id: string, text: string): AgentClient {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new UnknownClient('the client metadata document is not JSON');
  }
  const { data } = Document.safeParse(json);
  if (!data) throw new UnknownClient('the client metadata document needs a client_id, client_name and redirect_uris, and no client_secret');
  if (data.client_id !== id) throw new UnknownClient('the client metadata document is for another client_id');
  // We can't check a signature or a secret. Letting in a client that promises one would hide that nobody looked.
  const methods = data.token_endpoint_auth_methods_supported ?? [data.token_endpoint_auth_method ?? 'none'];
  if (!methods.includes('none')) throw new UnknownClient('only clients with token_endpoint_auth_method none are supported');
  const redirectUris = data.redirect_uris.filter(mayBeReturnAddress);
  if (!redirectUris.length) throw new UnknownClient('redirect_uris have to be https, or http on localhost');
  return { id, name: nameFrom(data.client_name) || new URL(id).hostname, redirectUris };
}

/** One line of plain text, without the invisible signs that turn text around or hide in it. */
const nameFrom = (claimed: string): string => [...claimed.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, 60).join('').trim();

const secondsToKeep = (cacheControl: string): number => {
  if (/\bno-(?:store|cache)\b/i.test(cacheControl)) return KEEP_AT_LEAST_SECONDS;
  const [, seconds] = /\bmax-age=(\d+)/i.exec(cacheControl) ?? [];
  return Math.max(KEEP_AT_LEAST_SECONDS, Math.min(seconds === undefined ? KEEP_SECONDS : Number(seconds), KEEP_AT_MOST_SECONDS));
};

/** A program on the person's own computer, which listens there for the answer. */
const LOCAL = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?]|$)/;
export const isOnTheirComputer = (address: string): boolean => LOCAL.test(address);

function mayBeReturnAddress(address: string): boolean {
  if (!URL.canParse(address) || address.includes('#')) return false;
  const { protocol, username, password } = new URL(address);
  return !username && !password && (protocol === 'https:' || isOnTheirComputer(address));
}

/**
 * Whether the agent may be sent back to this address. It has to be one from its document, letter by letter. Only the
 * port may differ, and only on the person's own computer, where a program takes whichever is free (RFC 8252, 7.3).
 */
export function mayReturnTo({ redirectUris }: AgentClient, address: string): boolean {
  if (!mayBeReturnAddress(address)) return false;
  const withoutPort = (uri: string) => uri.replace(LOCAL, (start) => start.replace(/:\d+$/, ''));
  return redirectUris.some((uri) => withoutPort(uri) === withoutPort(address));
}

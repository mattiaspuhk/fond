import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate as runMigrations } from 'drizzle-orm/pglite/migrator';
import { fromPglite } from 'pg-boss';
import * as schema from '../src/db/schema.ts';
import { migrationsFolder, type Db } from '../src/db/client.ts';
import { drizzleStore } from '../src/db/store.ts';
import { createApp, type AppDeps } from '../src/app.ts';
import type { CheckSignIn } from '../src/accounts/apple.ts';
import type { AppApiDeps } from '../src/http/appApi.ts';
import { creatorQueue, startCreatorWorkers, type CreatorQueue } from '../src/creators/jobs.ts';
import type { Instagram } from '../src/creators/instagram.ts';
import { placeholderExtractor, type Extractor } from '../src/jobs/extractPost.ts';
import { createBoss, ensureQueues, jobQueue, type JobQueue } from '../src/jobs/queue.ts';
import { noReplies, type Replies } from '../src/jobs/sendReply.ts';
import type { Limits } from '../src/jobs/spending.ts';
import { startWorkers } from '../src/jobs/workers.ts';
import { signBody } from '../src/meta/signature.ts';
import { allowAgent, swapCode, type AgentTokens } from '../src/oauth/connections.ts';
import type { ClaimedDetails } from '../src/pipeline/details.ts';
import type { ClaimedPlace } from '../src/pipeline/places.ts';
import type { ClaimedRecipe } from '../src/pipeline/recipes.ts';

export const TEST_SECRET = 'test-app-secret-not-real';
export const TEST_VERIFY = 'test-verify-token';
export const TEST_SHARE_TOKEN = 'test-share-token';
export const TEST_KEY = Buffer.alloc(32, 7);

/** A database with the real migrations applied, made once per test file. A copy starts six times as fast as a new one. */
let migrated: Promise<Blob> | undefined;
async function migrate(): Promise<Blob> {
  const client = new PGlite();
  await runMigrations(drizzle(client), { migrationsFolder });
  const copy = await client.dumpDataDir('none');
  await client.close();
  return copy;
}

/** An in-memory Postgres (PGlite) with the real migrations applied, and the app wired to it. */
export async function testApp(options: { enqueueWebhook?: (id: string) => Promise<void>; checkSignIn?: CheckSignIn; disconnectApple?: (refreshToken: string) => Promise<void> } & Pick<AppDeps, 'publicUrl' | 'appleOnTheWeb' | 'findClient' | 'creators'> & { queue?: AppApiDeps['queue']; yourSender?: string } = {}) {
  const client = new PGlite({ loadDataDir: await (migrated ??= migrate()) });
  const db = drizzle(client, { schema });
  const app = createApp({
    store: drizzleStore(db as unknown as Db),
    enqueueWebhook: options.enqueueWebhook,
    metaAppSecret: TEST_SECRET,
    metaVerifyToken: TEST_VERIFY,
    shareCaptureToken: TEST_SHARE_TOKEN,
    gitCommit: 'testsha',
    agents: { db: db as unknown as Db },
    publicUrl: options.publicUrl,
    appleOnTheWeb: options.appleOnTheWeb,
    findClient: options.findClient,
    localPrototype: 'yourSender' in options ? { db: db as unknown as Db, yourSender: options.yourSender } : undefined,
    queue: options.queue,
    creators: options.creators,
    iphoneApp: options.checkSignIn && { db: db as unknown as Db, queue: options.queue ?? { extractPost: async () => {}, runImport: async () => {} }, checkSignIn: options.checkSignIn, disconnectApple: options.disconnectApple ?? (async () => {}), encryptionKey: TEST_KEY, teamId: 'FAKETEAM01', bundleId: 'example.fake.fond' },
  });
  return { app, client, db, close: () => client.close() };
}

/** testApp plus the real queue and workers. Nothing runs until drain(). */
export async function testServer(limits?: Limits, creators?: Instagram) {
  const extractor: Extractor = { ...placeholderExtractor };
  const replies: Replies = { ...noReplies };
  let enqueue = async (_id: string) => {};
  const access = creators && { instagram: creators, encryptionKey: TEST_KEY, isStandIn: false };
  // The queue needs the database that testApp makes.
  const queue = {} as JobQueue & CreatorQueue;
  const t = await testApp({ enqueueWebhook: (id) => enqueue(id), queue, creators: access && { ...access, queue }, publicUrl: creators && 'https://fond.example' });
  const boss = createBoss({ db: fromPglite(t.client), backend: 'pglite', supervise: false, schedule: false, registerInstance: false });
  await boss.start();
  await ensureQueues(boss);
  Object.assign(queue, jobQueue(boss), access && creatorQueue(boss));
  enqueue = queue.processWebhook;
  await startWorkers(boss, t.db as unknown as Db, extractor, replies, limits);
  await startCreatorWorkers(boss, t.db as unknown as Db, access ?? null);

  return {
    ...t,
    boss,
    queue,
    extractor,
    asDb: t.db as unknown as Db,
    setEnqueue: (fn: (id: string) => Promise<void>) => { enqueue = fn; },
    setExtractor: (run: Extractor['run'], version = extractor.version, videoSenders: readonly string[] = []) => { Object.assign(extractor, { run, version, videoSenders }); },
    setReplies: (next: Partial<Replies>) => { Object.assign(replies, next); },
    /** Posts a delivery to the real webhook route, signed like Meta's. */
    deliver: (payload: unknown) => {
      const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
      return t.app.request('/webhooks/meta', { method: 'POST', headers: { 'x-hub-signature-256': signBody(body, TEST_SECRET) }, body });
    },
    /** Runs every waiting job, and the jobs those add. */
    drain: () => boss.drain({ timeoutSeconds: 10 }),
    close: async () => {
      await boss.stop({ graceful: false });
      await t.close();
    },
  };
}

type ContentBlock = { type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } };
interface ClaudeRequest { model: string; system: string; messages: { content: string | ContentBlock[] }[]; output_config: { effort: string; format: { type: string; schema?: { properties?: object } } } }
type Reply = object | { stop: string; text: string } | { status: number; message: string } | 'hang';

/** What Claude says about a post that has nothing worth writing down. */
export const noDetails: ClaimedDetails = { line: null, about: null, tips: [] };

/**
 * Stands in for Claude's API under the real SDK. Gives these replies in order; a plain object is a normal answer.
 * The last step of every post, what's good to know, is apart: most tests aren't about it. It gets the replies in
 * `details` and then finds nothing.
 */
export function fakeClaude(...replies: Reply[]) {
  const requests: ClaudeRequest[] = [];
  const details: { replies: Reply[]; requests: ClaudeRequest[] } = { replies: [], requests: [] };
  const signals: AbortSignal[] = [];
  const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_FAKE', 'x-should-retry': 'false' } });
  const fetch = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = JSON.parse(String(init!.body)) as ClaudeRequest;
    const isDetails = 'tips' in (request.output_config?.format?.schema?.properties ?? {});
    (isDetails ? details.requests : requests).push(request);
    if (!isDetails) signals.push(init!.signal!);
    const [reply] = isDetails ? [details.replies.shift() ?? noDetails] as Reply[] : replies.splice(0, 1);
    if (!reply) throw new Error('Asked Claude more often than expected');
    if (reply === 'hang') return new Promise((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    if (typeof reply === 'object' && 'status' in reply) return json({ type: 'error', error: { type: 'invalid_request_error', message: reply.message } }, reply.status);
    const { stop, text } = typeof reply === 'object' && 'stop' in reply ? reply : { stop: 'end_turn', text: JSON.stringify(reply) };
    return json({ id: 'msg_FAKE', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'thinking', thinking: '', signature: 'FAKE' }, { type: 'text', text }], stop_reason: stop, stop_sequence: null, usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } });
  };
  return { fetch, requests, signals, details };
}

/** Everything Claude was told in a request, without the pictures. */
export const textOf = ({ messages }: ClaudeRequest): string =>
  messages.map(({ content }) => (typeof content === 'string' ? content : content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n'))).join('\n');
export const picturesIn = ({ messages }: ClaudeRequest): number =>
  messages.reduce((n, { content }) => n + (typeof content === 'string' ? 0 : content.filter((b) => b.type === 'image').length), 0);

export const foodPlace = { category: 'food_place', title: 'Bao', summary: 'Bao buns in Soho', tags: ['bao', 'london'], confidence: 'high' };

export const placeClaim = (over: Partial<ClaimedPlace> = {}): ClaimedPlace => ({
  name: 'Bao', source: 'creator', evidence: 'Bao, Soho', city: { value: 'London', source: 'estimated' },
  country: { value: 'United Kingdom', source: 'estimated' }, area_hint: { value: 'Soho', source: 'creator' }, ...over,
});

type ClaimedIngredient = ClaimedRecipe['ingredients'][number];
export const claimedAmount = (text: string, quantity: number | null, unit: string | null, evidence: string | null): NonNullable<ClaimedIngredient['amount']> =>
  ({ text, quantity, quantity_max: null, unit, source: 'creator', evidence });
export const claimedIngredient = (name: string, amount: ClaimedIngredient['amount']): ClaimedIngredient => ({ name, source: 'creator', part: null, amount, preparation: null, optional: false });
export const claimedRecipe = (over: Partial<ClaimedRecipe> = {}): ClaimedRecipe => ({ servings: null, total_minutes: null, ingredients: [], steps: [], ...over });

/** Every row of every table as text, the queue's too, to look for what a deletion left behind. */
export async function everyRow(query: (sql: string) => Promise<Record<string, unknown>[]>): Promise<string> {
  const tables = await query(`select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname not in ('pg_catalog', 'information_schema') order by 1`);
  const rows = await Promise.all(tables.map(async ({ name }) => (await query(`select t::text as row from ${name} t`)).map(({ row }) => `${name}: ${row}`)));
  return rows.flat().join('\n');
}

/** An AI agent that someone let in by signing in, as if they had said yes on the page. */
export async function connectAgent(db: Db, userId: string, clientName: string): Promise<AgentTokens> {
  const clientId = 'https://agent.fakecorp.com/client', verifier = 'FAKE-verifier';
  const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
  const code = await allowAgent(db, { userId, clientId, clientName, redirectUri: 'http://localhost/callback', resource: 'https://fond.test/mcp', codeChallenge });
  return (await swapCode(db, { code, clientId, verifier }))!;
}

/**
 * pnpm prototype
 *
 * Fond on this Mac: a database, the server and the worker, with made-up saves the first time. Run it as often as you
 * like, nothing is added twice. Ctrl-C stops what it started. No Instagram message is ever sent.
 *
 * Settings, all optional: FOND_PROTOTYPE_PORT (8801), FOND_PROTOTYPE_DATABASE (fond_prototype), and
 * FOND_DAILY_LIMIT_USD (2), the most that reading may cost in a day.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { unwatchFile, watchFile } from 'node:fs';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import { and, count, eq, inArray } from 'drizzle-orm';
import { letBackIn } from '../src/accounts/deletePerson.ts';
import { connect, runMigrations, type Db } from '../src/db/client.ts';
import { extractions, saves, users } from '../src/db/schema.ts';
import { DEMO_SENDER } from '../src/http/localPrototype.ts';
import { spentToday, tomorrow } from '../src/jobs/spending.ts';
import { env, loadLimits } from '../src/lib/config.ts';
import { policyFetch } from '../src/lib/fetchPolicy.ts';
import { signBody } from '../src/meta/signature.ts';
import { addDemoPerson, demoDelivery, missingDemoSaves } from '../src/prototype/demoSaves.ts';
import { address, command, createDatabase, port, prototypeDatabase, run, senderFile, serverFolder, startPostgres, Stop, stopPostgres, yourSender } from '../src/prototype/setup.ts';
import { missingModels } from '../src/video/models.ts';

const database = prototypeDatabase();
const secret = env.optional('META_APP_SECRET') ?? randomBytes(32).toString('hex');
let services: ChildProcess[] = [];
let startedPostgres = false;
let isStopping = false;
let isPaused = false;
/** Made-up creators, at /creators. The real Instagram is never asked from here. */
const withCreators = env.optional('FOND_CREATORS') === 'stand-in';

/** What the worker logs for each post that has to wait. sayPaused says once what it means. */
const PAUSED = /^\[limit\]|^\[error\] Over today's spending limit/;

await run(async () => {
  // The program groups of the server and the worker don't get the Ctrl-C themselves, so that they stop in order.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stop(0));
  const limit = dailyLimit();
  await checkPort();
  await checkClaude();
  startedPostgres = await startPostgres(database);
  await createDatabase(database);
  await runMigrations(database.toString());
  await startServices(limit);
  // pnpm prototype:pull writes this file once the user has picked who they are.
  watchFile(senderFile, { interval: 1000 }, (now, before) => {
    if (now.mtimeMs === before.mtimeMs || isStopping) return;
    console.log('You picked whose saves are yours. Starting again with those...');
    void run(async () => { await stopServices(); await startServices(limit); console.log('Ready.'); }, stop);
  });
  const { db, close } = connect(database.toString());
  let spent = 0;
  try {
    await fill(db);
    spent = await spentToday(db);
  } finally {
    await close();
  }
  if (!isStopping) console.log(`
Fond is running on this Mac. Leave this window open, and use a second one in the same folder:

  To see it:                    ${command('prototype:app')}
                                Then tap "Use Fond on this Mac" in the app.
  To bring in your own saves:   ${command('prototype:pull --watch')}
                                Then save a reel on Instagram. It shows up on the board by itself, about a minute later.
  To let your agent read them:  Settings > Connect your agent, in the app. Your agent opens a page that asks which saves.
${withCreators ? `  To try it as a creator:       http://localhost:${port}/creators in a browser (made-up creators, not Instagram)\n` : ''}  To stop:                      Ctrl-C here

Reading saves may cost up to ${dollars(limit)} a day, and today it has cost ${dollars(spent)}. A video costs about 1 US cent.
At the limit, saves are still kept, and reading goes on the next day. The app and this window say so.
To change it: FOND_DAILY_LIMIT_USD=5 in server/.env, or in front of pnpm prototype.
`);
}, stop);

/** One person's saves are read here, so the limit for each person would only be a second one to run into. */
function dailyLimit(): number {
  try {
    return loadLimits().everyone;
  } catch (err) {
    throw new Stop((err as Error).message);
  }
}

function dollars(amount: number): string {
  return `$${amount.toFixed(amount > 0 && amount < 0.01 ? 3 : 2)}`;
}

function sayPaused(limit: number): void {
  if (isPaused) return;
  isPaused = true;
  const again = tomorrow().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  console.log(`\nReading is paused: today's limit of ${dollars(limit)} is reached. Every save is kept, and reading goes on at ${again} if this is running then,
or else the next time you start it. To go on now, press Ctrl-C and start again with more: FOND_DAILY_LIMIT_USD=${Math.max(5, Math.ceil(limit * 2))} pnpm prototype\n`);
  setTimeout(() => { isPaused = false; }, tomorrow().getTime() - Date.now()).unref();
}

async function checkPort(): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Stop('FOND_PROTOTYPE_PORT has to be a number from 1 to 65535.');
  const free = await new Promise<boolean>((resolve) => {
    const probe = createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
  if (!free) throw new Stop(`Something already uses port ${port}. If Fond is running in another window, use that one, or stop it there with Ctrl-C. Otherwise pick another port: FOND_PROTOTYPE_PORT=8811 pnpm prototype`);
}

/** Asking for the list of models is free. */
async function checkClaude(): Promise<void> {
  const key = env.optional('ANTHROPIC_API_KEY');
  if (!key) throw new Stop('The Claude key is missing. Put ANTHROPIC_API_KEY=... in server/.env. Keys are made at https://platform.claude.com/settings/keys');
  const answer = await policyFetch('https://api.anthropic.com/v1/models?limit=1', { method: 'GET', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000) }, { kind: 'api', allowedHosts: ['api.anthropic.com'] }).catch(() => null);
  if (answer?.status === 401 || answer?.status === 403) throw new Stop('Claude doesn\'t accept the key in ANTHROPIC_API_KEY (server/.env). Make a new one at https://platform.claude.com/settings/keys');
  if (!answer?.ok) console.warn('Claude can\'t be reached right now. What Fond has read before still shows, new saves wait.');
}

/** What to run before this Mac can read videos. Null when it can. */
function missingForVideos(): string | null {
  if (['ffmpeg', 'ffprobe'].some((program) => spawnSync(program, ['-version'], { stdio: 'ignore' }).error)) return 'brew install ffmpeg';
  return missingModels().length ? 'pnpm models' : null;
}

async function startServices(limit: number): Promise<void> {
  const you = yourSender() ?? '';
  const missing = you && missingForVideos();
  if (missing) console.warn(`\nYour own saves are videos, and this Mac can't read those yet. Run this once, then start again: ${missing}\n`);
  const settings = {
    ...process.env, DATABASE_URL: database.toString(), PORT: String(port), FOND_LOCAL_PROTOTYPE: 'on',
    META_APP_SECRET: secret, META_VERIFY_TOKEN: env.optional('META_VERIFY_TOKEN') ?? 'local', SHARE_CAPTURE_TOKEN: env.optional('SHARE_CAPTURE_TOKEN') ?? randomBytes(32).toString('hex'),
    FOND_DAILY_LIMIT_USD: String(limit), FOND_DAILY_LIMIT_PER_PERSON_USD: String(limit),
    // Not needed here, and .env may have them. An empty one counts as set, so .env can't bring it back.
    FOND_REPLY_SENDERS: '', META_ACCESS_TOKEN: '', PUBLIC_BASE_URL: '', SENTRY_DSN: '', FOND_CREATORS: withCreators ? 'stand-in' : '',
  };
  const start = (name: string, file: string, videoSenders: string) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings=ExperimentalWarning', file], { cwd: serverFolder, env: { ...settings, FOND_VIDEO_SENDERS: videoSenders }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const output of [child.stdout, child.stderr]) createInterface({ input: output }).on('line', (line) => {
      if (PAUSED.test(line)) sayPaused(limit);
      else console.log(`  ${name} | ${line}`);
    });
    child.once('exit', (code, signal) => {
      if (!services.includes(child)) return; // we stopped it
      console.error(`\nThe ${name} stopped by itself (${code ?? signal}). The lines above say why.\n`);
      void stop(1);
    });
    return child;
  };
  // The server only needs it to know whose saves are the user's. The worker won't start when it can't read their videos.
  services = [start('server', 'src/index.ts', you), start('worker', 'src/worker.ts', missing ? '' : you)];
  for (let tries = 0; tries < 60 && !isStopping; tries++) {
    if ((await fetch(`${address}/health`).catch(() => null))?.ok) return;
    await wait(500);
  }
  if (!isStopping) throw new Stop('The server doesn\'t answer. The lines above may say why.');
}

async function stopServices(): Promise<void> {
  const running = services.filter((child) => child.exitCode === null && child.signalCode === null);
  services = [];
  await Promise.all(running.map((child) => new Promise((resolve) => { child.once('exit', resolve); child.kill('SIGTERM'); })));
}

async function stop(code: number): Promise<void> {
  if (isStopping) return;
  isStopping = true;
  if (!services.length && !startedPostgres) process.exit(code); // it never got going
  console.log('\nStopping. What was being read is finished first, which can take 20 seconds...');
  unwatchFile(senderFile);
  await stopServices();
  if (startedPostgres) stopPostgres();
  console.log('Stopped. Your saves are kept for the next time.');
  process.exit(code);
}

/** Sends the demo saves that were never sent to the real webhook, and waits until the worker has read them. */
async function fill(db: Db): Promise<void> {
  if (await letBackIn(db, DEMO_SENDER)) console.log('You deleted the demo account. It starts again now, with all of its saves.');
  await addDemoPerson(db);
  const missing = await missingDemoSaves(db);
  if (!missing.length) return;
  console.log(`Adding made-up saves (${missing.length}), and reading them with Claude. All of them together cost about 2 US cents...`);
  for (const save of missing) {
    const body = JSON.stringify(demoDelivery(save));
    const answer = await fetch(`${address}/webhooks/meta`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(body, secret) }, body });
    if (!answer.ok) throw new Stop(`The server refused a made-up save (${answer.status}).`);
  }
  const read = async (status: ('done' | 'failed')[]) => (await db.select({ n: count() }).from(saves).innerJoin(users, eq(users.id, saves.userId))
    .innerJoin(extractions, and(eq(extractions.postId, saves.postId), inArray(extractions.status, status))).where(eq(users.igSenderId, DEMO_SENDER)))[0]!.n;
  const all = (await db.select({ n: count() }).from(saves).innerJoin(users, eq(users.id, saves.userId)).where(eq(users.igSenderId, DEMO_SENDER)))[0]!.n;
  const wanted = Math.max(all, missing.length);
  for (let tries = 0; tries < 120 && !isStopping && !isPaused; tries++) {
    if ((await read(['done', 'failed'])) >= wanted) break;
    await wait(1000);
  }
  if (isStopping) return;
  const [done, failed] = [await read(['done']), await read(['failed'])];
  console.log(done >= wanted ? 'All of them are read.' : failed ? `${done} are read. ${failed} couldn't be: the lines above say why.` : isPaused ? `${done} are read. The rest waits, because of the limit.` : `${done} are read so far. The rest follows by itself.`);
}

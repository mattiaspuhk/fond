/**
 * pnpm prototype:pull [--watch] [--who]
 *
 * Copies your own Instagram saves from Railway's database into the prototype on this Mac, where the worker reads them.
 * Railway's database is only read. Safe to run again: only what's new is copied.
 *   --watch  keeps looking, every 5 seconds, until Ctrl-C
 *   --who    asks again which sender you are
 * After you deleted your account on this Mac, running this brings everything back. One that was already watching then
 * only copies what you save after that.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { parse } from 'dotenv';
import { deletedAt, letBackIn } from '../src/accounts/deletePerson.ts';
import { connect, type Db } from '../src/db/client.ts';
import { createBoss, ensureQueues, jobQueue, type JobQueue } from '../src/jobs/queue.ts';
import { connectReadOnly, countSenders, errorCode, onceAwake, pullDeliveries, type Pulled } from '../src/prototype/pullDeliveries.ts';
import { address, answers, command, exists, keepYourSender, prototypeDatabase, run, serverFolder, Stop, yourSender } from '../src/prototype/setup.ts';

const EVERY_MS = 5000;

await run(async () => {
  const database = prototypeDatabase();
  if (!(await answers(database)) || !(await exists(database))) throw new Stop(`Start the prototype first, in another window: ${command('prototype')}`);
  if (!(await fetch(`${address}/health`).catch(() => null))?.ok) console.log(`Fond isn't running, so your saves are copied now and read once you start it with: ${command('prototype')}`);

  const source = connectReadOnly(sourceUrl());
  const target = connect(database.toString());
  const boss = createBoss({ connectionString: database.toString(), max: 2, supervise: false, schedule: false, instanceName: 'pull' });
  try {
    const sender = (!process.argv.includes('--who') && yourSender()) || (await pickSender(source.db));
    await boss.start({ attempts: 5 });
    await ensureQueues(boss);
    if (await letBackIn(target.db, sender)) console.log('You deleted your account on this Mac. Railway still has your saves, so they are copied and read again now.');
    await copy(source.db, target.db, jobQueue(boss), sender);
  } finally {
    await Promise.allSettled([source.close(), target.close(), boss.stop({ graceful: false })]);
  }
});

function sourceUrl(): string {
  const file = `${serverFolder}.env.railway`;
  const url = existsSync(file) ? parse(readFileSync(file)).DATABASE_PUBLIC_URL : undefined;
  if (!url || !URL.canParse(url)) throw new Stop('Put the address of Railway\'s database in server/.env.railway, as DATABASE_PUBLIC_URL=... It\'s in Railway: the project, then Postgres, then Variables.');
  return url;
}

/** Only the kind of error. The rest could quote the address, which holds the password, or a message. */
function reason(err: unknown): string {
  return errorCode(err) ?? 'no reason given';
}

function isWaking(): void {
  console.log('The database on Railway was asleep. Waiting until it is awake, up to a minute...');
}

async function pickSender(source: Db): Promise<string> {
  console.log('Looking who has saved something...');
  const senders = await onceAwake(() => countSenders(source), isWaking).catch((err: unknown) => { throw new Stop(`Railway's database can't be read (${reason(err)}). Check DATABASE_PUBLIC_URL in server/.env.railway, and that the database is running.`); });
  if (!senders.length) throw new Stop('Nobody has saved anything yet. Save a reel to the collection you share with Fond on Instagram, and run this again.');
  console.log(`\nWhich of these are you? Instagram only gives numbers.\n\n${senders.map(({ sender, saves }, i) => `  ${i + 1}.  ${sender}  ${saves === 1 ? '1 save' : `${saves} saves`}`).join('\n')}
\nNot sure? Press Enter to stop, save one more reel, and run this again: the count that went up is yours.
Pick only yourself. Fond reads the videos of this person's saves, for about 1 US cent each.\n`);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  // Without a terminal to answer in, the question would never end.
  const answer = await Promise.race([terminal.question('Number: '), new Promise<string>((resolve) => terminal.once('close', () => resolve('')))]);
  terminal.close();
  const picked = /^\d+$/.test(answer.trim()) ? senders[Number(answer.trim()) - 1] : undefined;
  if (!picked) throw new Stop('Nobody picked, so nothing was copied.');
  keepYourSender(picked.sender);
  return picked.sender;
}

async function copy(source: Db, target: Db, queue: JobQueue, sender: string): Promise<void> {
  const isWatching = process.argv.includes('--watch');
  if (isWatching) console.log('Looking for new saves every 5 seconds. Ctrl-C stops it.');
  let upTo: Date | null = null;
  let isLost = false;
  let isDeleted = false;
  for (let first = true; first || isWatching; first = false) {
    if (!first) await wait(EVERY_MS);
    try {
      if (!isDeleted && (isDeleted = (await deletedAt(target, sender)) !== null)) console.log('You deleted your account on this Mac. From now on only new saves are copied. To bring the others back, stop this and run it again.');
      const pulled: Pulled = await (first ? onceAwake(() => pullDeliveries(source, target, sender, upTo), isWaking) : pullDeliveries(source, target, sender, upTo));
      upTo = pulled.upTo;
      for (const id of pulled.eventIds) await queue.processWebhook(id);
      if (pulled.eventIds.length) console.log(`${new Date().toLocaleTimeString()}  ${pulled.saves} new ${pulled.saves === 1 ? 'save' : 'saves'} copied, from ${pulled.eventIds.length} ${pulled.eventIds.length === 1 ? 'message' : 'messages'}. They show up in the app by themselves.`);
      else if (first) console.log('Nothing new.');
      if (pulled.saves && first) console.log('Reading a video costs about 1 US cent. The window with pnpm prototype says how much a day may cost, and when that is reached.');
      if (isLost) console.log('Connected again.');
      isLost = false;
    } catch (err) {
      if (!isWatching) throw new Stop(`The copy didn't work (${reason(err)}). Nothing is lost: run it again.`);
      if (!isLost) console.log(`Can't look right now (${reason(err)}). Trying again every 5 seconds.`);
      isLost = true;
    }
  }
}

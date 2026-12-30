/** What the pnpm prototype commands share: where the prototype lives on this Mac, and whose saves are the user's. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import postgres from 'postgres';
import { env, isOnThisMac } from '../lib/config.ts';
import { describeError } from '../lib/errors.ts';

export const serverFolder = fileURLToPath(new URL('../..', import.meta.url));
/** The app looks here too, unless FOND_LOCAL_SERVER says otherwise. See LocalServer.swift. */
export const DEFAULT_PORT = 8801;
export const port = Number(env.optional('FOND_PROTOTYPE_PORT') ?? DEFAULT_PORT);
export const address = `http://localhost:${port}`;

/** "pnpm prototype:app", with the port and the database in front when they aren't the usual ones, so that it works when pasted. */
export function command(name: 'prototype' | `prototype:${'app' | 'pull --watch'}`): string {
  const own = ['FOND_PROTOTYPE_PORT', 'FOND_PROTOTYPE_DATABASE'].flatMap((key) => { const value = env.optional(key); return value ? [`${key}=${value}`] : []; });
  return [...own, 'pnpm', name].join(' ');
}

/** Something the user can fix. Its message is all they see. */
export class Stop extends Error {}

/** Runs a command. Never prints a failed query, which could hold a message or a sender ID. */
export async function run(command: () => Promise<void>, exit: (code: number) => unknown = process.exit): Promise<void> {
  try {
    await command();
  } catch (err) {
    console.error(`\n${err instanceof Stop ? err.message : `Something went wrong: ${describeError(err)}`}\n`);
    await exit(1);
  }
}

/** On the same Postgres as DATABASE_URL, or the one in docker-compose.yml, in a database of its own. */
export function prototypeDatabase(): URL {
  const own = env.optional('DATABASE_URL');
  const url = new URL(own && isOnThisMac(own) ? own : 'postgres://fond:fond@localhost:5433');
  url.pathname = `/${env.optional('FOND_PROTOTYPE_DATABASE') ?? 'fond_prototype'}`;
  return url;
}

async function ask<T>(url: URL, question: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(url.toString(), { max: 1, connect_timeout: 3, onnotice: () => {} });
  try {
    return await question(sql);
  } finally {
    await sql.end({ timeout: 1 });
  }
}
const nameOf = (url: URL): string => url.pathname.slice(1);
const maintenance = (url: URL): URL => Object.assign(new URL(url), { pathname: '/postgres' });

export const answers = (url: URL): Promise<boolean> => ask(maintenance(url), (sql) => sql`select 1`).then(() => true, () => false);
export const exists = (url: URL): Promise<boolean> => ask(maintenance(url), async (sql) => (await sql`select 1 from pg_database where datname = ${nameOf(url)}`).length > 0);

/** Starts the Postgres in docker-compose.yml when nothing answers. True when it did. */
export async function startPostgres(url: URL): Promise<boolean> {
  if (await answers(url)) return false;
  const docker = (...args: string[]) => spawnSync('docker', args, { cwd: serverFolder, stdio: 'ignore' });
  const found = docker('info');
  if (found.error) throw new Stop('Docker is missing. Install Docker Desktop (https://www.docker.com/products/docker-desktop), open it, and run this again.');
  if (found.status !== 0) throw new Stop('Docker isn\'t running. Open Docker Desktop, wait until it says it\'s running, and run this again.');
  console.log('Starting the database...');
  if (docker('compose', 'up', '-d').status !== 0) throw new Stop('The database didn\'t start. Run "docker compose up" in server/ to see why.');
  for (let tries = 0; tries < 30; tries++) {
    if (await answers(url)) return true;
    await wait(1000);
  }
  throw new Stop('The database started but doesn\'t answer. Run "docker compose logs" in server/ to see why.');
}

export const stopPostgres = (): void => { spawnSync('docker', ['compose', 'stop'], { cwd: serverFolder, stdio: 'ignore' }); };

export async function createDatabase(url: URL): Promise<void> {
  if (!(await exists(url))) await ask(maintenance(url), (sql) => sql`create database ${sql(nameOf(url))}`);
}

// Git and Railway ignore every .env.* file.
export const senderFile = `${serverFolder}.env.prototype`;

/** The user's own Instagram sender ID, picked in pnpm prototype:pull. */
export const yourSender = (): string | undefined => (existsSync(senderFile) ? parse(readFileSync(senderFile)).YOUR_SENDER || undefined : undefined);

export const keepYourSender = (sender: string): void =>
  writeFileSync(senderFile, `# Your own Instagram sender ID, from pnpm prototype:pull. Fond reads the videos of this person's saves, so never put\n# anyone else's here. Delete the file to pick again.\nYOUR_SENDER=${sender}\n`, { mode: 0o600 });

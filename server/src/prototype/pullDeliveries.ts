/**
 * Copies one person's Instagram deliveries from the deployed server's database into the one on this Mac (pnpm
 * prototype:pull). They are private messages: only what the worker reads is asked for, and nothing in them is ever
 * printed. The source is only read, in a read-only transaction.
 */
import { setTimeout as wait } from 'node:timers/promises';
import { and, eq, gt, notInArray, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { deletedAt } from '../accounts/deletePerson.ts';
import type { Db } from '../db/client.ts';
import * as schema from '../db/schema.ts';
import { webhookEvents } from '../db/schema.ts';
import { readMessages } from '../instagram/messages.ts';
import { isOnThisMac } from '../lib/config.ts';

/** Encrypted, and unable to write. Railway signs its own certificate, so whose server it is can't be checked. */
export function connectReadOnly(url: string): { db: Db; close(): Promise<void> } {
  const client = postgres(url, {
    max: 1, connect_timeout: 15, onnotice: () => {}, ssl: isOnThisMac(url) ? false : 'require', // a test database here has no certificate
    connection: { application_name: 'fond-prototype-pull', default_transaction_read_only: true },
  });
  return { db: drizzle(client, { schema }) as unknown as Db, close: () => client.end({ timeout: 5 }) };
}

/** What a connection answers while the database behind it is starting. 57P03 is Postgres itself, almost ready. */
const STARTING = new Set(['ECONNRESET', 'ECONNREFUSED', 'CONNECTION_CLOSED', 'CONNECT_TIMEOUT', '57P03']);

export const errorCode = (err: unknown): string | undefined => {
  const { code, cause } = err as { code?: string; cause?: { code?: string } };
  return code ?? cause?.code;
};

/** On Railway the database sleeps when nobody uses it. The first connection wakes it up and is refused, so ask again for a while. */
export async function onceAwake<T>(ask: () => Promise<T>, isWaking: () => void, { tries = 15, everyMs = 3000 } = {}): Promise<T> {
  for (let left = tries; ; left -= 1) {
    try {
      return await ask();
    } catch (err) {
      if (left <= 1 || !STARTING.has(errorCode(err) ?? '')) throw err;
      if (left === tries) isWaking();
      await wait(everyMs);
    }
  }
}

const reading = <T>(source: Db, work: (tx: Db) => Promise<T>): Promise<T> =>
  source.transaction((tx) => work(tx as unknown as Db), { accessMode: 'read only' });

/** Everyone who ever saved something through Instagram, with how many posts, most first. */
export async function countSenders(source: Db): Promise<{ sender: string; saves: number }[]> {
  const rows = await reading(source, (tx) => tx.select({ id: webhookEvents.id, receivedAt: webhookEvents.receivedAt, payload: webhookEvents.payload })
    .from(webhookEvents).where(eq(webhookEvents.signatureValid, true)));
  const posts = new Map<string, Set<string>>();
  for (const { senderId, shares } of rows.flatMap(readMessages)) {
    const theirs = posts.get(senderId) ?? new Set();
    for (const { post } of shares) theirs.add(post.keys[0]!);
    if (theirs.size) posts.set(senderId, theirs);
  }
  return [...posts].map(([sender, keys]) => ({ sender, saves: keys.size })).sort((a, b) => b.saves - a.saves);
}

export interface Pulled {
  /** Deliveries that weren't here yet. */
  eventIds: string[];
  /** How many posts they save. */
  saves: number;
  /** When the newest one arrived, to look from the next time. */
  upTo: Date | null;
}

/**
 * Deliveries keep their ID, so copying them again changes nothing, also when a save was deleted here meanwhile.
 * Two that arrive together may be stored in either order, so `since` looks back a little. What they sent before they
 * deleted their account here stays away, unless letBackIn was asked first.
 */
export async function pullDeliveries(source: Db, target: Db, sender: string, since: Date | null = null): Promise<Pulled> {
  const from = since && new Date(since.getTime() - 5 * 60_000);
  const lately = from ? gt(webhookEvents.receivedAt, from) : undefined;
  const have = (await target.select({ id: webhookEvents.id }).from(webhookEvents).where(lately)).map((row) => row.id);
  const theirs = JSON.stringify({ entry: [{ messaging: [{ sender: { id: sender } }] }] });
  const rows = await reading(source, (tx) => tx.select({ id: webhookEvents.id, receivedAt: webhookEvents.receivedAt, object: webhookEvents.object, payload: webhookEvents.payload })
    .from(webhookEvents).where(and(eq(webhookEvents.signatureValid, true), sql`${webhookEvents.payload} @> ${theirs}::jsonb`, lately, have.length ? notInArray(webhookEvents.id, have) : undefined))
    .orderBy(webhookEvents.receivedAt));

  // The headers and the signed text stay behind: this copy is not checked against Meta's signature again.
  const gone = await deletedAt(target, sender);
  const copies = rows.map((row) => ({ ...row, payload: onlyFrom(sender, row.payload, gone), senderIds: [sender], signatureValid: true, headers: {}, rawBody: '' })).filter((copy) => copy.payload.entry.length);
  if (!copies.length) return { eventIds: [], saves: 0, upTo: rows.at(-1)?.receivedAt ?? since };
  const added = await target.insert(webhookEvents).values(copies).onConflictDoNothing().returning({ id: webhookEvents.id });
  const eventIds = added.map((row) => row.id);
  const saves = copies.filter((copy) => eventIds.includes(copy.id)).flatMap(readMessages).reduce((n, message) => n + message.shares.length, 0);
  return { eventIds, saves, upTo: rows.at(-1)!.receivedAt };
}

/** One delivery can hold messages from several people. */
function onlyFrom(sender: string, payload: unknown, after: Date | null) {
  const { entry, ...rest } = payload as { entry: { messaging?: { sender?: { id?: unknown }; timestamp?: number }[] }[] };
  const isWanted = (m: { sender?: { id?: unknown }; timestamp?: number }) => m.sender?.id === sender && (!after || (m.timestamp ?? 0) > after.getTime());
  return { ...rest, entry: entry.map((e) => ({ ...e, messaging: (e.messaging ?? []).filter(isWanted) })).filter((e) => e.messaging.length) };
}

import { sql } from 'drizzle-orm';
import type { Db } from './client.ts';
import { shareEvents, webhookEvents } from './schema.ts';
import { newId } from '../lib/ids.ts';

export interface NewWebhookEvent {
  signatureValid: boolean;
  signedWith: string | null;
  object: string | null;
  payload: unknown;
  headers: Record<string, string>;
  rawBody: string;
  /** See peopleIn in src/instagram/people.ts. */
  senderIds?: string[];
}

export interface NewShareEvent {
  contentType: string | null;
  rawBody: string;
  parsed: unknown;
  headers: Record<string, string>;
}

/** What the server needs before anyone is signed in. */
export interface EventStore {
  /** Throws when the database doesn't answer. */
  check(): Promise<void>;
  insertWebhookEvent(e: NewWebhookEvent): Promise<string>;
  insertShareEvent(e: NewShareEvent): Promise<string>;
}

export function drizzleStore(db: Db): EventStore {
  return {
    async check() {
      await db.execute(sql`select 1`);
    },
    async insertWebhookEvent(e) {
      const id = newId();
      await db.insert(webhookEvents).values({ id, ...e, payload: e.payload as object });
      return id;
    },
    async insertShareEvent(e) {
      const id = newId();
      await db.insert(shareEvents).values({ id, ...e, parsed: (e.parsed ?? null) as object | null });
      return id;
    },
  };
}

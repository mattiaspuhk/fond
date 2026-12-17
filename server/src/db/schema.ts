import { boolean, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Every raw Meta webhook delivery, valid signature or not (piece 1). */
export const webhookEvents = pgTable('webhook_events', {
  id: uuid('id').primaryKey(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  signatureValid: boolean('signature_valid').notNull(),
  /** Which secret matched: 'meta_app_secret' or 'instagram_app_secret'. Meta's docs don't say which one signs. */
  signedWith: text('signed_with'),
  object: text('object'),
  /** Whole delivery, not split into messages. */
  payload: jsonb('payload').notNull(),
  /** Request headers, signature included, nothing else secret. */
  headers: jsonb('headers').notNull(),
  /** Exact body as received. jsonb reorders keys, so this keeps the signed bytes. */
  rawBody: text('raw_body').notNull(),
});

/** Exactly what a phone's share sheet (an iOS Shortcut for now) posted to us (piece 1, TikTok half). */
export const shareEvents = pgTable('share_events', {
  id: uuid('id').primaryKey(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  contentType: text('content_type'),
  /** Exact body as received. */
  rawBody: text('raw_body').notNull(),
  /** The body parsed as JSON, when it was JSON. */
  parsed: jsonb('parsed'),
  /** Request headers, without Authorization or cookies. */
  headers: jsonb('headers').notNull(),
});

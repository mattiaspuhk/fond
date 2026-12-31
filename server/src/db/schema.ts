import { sql } from 'drizzle-orm';
import { boolean, check, date, index, integer, jsonb, numeric, pgTable, pgView, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { MAPS_APPS } from '../lib/mapsLink.ts';

const at = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Every delivery from Meta with a valid signature. The messages in it are emptied after 30 days (src/jobs/cleanUp.ts).
 * The row stays, so that a delivery is never handled or copied twice.
 */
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
  /** Everyone who wrote or was written to in it, so that one person's messages can be found and deleted. */
  senderIds: text('sender_ids').array().notNull().default(sql`'{}'::text[]`),
  /** Set once the delivery has been turned into saves (or found to hold none). */
  processedAt: at('processed_at'),
  /** Set when every retry failed. The sweeper leaves these alone; clear it to try again. */
  processError: text('process_error'),
}, (t) => [
  index('webhook_events_unprocessed').on(t.receivedAt).where(sql`${t.processedAt} is null`),
]);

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

/**
 * That someone was deleted, without saying who. The code opens the page Meta sends them to. The hash is there for two
 * days, so that a message they sent before that, and that arrives late, isn't saved.
 */
export const deletions = pgTable('deletions', {
  code: text('code').primaryKey(),
  /** SHA-256 of their Instagram sender ID. */
  senderHash: text('sender_hash'),
  /** False when we had nothing about them. */
  found: boolean('found').notNull(),
  /** True when they had connected their Instagram as a creator, which is gone too. */
  creator: boolean('creator').notNull().default(false),
  deletedAt: at('deleted_at').notNull(),
}, (t) => [index('deletions_sender_hash').on(t.senderHash)]);

/** One person (piece 2). */
export const users = pgTable('users', {
  id: uuid('id').primaryKey(),
  /** Instagram-scoped ID from the webhook. The same for a DM share and a collection save. */
  igSenderId: text('ig_sender_id').unique(),
  igUsername: text('ig_username'),
  /** Apple's ID for them in our apps. Set once they have signed in to the app. */
  appleSub: text('apple_sub').unique(),
  /** Encrypted. Only needed to disconnect Fond from their Apple account when they delete theirs. */
  appleRefreshToken: text('apple_refresh_token'),
  /** When Fond first wrote to them. That message says it's a bot. */
  welcomedAt: at('welcomed_at'),
  /** Set while they don't want messages. Saving still works. */
  dmOptedOutAt: at('dm_opted_out_at'),
  /** Where their places open. */
  mapsApp: text('maps_app', { enum: MAPS_APPS }).notNull().default('apple'),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [
  check('users_maps_app_check', sql`${t.mapsApp} in ('apple', 'google')`),
]);

/** A phone that is signed in. Signing out deletes the row. */
export const sessions = pgTable('sessions', {
  /** SHA-256 of the token. The token itself is only on the phone. */
  tokenHash: text('token_hash').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [index('sessions_user_id').on(t.userId)]);

/** What someone's own AI agent signs in with, at /mcp. It can read their saves and change nothing. */
export const apiTokens = pgTable('api_tokens', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** What they call it, such as "Claude Code". */
  name: text('name').notNull(),
  /** SHA-256 of the token. The token itself is shown once and not kept. */
  tokenHash: text('token_hash').notNull().unique(),
  createdAt: at('created_at').notNull().defaultNow(),
  lastUsedAt: at('last_used_at'),
  revokedAt: at('revoked_at'),
}, (t) => [index('api_tokens_user_id').on(t.userId)]);

/**
 * An AI agent someone let in by signing in (OAuth, src/oauth/). It can read their saves and change nothing.
 * Disconnecting deletes the row, and its tokens go with it.
 */
export const agentConnections = pgTable('agent_connections', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** The https address of the document in which the agent says who it is. */
  clientId: text('client_id').notNull(),
  /** What it called itself when they let it in. Its own claim. */
  clientName: text('client_name').notNull(),
  /** The address the tokens are for: our /mcp. */
  resource: text('resource').notNull(),
  /** SHA-256 of the code the agent swaps for its first tokens. Kept afterwards, to notice when it's used again. */
  codeHash: text('code_hash').notNull().unique(),
  codeChallenge: text('code_challenge').notNull(),
  codeExpiresAt: at('code_expires_at').notNull(),
  redirectUri: text('redirect_uri').notNull(),
  /** Null until the code was swapped. */
  connectedAt: at('connected_at'),
  createdAt: at('created_at').notNull().defaultNow(),
  lastUsedAt: at('last_used_at'),
}, (t) => [index('agent_connections_user_id').on(t.userId)]);

export const agentConnectionTokens = pgTable('agent_connection_tokens', {
  /** SHA-256 of the token. */
  tokenHash: text('token_hash').primaryKey(),
  connectionId: uuid('connection_id').notNull().references(() => agentConnections.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['access', 'refresh'] }).notNull(),
  expiresAt: at('expires_at').notNull(),
  /** When a refresh token was swapped for new ones. Used again after that, it ends the connection. */
  usedAt: at('used_at'),
}, (t) => [
  index('agent_connection_tokens_connection_id').on(t.connectionId),
  check('agent_connection_tokens_kind_check', sql`${t.kind} in ('access', 'refresh')`),
]);

/** The last code sent to someone's Instagram chat, to link that Instagram account to the app. One each. */
export const linkCodes = pgTable('link_codes', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: text('code_hash').notNull().unique(),
  expiresAt: at('expires_at').notNull(),
});

/** Every message someone sent us, so each is answered once. What it said is only in webhook_events. */
export const inboundMessages = pgTable('inbound_messages', {
  /** Meta's message ID. */
  mid: text('mid').primaryKey(),
  eventId: uuid('event_id').references(() => webhookEvents.id, { onDelete: 'set null' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** See MessageKind in src/instagram/messages.ts. */
  kind: text('kind', { enum: ['shared_post', 'link', 'opt_out', 'opt_in', 'connect', 'text', 'unsupported'] }).notNull(),
  sentAt: at('sent_at').notNull(),
  /** When we read it. A post that was looked at after this is ready to be told about. */
  readAt: at('read_at').notNull(),
}, (t) => [index('inbound_messages_user_id').on(t.userId)]);

/**
 * Every message Fond sent, or tried to. The row is written before Meta is asked, so one that stays "sending"
 * may have arrived and is never sent again. "waiting" was not sent and may be tried again.
 */
export const outboundMessages = pgTable('outbound_messages', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** The message this answers. */
  inboundMid: text('inbound_mid').notNull().references(() => inboundMessages.mid, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['welcome', 'save_reply', 'help', 'unsupported', 'opt_out', 'opt_in', 'connect'] }).notNull(),
  status: text('status', { enum: ['sending', 'waiting', 'sent', 'refused', 'unknown'] }).notNull(),
  metaMessageId: text('meta_message_id'),
  /** Our own words and Meta's error codes, never what was said. */
  error: text('error'),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [
  unique('outbound_messages_once').on(t.inboundMid, t.kind),
  index('outbound_messages_user_id').on(t.userId),
  check('outbound_messages_status_check', sql`${t.status} in ('sending', 'waiting', 'sent', 'refused', 'unknown')`),
]);

/**
 * One row per post, shared by everyone who saves it. A post can fill in over time: an Instagram
 * DM share brings the caption and link, a collection save brings the video, in either order.
 */
export const posts = pgTable('posts', {
  id: uuid('id').primaryKey(),
  platform: text('platform', { enum: ['instagram', 'tiktok', 'web'] }).notNull(),
  /** Instagram's reel or media ID, or TikTok's video ID. */
  platformPostId: text('platform_post_id'),
  /** Instagram's code in /reel/<code>/. A collection save doesn't include it. */
  shortcode: text('shortcode'),
  /** Null when only a collection save has been seen, because that carries no link to the post. */
  url: text('url'),
  authorHandle: text('author_handle'),
  caption: text('caption'),
  captionComplete: boolean('caption_complete'),
  mediaKind: text('media_kind'),
  /** Latest signed media link Meta sent, and when. These links expire. src/video/ may read the video, for a few people only. */
  mediaUrl: text('media_url'),
  mediaUrlAt: at('media_url_at'),
  /** Goes up when the post gains something worth extracting again: a caption, a first media link. */
  contentVersion: integer('content_version').notNull().default(1),
  /** Set when a day's money ran out before it was read: when Fond goes on. Only means something while that's ahead. */
  waitsUntil: at('waits_until'),
  /** Payload from the first save, for debugging. */
  firstPayload: jsonb('first_payload'),
  firstSeenAt: at('first_seen_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
}, (t) => [
  check('posts_platform_check', sql`${t.platform} in ('instagram', 'tiktok', 'web')`),
]);

/**
 * Every name a post is known by, such as ig:id:<media id> and ig:code:<shortcode> (src/lib/postKeys.ts).
 * One post can have several, because each way of saving reveals a different one.
 */
export const postKeys = pgTable('post_keys', {
  key: text('key').primaryKey(),
  postId: uuid('post_id').notNull().references(() => posts.id, { onDelete: 'cascade' }),
}, (t) => [index('post_keys_post_id').on(t.postId)]);

/** Who saved which post. */
export const saves = pgTable('saves', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  postId: uuid('post_id').notNull().references(() => posts.id),
  /** ig_dm covers everything that reaches the Instagram inbox, collection saves included. share_sheet is a link added in the app. */
  source: text('source', { enum: ['ig_dm', 'share_sheet', 'import'] }).notNull(),
  /** Who made the post, when this person's own Instagram export says so. Not on the post, because nobody has checked it. */
  authorHandle: text('author_handle'),
  /** The user's own choice. Null means use the extraction's. */
  category: text('category'),
  note: text('note'),
  /** "Been there" or "cooked it". */
  doneAt: at('done_at'),
  /** The name of a guessed place they said is right. When Fond finds another place later, that one is a guess again. */
  confirmedPlace: text('confirmed_place'),
  savedAt: at('saved_at').notNull().defaultNow(),
  deletedAt: at('deleted_at'),
  /** The message to answer once the post has been read. Null when nobody is waiting for an answer. */
  replyTo: text('reply_to').references(() => inboundMessages.mid, { onDelete: 'set null' }),
}, (t) => [
  unique('saves_user_post').on(t.userId, t.postId),
  index('saves_post_id').on(t.postId),
  index('saves_reply_to').on(t.replyTo),
  check('saves_source_check', sql`${t.source} in ('ig_dm', 'share_sheet', 'import')`),
]);

/** Old saves someone brings in with a file from Instagram. The file isn't kept. */
export const imports = pgTable('imports', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: text('status', { enum: ['saving', 'done', 'failed'] }).notNull(),
  /** What still has to be saved, in the file's order: see ExportedSave in src/imports/instagram.ts. Emptied when it's over. */
  links: jsonb('links'),
  /** How many links to posts there were, and how many of them have been handled. */
  total: integer('total').notNull(),
  done: integer('done').notNull().default(0),
  /** How many weren't there before, and how many of those Fond had read already. */
  added: integer('added').notNull().default(0),
  known: integer('known').notNull().default(0),
  /** What else was in the file, such as saved sounds. */
  skipped: integer('skipped').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  finishedAt: at('finished_at'),
}, (t) => [
  index('imports_user_id').on(t.userId),
  check('imports_status_check', sql`${t.status} in ('saving', 'done', 'failed')`),
]);

/** Places someone put right in one save. The names are their own words: Apple's terms allow keeping the Place ID and nothing else. */
export const placeCorrections = pgTable('place_corrections', {
  saveId: uuid('save_id').notNull().references(() => saves.id, { onDelete: 'cascade' }),
  /** The name Fond found, which says which place this is about. With its city when the post has two of that name: see withKeys. */
  foundName: text('found_name').notNull(),
  /** Null when only the city was wrong. */
  name: text('name'),
  city: text('city'),
  /** Null when it isn't on Apple's map. */
  applePlaceId: text('apple_place_id'),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.saveId, t.foundName] }),
  check('place_corrections_not_empty', sql`${t.name} is not null or ${t.city} is not null`),
]);

/** A creator who connected their Instagram (piece 9). Deleting the row takes everything Meta gave us for them with it. */
export const creatorAccounts = pgTable('creator_accounts', {
  id: uuid('id').primaryKey(),
  /** The ID of their professional account. */
  igAccountId: text('ig_account_id').notNull().unique(),
  /** Who Meta says gave the permission. Its callbacks may name this one or the account. */
  metaUserId: text('meta_user_id'),
  username: text('username').notNull(),
  /** Encrypted. */
  accessToken: text('access_token').notNull(),
  /** Null when it doesn't run out. */
  tokenExpiresAt: at('token_expires_at'),
  connectedAt: at('connected_at').notNull().defaultNow(),
  lastSyncedAt: at('last_synced_at'),
}, (t) => [index('creator_accounts_meta_user_id').on(t.metaUserId)]);

/** A browser that is signed in to the pages for creators, or on its way to Meta and back. */
export const creatorSessions = pgTable('creator_sessions', {
  /** SHA-256 of what the browser's cookie holds. */
  tokenHash: text('token_hash').primaryKey(),
  /** Null on the way to Meta and back. Then the token is the "state" of that sign-in, and works once. */
  creatorAccountId: uuid('creator_account_id').references(() => creatorAccounts.id, { onDelete: 'cascade' }),
  expiresAt: at('expires_at').notNull(),
}, (t) => [index('creator_sessions_account_id').on(t.creatorAccountId)]);

/**
 * What a creator's own account says about a post that someone saved. It stays apart from the post itself, so that
 * disconnecting can take it all back. Their other posts are never kept.
 */
export const creatorPosts = pgTable('creator_posts', {
  id: uuid('id').primaryKey(),
  creatorAccountId: uuid('creator_account_id').notNull().references(() => creatorAccounts.id, { onDelete: 'cascade' }),
  postId: uuid('post_id').notNull().unique().references(() => posts.id, { onDelete: 'cascade' }),
  mediaId: text('media_id').notNull(),
  url: text('url').notNull(),
  caption: text('caption'),
  /** Only the creator's own, never anyone else's. */
  comments: text('comments').array().notNull().default(sql`'{}'::text[]`),
  postedAt: at('posted_at').notNull(),
  /** What showed that it's the same post. Tells us whether Instagram's media IDs match across accounts. */
  matchedBy: text('matched_by', { enum: ['shortcode', 'media_id'] }).notNull(),
  /** The step that the number of people who saved it has reached, set once a day: see countSaves(). Null when it isn't on their page. */
  savedBy: integer('saved_by'),
  /** How much was known before. See Details in src/creators/details.ts. Null when it hadn't been read yet. */
  before: jsonb('before'),
}, (t) => [
  index('creator_posts_account_id').on(t.creatorAccountId),
  check('creator_posts_matched_by_check', sql`${t.matchedBy} in ('shortcode', 'media_id')`),
]);

/**
 * What was found in a post. History is kept; one row per post is current, and that is the one to show.
 * "pending" holds the steps finished so far. A current row can be "failed" when only a later step failed.
 */
export const extractions = pgTable('extractions', {
  id: uuid('id').primaryKey(),
  postId: uuid('post_id').notNull().references(() => posts.id),
  status: text('status', { enum: ['pending', 'done', 'failed'] }).notNull(),
  isCurrent: boolean('is_current').notNull().default(false),
  pipelineVersion: text('pipeline_version').notNull(),
  /** The posts.content_version this was made from. */
  contentVersion: integer('content_version').notNull(),
  category: text('category').notNull().default('other'),
  title: text('title'),
  summary: text('summary'),
  tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
  /** Place or recipe detail, each value with its source. See PostData in src/pipeline/postExtractor.ts. */
  data: jsonb('data'),
  /** What became of the post's video this time. Null when it came without one. */
  video: text('video', { enum: ['read', 'not_allowed', 'expired', 'unusable'] }),
  /** Set when the creator's own account was read for it. It goes when they disconnect. */
  creatorPostId: uuid('creator_post_id').references(() => creatorPosts.id, { onDelete: 'cascade' }),
  error: text('error'),
  createdAt: at('created_at').notNull().defaultNow(),
  completedAt: at('completed_at'),
}, (t) => [
  uniqueIndex('extractions_one_current').on(t.postId).where(sql`${t.isCurrent}`),
  index('extractions_post_id').on(t.postId),
  index('extractions_creator_post_id').on(t.creatorPostId),
  check('extractions_status_check', sql`${t.status} in ('pending', 'done', 'failed')`),
  check('extractions_video_check', sql`${t.video} in ('read', 'not_allowed', 'expired', 'unusable')`),
]);

/** What each paid step cost (piece 3): Claude and our own server now, Apple, Google and search later. */
export const usageEvents = pgTable('usage_events', {
  id: uuid('id').primaryKey(),
  /** Null when the call wasn't for one post, or the post is gone. */
  postId: uuid('post_id').references(() => posts.id, { onDelete: 'set null' }),
  /** Whose daily limit it counts for: one of the people who saved the post. Null when they are gone. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  provider: text('provider').notNull(),
  step: text('step').notNull(),
  model: text('model'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  requests: integer('requests').notNull().default(1),
  costUsd: numeric('cost_usd', { precision: 10, scale: 6, mode: 'number' }).notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
}, (t) => [index('usage_events_post_id').on(t.postId), index('usage_events_created_at').on(t.createdAt), index('usage_events_user_id').on(t.userId, t.createdAt)]);

/**
 * What Fond costs, by week (from Monday, UTC). Deleting someone takes their saves out of the count but not what those
 * cost, so an old week can get dearer.
 */
export const costsByWeek = pgView('costs_by_week', {
  week: date('week').notNull(),
  costUsd: numeric('cost_usd', { mode: 'number' }).notNull(),
  saves: integer('saves').notNull(),
  /** Each counted once a week, however many people saved it. */
  postsRead: integer('posts_read').notNull(),
  /** Null in a week without any. */
  perSave: numeric('per_save', { mode: 'number' }),
  perPostRead: numeric('per_post_read', { mode: 'number' }),
}).as(sql`
  select week, sum(cost) as cost_usd, sum(saves)::int as saves, sum(posts_read)::int as posts_read,
    sum(cost) / nullif(sum(saves), 0) as per_save, sum(cost) / nullif(sum(posts_read), 0) as per_post_read
  from (
    select date_trunc('week', created_at at time zone 'UTC')::date as week, cost_usd as cost, 0 as saves, 0 as posts_read from usage_events
    union all
    select date_trunc('week', saved_at at time zone 'UTC')::date, 0, 1, 0 from saves
    union all
    select date_trunc('week', completed_at at time zone 'UTC')::date, 0, 0, count(distinct post_id) from extractions where completed_at is not null group by 1
  ) counted
  group by week
`);

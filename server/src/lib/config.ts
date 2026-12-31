import 'dotenv/config';

function optional(name: string): string | undefined {
  const v = process.env[name];
  return v === undefined || v === '' ? undefined : v;
}

export function required(name: string): string {
  const v = optional(name);
  if (!v) throw new Error(`Missing environment variable ${name}. See server/.env.example.`);
  return v;
}

export interface AppConfig {
  metaAppSecret: string;
  instagramAppSecret: string | undefined;
  metaVerifyToken: string;
  shareCaptureToken: string;
  gitCommit: string;
  contactEmail: string | undefined;
  publicUrl: string | undefined;
}

const gitCommit = (): string => optional('RAILWAY_GIT_COMMIT_SHA') ?? optional('GIT_COMMIT') ?? 'unknown';

/** Such as https://fond.example, without a slash at the end. */
const publicUrl = (): string | undefined => optional('PUBLIC_BASE_URL')?.replace(/\/+$/, '');

export function loadAppConfig(): AppConfig {
  return {
    metaAppSecret: required('META_APP_SECRET'),
    instagramAppSecret: optional('INSTAGRAM_APP_SECRET'),
    metaVerifyToken: required('META_VERIFY_TOKEN'),
    shareCaptureToken: required('SHARE_CAPTURE_TOKEN'),
    contactEmail: optional('FOND_CONTACT_EMAIL'),
    publicUrl: publicUrl(),
    gitCommit: gitCommit(),
  };
}

/** Shared by web and worker. Error tracking is off without SENTRY_DSN. */
export const loadErrorConfig = () => ({ dsn: optional('SENTRY_DSN'), release: gitCommit() });

/** Read by the worker, pnpm eval:places and pnpm eval:recipes. Prices are in src/lib/prices.ts. */
export const loadClaudeConfig = () => ({
  apiKey: required('ANTHROPIC_API_KEY'),
  model: optional('CLAUDE_MODEL_FAST') ?? 'claude-haiku-5-5',
  /** Finds the places or the recipe in a video. */
  videoModel: optional('CLAUDE_MODEL_VIDEO') ?? 'claude-haiku-5-5',
});

const list = (name: string): string[] => (optional(name) ?? '').split(/[\s,]+/).filter(Boolean);

/** Off unless sender IDs are listed. Only list people who agreed to have the videos they save read. */
export const loadVideoConfig = () => ({ videoSenders: list('FOND_VIDEO_SENDERS') });

/** Off unless FOND_RECIPE_SEARCH is "on". A search costs about a cent. */
export const loadRecipeConfig = () => ({ search: optional('FOND_RECIPE_SEARCH') === 'on' });

/** In US dollars a day (UTC), for Claude and our own server together. Over it, saves are kept and read the next day. */
export const loadLimits = () => ({ everyone: dollars('FOND_DAILY_LIMIT_USD', 2), person: dollars('FOND_DAILY_LIMIT_PER_PERSON_USD', 0.5) });

function dollars(name: string, otherwise: number): number {
  const amount = Number(optional(name) ?? otherwise);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`${name} is an amount in US dollars, such as 2 or 0.50. 0 reads nothing.`);
  return amount;
}

/** Null unless FOND_REPLY_SENDERS lists sender IDs, or says "everyone". Then the worker needs the Fond account's token. */
export const loadReplyConfig = () => {
  const senders = list('FOND_REPLY_SENDERS');
  if (!senders.length) return null;
  return {
    senders,
    from: { accessToken: required('META_ACCESS_TOKEN'), accountId: required('META_INSTAGRAM_ACCOUNT_ID'), graphVersion: optional('META_GRAPH_VERSION') ?? 'v27.0' },
    /** Where links to the app start, such as https://fond.example. Without it, nobody is offered one. */
    appUrl: publicUrl(),
  };
};

/** Null until APPLE_BUNDLE_ID is set. Then the web service serves the iPhone app, and needs the rest. */
export const loadIphoneAppConfig = () => {
  const bundleId = optional('APPLE_BUNDLE_ID');
  if (!bundleId) return null;
  const encryptionKey = tokenKey();
  // A .p8 file has several lines. Railway keeps them, a .env file may hold them as \n.
  const privateKey = required('APPLE_SIWA_PRIVATE_KEY').replaceAll('\\n', '\n');
  return {
    bundleId, teamId: required('APPLE_TEAM_ID'), keyId: required('APPLE_SIWA_KEY_ID'), privateKey, encryptionKey,
    /** Signing in with Apple on Fond's web pages, which is how people let an AI agent in. Off without it. */
    servicesId: optional('APPLE_SERVICES_ID'),
  };
};

function tokenKey(): Buffer {
  const key = Buffer.from(required('TOKEN_ENCRYPTION_KEY'), 'base64');
  if (key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes in base64. Make one with: openssl rand -base64 32');
  return key;
}

/**
 * Null unless FOND_CREATORS is set. "on" is the real Instagram, which needs Meta's app review. "stand-in" has made-up
 * creators, and only works where the local prototype does. Read by the web service and the worker.
 */
export const loadCreatorsConfig = () => {
  const mode = optional('FOND_CREATORS');
  if (!mode) return null;
  if (mode === 'stand-in') {
    if (!isLocalPrototype()) throw new Error('FOND_CREATORS=stand-in lets anyone in as a made-up creator, so it needs FOND_LOCAL_PROTOTYPE=on.');
    return { mode, encryptionKey: Buffer.alloc(32) } as const; // its tokens are made up too
  }
  if (mode !== 'on') throw new Error('FOND_CREATORS is on, stand-in or left out.');
  return {
    mode, encryptionKey: tokenKey(), appId: required('META_APP_ID'), configId: required('META_LOGIN_CONFIG_ID'), appSecret: required('META_APP_SECRET'),
    graphVersion: optional('META_GRAPH_VERSION') ?? 'v27.0',
  } as const;
};

export const isOnThisMac = (url: string): boolean => URL.canParse(url) && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);

/**
 * Fond on one Mac, for trying it out (pnpm prototype). The app signs in without Apple, so the server lets in anyone who
 * can reach it: it only listens to this Mac, and refuses to start anywhere that looks like production. No Instagram
 * message is sent in this mode, whatever else is set.
 */
export function isLocalPrototype(): boolean {
  const mode = optional('FOND_LOCAL_PROTOTYPE');
  if (!mode) return false;
  const production = Object.keys(process.env).find((name) => name.startsWith('RAILWAY_')) ?? (process.env.NODE_ENV === 'production' ? 'NODE_ENV=production' : undefined);
  if (production) throw new Error(`FOND_LOCAL_PROTOTYPE lets anyone in, so it can't be used in production (${production} is set).`);
  if (!isOnThisMac(required('DATABASE_URL'))) throw new Error("FOND_LOCAL_PROTOTYPE lets anyone in, so it only works with a database on this Mac. DATABASE_URL isn't.");
  if (mode !== 'on') throw new Error('FOND_LOCAL_PROTOTYPE is either on or left out.');
  return true;
}

export const env = { optional, required };

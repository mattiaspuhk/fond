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
}

export function loadAppConfig(): AppConfig {
  return {
    metaAppSecret: required('META_APP_SECRET'),
    instagramAppSecret: optional('INSTAGRAM_APP_SECRET'),
    metaVerifyToken: required('META_VERIFY_TOKEN'),
    shareCaptureToken: required('SHARE_CAPTURE_TOKEN'),
    contactEmail: optional('STASH_CONTACT_EMAIL'),
    gitCommit: optional('RAILWAY_GIT_COMMIT_SHA') ?? optional('GIT_COMMIT') ?? 'unknown',
  };
}

export const env = { optional, required };

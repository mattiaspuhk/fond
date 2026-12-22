/** Fetches the video behind a signed link from a Meta webhook. Every request goes through the fetch policy. */
import { open } from 'node:fs/promises';
import { FetchBlockedError, policyFetch } from '../lib/fetchPolicy.ts';

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 60_000;

/** The video can't be had, and trying again with the same link won't change that. A normal result, not an error. */
export class NoVideo extends Error {
  readonly why: 'expired' | 'unusable';
  constructor(why: 'expired' | 'unusable', message: string) {
    super(message);
    this.why = why;
  }
}

/** Saves the video to file. Throws NoVideo when there is none to have, and other errors when a retry could help. */
export async function downloadVideo(link: string, file: string, signal: AbortSignal, maxBytes = MAX_VIDEO_BYTES): Promise<void> {
  const inTime = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  try {
    await save(await request(link, inTime), file, maxBytes);
  } catch (err) {
    if (err instanceof NoVideo) throw err;
    // The original error may quote the link.
    throw new Error(`Video download failed: ${signal.aborted ? 'cancelled' : inTime.aborted ? 'too slow' : codeOf(err)}`);
  }
}

async function request(link: string, signal: AbortSignal): Promise<Response> {
  let url = link;
  let redirectedFrom: string | undefined;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const purpose = { kind: 'webhook-video' as const, ...(redirectedFrom && { redirectedFrom }) };
    const res = await policyFetch(url, { method: 'GET', headers: { accept: 'video/*' }, signal }, purpose).catch((err: unknown) => {
      // Sent on to a login page, say: that's how a dead link can answer.
      throw err instanceof FetchBlockedError ? new NoVideo(redirectedFrom ? 'expired' : 'unusable', `Video link refused: ${err.message}`) : err;
    });
    if (res.ok) return res;
    await res.body?.cancel();
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next && URL.canParse(next, url)) {
      redirectedFrom = url;
      url = new URL(next, url).toString();
      continue;
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new NoVideo('expired', `Video link no longer works: ${res.status}`);
    throw new Error(`status ${res.status}`);
  }
  throw new NoVideo('expired', 'Video link redirects too often');
}

async function save(res: Response, file: string, maxBytes: number): Promise<void> {
  const refuse = async (why: string) => {
    await res.body?.cancel();
    throw new NoVideo('unusable', why);
  };
  if (!/^video\//i.test(res.headers.get('content-type') ?? '')) await refuse('The link is not a video');
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) await refuse('The video is too big');

  const out = await open(file, 'wx', 0o600);
  try {
    let size = 0;
    for await (const chunk of res.body ?? []) {
      size += chunk.byteLength; // the header can be missing or wrong
      if (size > maxBytes) throw new NoVideo('unusable', 'The video is too big');
      await out.writeFile(chunk);
    }
  } finally {
    await out.close();
  }
}

function codeOf(err: unknown): string {
  const { cause, code, message } = err as { cause?: { code?: string }; code?: unknown; message?: string };
  if (typeof code === 'string') return code; // our own disk, say when it's full
  return cause?.code ?? (/^status \d+$/.test(message ?? '') ? message! : 'no connection');
}

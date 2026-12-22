/**
 * ffmpeg turns a video into stills and sound. The file comes from a stranger, so ffmpeg may open that
 * one file as mp4 and nothing else: a playlist dressed up as a video could otherwise make it read our disk or
 * call other servers.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NoVideo } from './download.ts';
import { ProgramFailed, runProgram } from './program.ts';

/** Only the start of a longer video is read. */
export const MAX_SECONDS = 180;
export const MAX_STILLS = 40;
/** Longest side in pixels. Reels arrive as 720x1280, so this keeps small on-screen text as it was. */
const STILL_SIZE = 1280;
/** How often a still could be taken. Fast reels show a place for half a second. */
const PER_SECOND = 3;

export interface Still {
  /** Seconds from the start. */
  at: number;
  jpeg: Buffer;
}

/** The stills that differ most from each other, in the order of the video. A clip where nothing happens gives few. */
export async function takeStills(video: string, folder: string, signal: AbortSignal): Promise<Still[]> {
  // Both times with passthrough. Otherwise ffmpeg repeats frames when the sound starts first, and the numbers don't match.
  const small = await ffmpeg(video, ['-an', '-vf', `fps=${PER_SECOND},scale=${SMALL.width}:${SMALL.height}:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'], signal);
  const size = SMALL.width * SMALL.height;
  const frames = Array.from({ length: Math.floor(small.length / size) }, (_, i) => small.subarray(i * size, (i + 1) * size));
  if (!frames.length) throw new NoVideo('unusable', 'The video has no pictures');

  const picked = pickDifferent(frames, MAX_STILLS);
  const select = picked.map((n) => `eq(n,${n})`).join('+');
  const scale = `scale='min(${STILL_SIZE},iw)':'min(${STILL_SIZE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  await ffmpeg(video, ['-an', '-vf', `fps=${PER_SECOND},select='${select}',${scale}`, '-fps_mode', 'passthrough', '-q:v', '3', '-f', 'image2', join(folder, 'still-%d.jpg')], signal);
  return Promise.all(picked.map(async (n, i) => ({ at: n / PER_SECOND, jpeg: await readFile(join(folder, `still-${i + 1}.jpg`)) })));
}

/** Saves the sound the way the speech model wants it. "none" is a silent video, "broken" one whose sound can't be read. */
export async function takeSound(video: string, file: string, signal: AbortSignal): Promise<'saved' | 'none' | 'broken'> {
  const tracks = await run('ffprobe', [...ONE_MP4, '-select_streams', 'a:0', '-show_entries', 'stream=index', '-of', 'csv=p=0', video], signal);
  if (!tracks.length) return 'none';
  try {
    await ffmpeg(video, ['-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 'wav', file], signal);
    return 'saved';
  } catch (err) {
    if (err instanceof NoVideo) return 'broken';
    throw err;
  }
}

/** What frames are compared as. Any smaller, and a new line of text on the same background goes unnoticed. */
const SMALL = { width: 108, height: 192 };
const BLOCK = 12;
/** Out of 255. Below this, two stills show the same thing. */
const SAME = 14;

/**
 * Starts with the first frame and keeps adding the one least like those already picked. Returns frame
 * numbers in order.
 */
export function pickDifferent(frames: Uint8Array[], max: number): number[] {
  const picked = [0];
  const toNearest = frames.map((f) => difference(f, frames[0]!));
  while (picked.length < max) {
    let next = 0;
    toNearest.forEach((d, i) => { if (d > toNearest[next]!) next = i; });
    if (toNearest[next]! < SAME) break;
    picked.push(next);
    frames.forEach((f, i) => { toNearest[i] = Math.min(toNearest[i]!, difference(f, frames[next]!)); });
  }
  return picked.sort((a, b) => a - b);
}

/** How much the most changed part of the picture changed, so that new words on an unchanged scene count. */
function difference(a: Uint8Array, b: Uint8Array): number {
  let most = 0;
  for (let top = 0; top < SMALL.height; top += BLOCK) {
    for (let left = 0; left < SMALL.width; left += BLOCK) {
      let sum = 0;
      for (let y = top; y < top + BLOCK; y++) for (let x = left; x < left + BLOCK; x++) sum += Math.abs(a[y * SMALL.width + x]! - b[y * SMALL.width + x]!);
      most = Math.max(most, sum / BLOCK ** 2);
    }
  }
  return most;
}

const ONE_MP4 = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov'];
const ffmpeg = (video: string, args: string[], signal: AbortSignal): Promise<Buffer> =>
  run('ffmpeg', ['-nostdin', '-threads', '2', '-max_pixels', '9000000', ...ONE_MP4, '-t', String(MAX_SECONDS), '-i', video, ...args], signal);

async function run(program: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  try {
    return await runProgram(program, args, { signal, timeoutMs: 120_000 });
  } catch (err) {
    if (err instanceof ProgramFailed && !err.stopped) throw new NoVideo('unusable', err.message);
    throw err;
  }
}

/**
 * Makes the FAKE test videos, on a Mac: words on a coloured background, read out by the system's voices. They show
 * how text and speech are handled. They can't show whether scenery is recognised; only real reels do that.
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface Scene {
  seconds: number;
  lines?: string[];
  /** "sign" is small and off to the side. "cut" runs off the right edge of the picture. Default: middle. */
  at?: 'middle' | 'sign' | 'cut';
}

export interface FakeVideo {
  scenes: Scene[];
  /** Read out one after the other. "Cellos" and "Good News" sing the words. See `say -v '?'`. */
  sound?: { voice: string; words: string }[];
}

/** Writes video.mp4 into an empty folder and returns its path. */
export async function makeVideo({ scenes, sound = [] }: FakeVideo, folder: string): Promise<string> {
  const pictures = scenes.map((s, i) => ({ file: join(folder, `${i}.png`), hue: (i * 0.23) % 1, lines: s.lines ?? [], at: s.at ?? 'middle' }));
  writeFileSync(join(folder, 'pictures.json'), JSON.stringify(pictures));
  await run('swift', [fileURLToPath(new URL('./drawText.swift', import.meta.url)), join(folder, 'pictures.json')]);

  const voices = sound.map((_, i) => join(folder, `${i}.aiff`));
  for (const [i, { voice, words }] of sound.entries()) await run('say', ['-v', voice, '-o', voices[i]!, words]);

  const inputs = [...pictures.flatMap((p, i) => ['-loop', '1', '-t', String(scenes[i]!.seconds), '-i', p.file]), ...voices.flatMap((v) => ['-i', v])];
  const together = (from: number, count: number, kind: string, name: string) =>
    `${Array.from({ length: count }, (_, i) => `[${from + i}:${kind}]`).join('')}concat=n=${count}:v=${kind === 'v' ? 1 : 0}:a=${kind === 'a' ? 1 : 0}[${name}]`;
  const graph = [together(0, pictures.length, 'v', 'v'), ...(voices.length ? [together(pictures.length, voices.length, 'a', 'a')] : [])].join(';');
  const video = join(folder, 'video.mp4');
  await run('ffmpeg', ['-v', 'error', ...inputs, '-filter_complex', graph, '-map', '[v]', ...(voices.length ? ['-map', '[a]'] : []), '-r', '24', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-c:a', 'aac', video]);
  return video;
}

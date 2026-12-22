/**
 * From a signed link to stills and spoken words. The video, stills and sound exist as files only inside
 * this function. They are gone before anything is sent to Claude.
 */
import { join } from 'node:path';
import { reportError } from '../lib/errors.ts';
import { serverCostUsd, type ServerUse } from '../lib/prices.ts';
import { downloadVideo, NoVideo } from './download.ts';
import { missingModels } from './models.ts';
import { runProgram } from './program.ts';
import { inTurn, listen } from './speech.ts';
import { takeSound, takeStills, type Still } from './stills.ts';
import { withTempFolder } from './tempFiles.ts';
import type { Usage } from '../pipeline/claude.ts';

export interface Footage {
  stills: Still[];
  /** One line per stretch of talking. Empty when nobody talks. */
  speech: string[];
  /** There is sound, but it couldn't be read, so speech being empty says nothing. */
  soundFailed: boolean;
}

export interface ReadVideoJob { signal: AbortSignal; recordUsage(usage: Usage): Promise<void> }
export type ReadVideo = (link: string, job: ReadVideoJob) => Promise<Footage>;

/** Throws NoVideo when the link has expired or holds no video we can read. */
export const readVideo: ReadVideo = (link, job) =>
  withTempFolder(async (folder) => {
    const video = join(folder, 'video.mp4');
    await downloadVideo(link, video, job.signal);
    return readFile(video, folder, job);
  });

/** The same for a video that is already in a folder. pnpm eval:places uses it. */
export async function readFile(video: string, folder: string, { signal, recordUsage }: ReadVideoJob): Promise<Footage> {
  /** Records what a step cost, also when it fails. Without a measurement, that's two busy threads for as long as it took. */
  const paid = async <T>(step: string, model: string, memoryGb: number, work: () => Promise<T>, measured?: (result: T) => ServerUse): Promise<T> => {
    const started = performance.now();
    let used: ServerUse | undefined;
    try {
      const result = await work();
      used = measured?.(result);
      return result;
    } finally {
      const seconds = (performance.now() - started) / 1000;
      await recordUsage({ provider: 'railway', step, model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, costUsd: serverCostUsd(used ?? { cpuSeconds: seconds * 2, gbSeconds: seconds * memoryGb }) });
    }
  };

  const wav = join(folder, 'sound.wav');
  const { stills, sound } = await paid('stills', 'ffmpeg', 0.5, async () => ({ stills: await takeStills(video, folder, signal), sound: await takeSound(video, wav, signal) }));
  if (sound !== 'saved') return { stills, speech: [], soundFailed: sound === 'broken' };
  try {
    const { lines } = await inTurn(signal, () => paid('speech', 'whisper-large-v3-turbo', 3, () => listen(wav, signal), (heard) => ({ cpuSeconds: heard.cpuSeconds, gbSeconds: heard.memoryGb * heard.seconds })));
    return { stills, speech: lines, soundFailed: false };
  } catch (err) {
    if (signal.aborted) throw err;
    reportError(err, { step: 'speech' }); // the pictures can still say a lot
    return { stills, speech: [], soundFailed: true };
  }
}

/** Run when the worker starts, so that a server without ffmpeg or the models says so at once. */
export async function checkVideoTools(): Promise<void> {
  for (const program of ['ffmpeg', 'ffprobe']) await runProgram(program, ['-version'], { signal: AbortSignal.timeout(30_000), timeoutMs: 30_000 });
  const missing = missingModels();
  if (missing.length) throw new Error(`Speech models are missing (${missing.join(', ')}). Run pnpm models.`);
}

export { NoVideo };

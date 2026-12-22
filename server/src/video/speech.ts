/** What is said in the video, written down on our own server. Singing is left out. */
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { modelsFolder } from './models.ts';
import { runProgram } from './program.ts';

const PROGRAM = fileURLToPath(new URL('./speechProcess.ts', import.meta.url));
/** Three minutes of talking took 40 seconds on a Mac. A shared server is several times slower. */
const TIMEOUT_MS = 300_000;

const Heard = z.object({ lines: z.array(z.string()), seconds: z.number(), cpuSeconds: z.number(), memoryGb: z.number() });
export type Heard = z.infer<typeof Heard>;

/** One at a time: each run needs about 3 GB of memory. Settles when nobody is ahead of us any more. */
let lastInLine: Promise<void> = Promise.resolve();

/** Waits for a turn, then runs work. A job that is cancelled while it waits leaves at once, and never starts. */
export async function inTurn<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  const ahead = lastInLine;
  let leave = () => {};
  const left = new Promise<void>((resolve) => { leave = resolve; });
  lastInLine = ahead.then(() => left);
  let cancel = () => {};
  try {
    signal.throwIfAborted();
    await Promise.race([ahead, new Promise((_, reject) => {
      cancel = () => reject(new Error('Reading the video was cancelled'));
      signal.addEventListener('abort', cancel);
    })]);
    signal.throwIfAborted();
    return await work();
  } finally {
    signal.removeEventListener('abort', cancel);
    leave();
  }
}

export async function listen(wav: string, signal: AbortSignal): Promise<Heard> {
  const args = ['--experimental-strip-types', '--no-warnings=ExperimentalWarning', PROGRAM, wav, modelsFolder()];
  return readAnswer(String(await runProgram(process.execPath, args, { signal, timeoutMs: TIMEOUT_MS })));
}

/** Broken output must not end up in an error message, because it can hold what was said. */
export function readAnswer(output: string): Heard {
  try {
    return Heard.parse(JSON.parse(output));
  } catch {
    throw new Error('The speech program gave no usable answer');
  }
}

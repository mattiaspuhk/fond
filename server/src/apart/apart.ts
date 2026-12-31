/**
 * Reads a stranger's file in a process of its own, with a limit on its memory and its time. The readers are written so
 * that no file takes long, but a file that finds a hole in that must not stop everybody else's work, and a job that
 * takes the whole worker down is run again and again.
 */
import { fileURLToPath } from 'node:url';
import type { NotAnExport, ReadExport } from '../imports/instagram.ts';
import { ProgramFailed, runProgram } from '../video/program.ts';
import type { PageFacts } from '../web/pageFacts.ts';

const PROGRAM = fileURLToPath(new URL('./apartProcess.ts', import.meta.url));

export interface Room { timeoutMs: number; memoryMb: number }
/** The slowest page we could make takes under a second on a Mac, and a usual one a tenth of that. */
const FOR_A_PAGE: Room = { timeoutMs: 15_000, memoryMb: 256 };
const FOR_AN_EXPORT: Room = { timeoutMs: 30_000, memoryMb: 512 };

/** The file took more than its room, or broke the reader. It would again, so don't try again. */
export class TooMuchToRead extends Error {}

export const readPageApart = (html: string, url: string, signal: AbortSignal, room = FOR_A_PAGE): Promise<PageFacts> => readApart('page', `${url}\n${html}`, signal, room);

/** One at a time, because each can take half a gigabyte. */
let last: Promise<unknown> = Promise.resolve();
export function readExportApart(file: string | Uint8Array, room = FOR_AN_EXPORT): Promise<ReadExport | NotAnExport> {
  const read = last.then(() => readApart<ReadExport | NotAnExport>('export', file, new AbortController().signal, room));
  last = read.catch(() => {});
  return read;
}

async function readApart<T>(what: 'page' | 'export', file: string | Uint8Array, signal: AbortSignal, { timeoutMs, memoryMb }: Room): Promise<T> {
  const args = [`--max-old-space-size=${memoryMb}`, '--experimental-strip-types', '--no-warnings=ExperimentalWarning', PROGRAM, what];
  try {
    return JSON.parse(String(await runProgram(process.execPath, args, { signal, timeoutMs, input: file }))) as T;
  } catch (err) {
    if (err instanceof ProgramFailed) throw new TooMuchToRead('it takes too much to read');
    throw err;
  }
}

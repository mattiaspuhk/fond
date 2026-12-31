/** Runs another program on a stranger's file: no environment to read secrets from, a time limit, and gone when we are. */
import { spawn, type ChildProcess } from 'node:child_process';

/** How ffmpeg ends after a signal it catches. */
const STOPPED = 255;
const running = new Set<ChildProcess>();
process.on('exit', () => { for (const child of running) child.kill('SIGKILL'); });

/** What went wrong, without the program's own messages, which can quote the video. */
export class ProgramFailed extends Error {
  /** It was stopped from outside: out of time, out of memory, or the server is shutting down. That says nothing about the file. */
  readonly stopped: boolean;
  constructor(message: string, stopped: boolean) {
    super(message);
    this.stopped = stopped;
  }
}

/**
 * Resolves with what the program wrote. Settles only after the program is gone, also when cancelled, so
 * that its files can be deleted.
 */
export function runProgram(name: string, args: string[], options: { signal: AbortSignal; timeoutMs: number; /** What it gets to read. */ input?: string | Uint8Array }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    options.signal.throwIfAborted();
    const child = spawn(name, args, { env: { PATH: process.env.PATH }, stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], signal: options.signal, timeout: options.timeoutMs, killSignal: 'SIGKILL' });
    if (child.pid !== undefined) running.add(child); // killing one that never started kills our whole process group
    const out: Buffer[] = [];
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (child.pid !== undefined) return; // it did start, and "close" follows
      // Our server's fault, not the file's, so never a ProgramFailed.
      reject(new Error(err.code === 'ENOENT' ? `${name} is not installed` : `${name} could not start: ${err.code ?? 'unknown'}`));
    });
    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk)); // there is none when the server has too many files open
    child.stdin?.on('error', () => {}).end(options.input); // it may be gone before it has read everything
    child.on('close', (code, killedBy) => {
      running.delete(child);
      if (options.signal.aborted) reject(new Error(`${name} was cancelled`));
      else if (code !== 0) reject(new ProgramFailed(`${name} stopped with ${killedBy ?? `code ${code}`}`, killedBy !== null || code === STOPPED));
      else resolve(Buffer.concat(out));
    });
  });
}

/**
 * Where a video lives while it's being read. Nothing outside these folders ever holds video, stills or
 * sound, and a folder goes away as soon as its reader is done, whatever happened.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'fond-video');
/** This process's folders that are in use. */
const open = new Set<string>();

/** Runs work with a folder of its own. work must not return before every program it started has stopped. */
export async function withTempFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
  mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(ROOT, `${process.pid}-`));
  open.add(folder);
  try {
    return await work(folder);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    open.delete(folder);
  }
}

/** Run when the worker starts: removes what a crashed or killed worker left behind. Returns how many folders. */
export function clearLeftovers(): number {
  let cleared = 0;
  for (const name of folders()) {
    const pid = Number(name.split('-')[0]);
    if (open.has(join(ROOT, name))) continue;
    // Another worker on this machine, or another program that got a dead worker's process ID. No job lasts this long.
    if (pid !== process.pid && isRunning(pid) && ageMs(join(ROOT, name)) < 2 * 3600_000) continue;
    rmSync(join(ROOT, name), { recursive: true, force: true });
    cleared++;
  }
  return cleared;
}

// The worker stops with process.exit(), which skips every finally that is still waiting.
process.on('exit', () => {
  for (const folder of open) rmSync(folder, { recursive: true, force: true });
});

function folders(): string[] {
  try {
    return readdirSync(ROOT);
  } catch {
    return [];
  }
}

function ageMs(folder: string): number {
  try {
    return Date.now() - statSync(folder).mtimeMs;
  } catch {
    return 0; // it was just removed
  }
}

function isRunning(pid: number): boolean {
  try {
    return pid > 0 && process.kill(pid, 0);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'; // running, as someone else
  }
}

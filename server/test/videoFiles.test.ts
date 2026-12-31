/** Getting a video, reading it on our own machine, and leaving nothing behind. ffmpeg runs for real; Meta's servers don't. */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeError } from '../src/lib/errors.ts';
import type { Usage } from '../src/pipeline/claude.ts';
import { downloadVideo, MAX_VIDEO_BYTES, NoVideo } from '../src/video/download.ts';
import { missingModels } from '../src/video/models.ts';
import { ProgramFailed, runProgram } from '../src/video/program.ts';
import { checkVideoTools, readVideo } from '../src/video/readVideo.ts';
import { inTurn, listen, readAnswer } from '../src/video/speech.ts';
import { pickDifferent, takeSound, takeStills } from '../src/video/stills.ts';
import { shorterThan, talkingIn } from '../src/video/talking.ts';
import { clearLeftovers, withTempFolder } from '../src/video/tempFiles.ts';

const LINK = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=10000000000000001&signature=FAKEsecret';
const CDN = 'https://scontent.xx.fbcdn.net/v/FAKE.mp4?sig=FAKEsecret';
const never = new AbortController().signal;
const ROOT = join(tmpdir(), 'fond-video');
const left = () => (existsSync(ROOT) ? readdirSync(ROOT).filter((f) => f.startsWith(`${process.pid}-`)) : []);
const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;

let folder: string;
beforeAll(() => { folder = mkdtempSync(join(tmpdir(), 'fond-test-')); });
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

type Answer = Response | Error | (() => Response);
const video = (body: BodyInit = 'FAKE video', headers: Record<string, string> = {}) => new Response(body, { headers: { 'content-type': 'video/mp4', ...headers } });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
/** Stands in for Meta's servers: gives these answers in order. */
function meta(...answers: Answer[]) {
  const asked: { url: string; method: string; redirect: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    init.signal?.throwIfAborted();
    asked.push({ url, method: init.method!, redirect: init.redirect! });
    const answer = answers.shift();
    if (!answer) throw new Error('Asked more often than expected');
    if (answer instanceof Error) throw answer;
    return typeof answer === 'function' ? answer() : answer;
  });
  return asked;
}
let n = 0;
async function download(signal = never, maxBytes?: number) {
  const file = join(folder, `download-${++n}`);
  const error = await downloadVideo(LINK, file, signal, maxBytes).then(() => undefined, (err: unknown) => err as Error);
  return { error, why: error instanceof NoVideo ? error.why : undefined, saved: existsSync(file) ? readFileSync(file, 'utf8') : undefined };
}

describe('downloading a video', () => {
  it('saves it, following redirects between Meta\'s media servers itself', async () => {
    const asked = meta(redirect(CDN), video('FAKE video'));
    expect(await download()).toEqual({ error: undefined, why: undefined, saved: 'FAKE video' });
    expect(asked).toEqual([{ url: LINK, method: 'GET', redirect: 'manual' }, { url: CDN, method: 'GET', redirect: 'manual' }]);
  });

  it.each([
    'https://www.instagram.com/accounts/login/', 'https://www.facebook.com/login/', 'https://www.tiktok.com/@a/video/1', 'https://example.com/video.mp4',
    'http://scontent.xx.fbcdn.net/v/FAKE.mp4', 'https://169.254.169.254/latest/meta-data/', 'https://scontent.xx.fbcdn.net:8443/v/FAKE.mp4', 'file:///etc/passwd',
  ])('never follows a redirect to %s, at the first step or a later one', async (elsewhere) => {
    const first = meta(redirect(elsewhere));
    expect((await download()).why).toBe('expired');
    expect(first).toHaveLength(1);
    const later = meta(redirect(CDN), redirect(elsewhere));
    expect((await download()).why).toBe('expired');
    expect(later).toHaveLength(2);
  });

  it('gives up on a link that keeps redirecting', async () => {
    const asked = meta(...Array.from({ length: 9 }, () => redirect(CDN)));
    expect((await download()).why).toBe('expired');
    expect(asked).toHaveLength(4);
  });

  it.each([400, 401, 403, 404, 410])('a link that answers %i has expired', async (status) => {
    meta(new Response('FAKE error page', { status }));
    expect((await download()).why).toBe('expired');
  });

  it.each([[408, 'status 408'], [429, 'status 429'], [500, 'status 500'], [503, 'status 503']])('%i is worth another try', async (status, message) => {
    meta(new Response('', { status }));
    const { error, why } = await download();
    expect(why).toBeUndefined();
    expect(error!.message).toBe(`Video download failed: ${message}`);
  });

  it('a page, a picture or an answer without a type is not a video', async () => {
    for (const type of ['text/html; charset=utf-8', 'image/jpeg', 'application/vnd.apple.mpegurl']) {
      meta(video('FAKE', { 'content-type': type }));
      expect(await download()).toMatchObject({ why: 'unusable', saved: undefined });
    }
    meta(new Response(new Blob(['FAKE'])));
    expect((await download()).why).toBe('unusable');
  });

  it('stops at the size limit, whether or not the server says how big the video is', async () => {
    expect(MAX_VIDEO_BYTES).toBe(100 * 1024 * 1024);
    meta(video('FAKE', { 'content-length': String(MAX_VIDEO_BYTES + 1) }));
    expect(await download()).toMatchObject({ why: 'unusable', saved: undefined });
    let sent = 0;
    const endless = new ReadableStream({ pull: (c) => { sent += 1000; c.enqueue(new Uint8Array(1000)); } });
    meta(video(endless));
    expect((await download(never, 5000)).why).toBe('unusable');
    expect(sent).toBeLessThan(10_000);
  });

  it('stops when the job is cancelled, also halfway', async () => {
    const stop = new AbortController();
    const asked = meta(video('FAKE'));
    stop.abort();
    expect((await download(stop.signal)).error!.message).toBe('Video download failed: cancelled');
    expect(asked).toHaveLength(0);
  });

  it('names a problem with our own disk, not the connection', async () => {
    meta(video());
    await expect(downloadVideo(LINK, join(folder, 'no-such-folder', 'video.mp4'), never)).rejects.toThrow('Video download failed: ENOENT');
  });

  it('never quotes the signed link in an error', async () => {
    const answers: Answer[] = [Object.assign(new TypeError(`fetch failed for ${LINK}`), { cause: { code: 'ECONNRESET' } }), new Response('', { status: 403 }), redirect(`https://www.instagram.com/?next=${LINK}`), new Response('', { status: 500 })];
    for (const answer of answers) {
      meta(answer);
      const { error } = await download();
      expect(`${error!.stack} ${describeError(error)} ${JSON.stringify(error)} ${String(error!.cause)}`).not.toContain('FAKEsecret');
    }
  });
});

describe('the folder a video lives in', () => {
  it('is gone after success and after an error', async () => {
    let inside = '';
    await withTempFolder(async (f) => { inside = f; writeFileSync(join(f, 'video.mp4'), 'FAKE'); });
    expect(existsSync(inside)).toBe(false);
    await expect(withTempFolder(async (f) => { inside = f; writeFileSync(join(f, 'video.mp4'), 'FAKE'); throw new Error('broken'); })).rejects.toThrow('broken');
    expect(existsSync(inside)).toBe(false);
  });

  const script = (code: string) => {
    const file = pathToFileURL(fileURLToPath(new URL('../src/video/tempFiles.ts', import.meta.url))).href;
    return spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings=ExperimentalWarning', '--input-type=module', '-e',
      `import { withTempFolder } from ${JSON.stringify(file)}; import { writeFileSync } from 'node:fs';
       withTempFolder(async (f) => { writeFileSync(f + '/video.mp4', 'FAKE'); process.stdout.write(f); await new Promise((r) => setTimeout(r, 50)); ${code}; await new Promise(() => setInterval(() => {}, 1000)); });`], { encoding: 'utf8' }).stdout;
  };

  it('is gone when the worker stops in the middle', () => {
    const path = script('process.exit(0)');
    expect(path).toContain('fond-video');
    expect(existsSync(path)).toBe(false);
  });

  it('is cleared at the next start if the worker was killed, and folders in use are left alone', async () => {
    const path = script("process.kill(process.pid, 'SIGKILL')");
    expect(existsSync(path)).toBe(true);
    const reused = join(ROOT, `${process.pid}-old`); // a container gives every worker the same process ID
    mkdirSync(reused, { recursive: true });
    await withTempFolder(async (mine) => {
      expect(clearLeftovers()).toBeGreaterThanOrEqual(2);
      expect(existsSync(mine)).toBe(true);
    });
    expect([existsSync(path), existsSync(reused)]).toEqual([false, false]);
  });

  it('is cleared when it is old, even if another program now has its process ID', () => {
    const [young, old] = [join(ROOT, `${process.ppid}-young`), join(ROOT, `${process.ppid}-old`)];
    for (const f of [young, old]) mkdirSync(f, { recursive: true });
    const hoursAgo = new Date(Date.now() - 3 * 3600_000);
    utimesSync(old, hoursAgo, hoursAgo);
    clearLeftovers();
    expect([existsSync(young), existsSync(old)]).toEqual([true, false]);
    rmSync(young, { recursive: true });
  });
});

describe('speech, one video at a time', () => {
  it('waits its turn, and a job cancelled while waiting leaves at once and never starts', async () => {
    const ran: string[] = [];
    let finish = () => {};
    const first = inTurn(never, () => { ran.push('first'); return new Promise<void>((resolve) => { finish = resolve; }); });
    const stop = new AbortController();
    const second = inTurn(stop.signal, async () => { ran.push('second'); });
    const third = inTurn(never, async () => { ran.push('third'); });
    const late = expect(inTurn(AbortSignal.abort(), async () => { ran.push('late'); })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop.abort();
    await expect(second).rejects.toThrow();
    await late;
    expect(ran).toEqual(['first']);
    finish();
    await Promise.all([first, third]);
    expect(ran).toEqual(['first', 'third']);
  });
});

describe('running another program', () => {
  it('hands it none of our secrets', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'FAKE secret');
    expect(String(await runProgram('env', [], { signal: never, timeoutMs: 5000 }))).toMatch(/^PATH=[^\n]*\n$/);
  });
  it('stops it when the job is cancelled or takes too long, and waits until it is gone', async () => {
    const stop = new AbortController();
    const started = Date.now();
    const running = runProgram('sleep', ['30'], { signal: stop.signal, timeoutMs: 60_000 });
    setTimeout(() => stop.abort(), 50);
    await expect(running).rejects.toThrow('cancelled');
    await expect(runProgram('sleep', ['30'], { signal: never, timeoutMs: 50 })).rejects.toThrow('SIGKILL');
    expect(Date.now() - started).toBeLessThan(5000);
    expect(spawnSync('pgrep', ['-P', String(process.pid), 'sleep'], { encoding: 'utf8' }).stdout).toBe('');
  });
  it('says so when the program is missing', async () => {
    await expect(runProgram('fond-no-such-program', [], { signal: never, timeoutMs: 5000 })).rejects.toThrow('fond-no-such-program is not installed');
  });
  it('a program that cannot start says nothing about the video', async () => {
    const locked = join(folder, 'locked');
    writeFileSync(locked, '', { mode: 0o600 });
    const error = await runProgram(locked, [], { signal: never, timeoutMs: 5000 }).catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(ProgramFailed);
    expect((error as Error).message).toContain('could not start: EACCES');
  });
  it('a server that has too many files open says so, and goes on', () => {
    const program = new URL('../src/video/program.ts', import.meta.url).href;
    const script = `import { openSync } from 'node:fs'; import { runProgram } from '${program}';
      const run = (input) => runProgram('true', [], { signal: new AbortController().signal, timeoutMs: 5000, input }).then(() => 'ran', (err) => err.message);
      const out = process.stdout, before = await run(); try { for (;;) openSync('/dev/null'); } catch {}
      const full = [await run(), await run('FAKE')]; out.write([before, ...full].join('\\n'));`;
    const { stdout } = spawnSync('sh', ['-c', 'ulimit -n 100; exec "$0" "$@"', process.execPath, '--experimental-strip-types', '--no-warnings=ExperimentalWarning', '--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(stdout.split('\n')).toEqual(['ran', 'true could not start: EMFILE', 'true could not start: EMFILE']);
  });
});

it('what was said never ends up in an error', () => {
  for (const output of ['{"lines":["FAKE quokka', 'FAKE quokka', '{"lines":"FAKE quokka"}']) {
    const error = (() => { try { return readAnswer(output); } catch (err) { return err as Error; } })();
    expect((error as Error).message).toBe('The speech program gave no usable answer');
    expect(`${(error as Error).stack}${String((error as Error).cause)}`).not.toContain('quokka');
  }
});

describe('choosing stills', () => {
  const frame = (fill: number, change?: (f: Uint8Array) => void) => { const f = new Uint8Array(108 * 192).fill(fill); change?.(f); return f; };
  it('keeps one of every scene and skips what looks the same', () => {
    expect(pickDifferent([0, 2, 0, 90, 90, 200, 3].map((v) => frame(v)), 40)).toEqual([0, 3, 5]);
  });
  it('notices new words on an unchanged background', () => {
    const words = (f: Uint8Array) => { for (let y = 100; y < 106; y++) for (let x = 30; x < 70; x += 2) f[y * 108 + x] = 255; };
    expect(pickDifferent([frame(90), frame(90), frame(90, words)], 40)).toEqual([0, 2]);
  });
  it('keeps the most different ones when there are too many', () => {
    expect(pickDifferent([0, 30, 60, 90, 250].map((v) => frame(v)), 2)).toEqual([0, 4]);
  });
});

describe('telling talking from singing', () => {
  const RATE = 100;
  const [talk, song, doubtful] = [{ talking: 0.8, singing: 0 }, { talking: 0.1, singing: 0.1 }, { talking: 0.3, singing: 0 }];
  /** Loud everywhere except at these moments, in seconds. */
  const sound = (seconds: number, ...quiet: number[]) => {
    const samples = new Float32Array(seconds * RATE).fill(0.5);
    for (const q of quiet) samples.fill(0, Math.round((q - 0.2) * RATE), Math.round((q + 0.2) * RATE));
    return samples;
  };
  /** Where each stretch starts and ends, in seconds. */
  const heard = (samples: Float32Array, windows: typeof talk[]) => talkingIn(samples, windows, RATE).map((s) => [s.byteOffset / 4 / RATE, (s.byteOffset / 4 + s.length) / RATE]);

  it('keeps talking, and drops singing and anything doubtful', () => {
    expect(heard(sound(5), [talk])).toEqual([[0, 5]]);
    expect(heard(sound(5), [song])).toEqual([]);
    expect(heard(sound(5), [doubtful])).toEqual([]);
    expect(heard(sound(5), [{ talking: 0.8, singing: 0.5 }])).toEqual([]); // rapping, or a song with spoken parts
  });
  it('keeps the talking before and after a song, and cuts where it is quiet', () => {
    const [before, after] = heard(sound(25, 9, 16), [talk, talk, song, talk, talk]);
    expect(before![0]).toBe(0);
    expect(before![1]).toBeCloseTo(9, 0);
    expect(after![0]).toBeCloseTo(16, 0);
    expect(after![1]).toBe(25);
  });
  it('does not break a sentence at one doubtful moment, but does at a sung one', () => {
    expect(heard(sound(15), [talk, doubtful, talk])).toEqual([[0, 15]]);
    expect(heard(sound(15), [talk, song, talk])).toHaveLength(2);
  });
  it('cuts long talking at quiet moments and loses nothing', () => {
    const samples = sound(70, 25, 48);
    const parts = shorterThan(samples, 28 * RATE, RATE);
    expect(parts.map((p) => Math.round(p.length / RATE))).toEqual([25, 23, 22]);
    expect(parts.reduce((sum, p) => sum + p.length, 0)).toBe(samples.length);
  });
});

describe.skipIf(!hasFfmpeg)('reading a real file with ffmpeg', () => {
  const make = (name: string, ...args: string[]) => { const file = join(folder, name); execFileSync('ffmpeg', ['-v', 'error', '-y', ...args, file]); return file; };
  const colours = (size = '360x640') => ['red', 'white', 'blue'].flatMap((c) => ['-f', 'lavfi', '-t', '1', '-i', `color=${c}:s=${size}:r=24`]);
  const joined = ['-filter_complex', '[0:v][1:v][2:v]concat=n=3[v]', '-map', '[v]', '-pix_fmt', 'yuv420p'];
  let silent: string;
  let beeping: string;
  beforeAll(() => {
    silent = make('silent.mp4', ...colours(), ...joined);
    beeping = make('beeping.mp4', ...colours(), '-f', 'lavfi', '-t', '3', '-i', 'sine=440', ...joined, '-map', '3:a');
  });
  const usage: Usage[] = [];
  const job = (signal = never) => ({ signal, recordUsage: async (u: Usage) => { usage.push(u); } });
  const serve = (file: string) => meta(video(readFileSync(file)));
  beforeEach(() => { usage.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it('gives one still for each scene, as JPEG, at the size it came in', async () => {
    const stills = await withTempFolder((f) => takeStills(silent, f, never));
    expect(stills.map((s) => Math.floor(s.at))).toEqual([0, 1, 2]);
    for (const { jpeg } of stills) expect(jpeg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(await withTempFolder(async (f) => { writeFileSync(join(f, 'a.jpg'), stills[0]!.jpeg); return String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(f, 'a.jpg')])).trim(); })).toBe('360,640');
  });

  it('makes a big video smaller and never asks for more than 40 stills', async () => {
    const flicker = make('flicker.mp4', '-f', 'lavfi', '-t', '20', '-i', 'testsrc2=s=1440x2560:r=3', '-pix_fmt', 'yuv420p');
    const stills = await withTempFolder((f) => takeStills(flicker, f, never));
    expect(stills.length).toBeLessThanOrEqual(40);
    await withTempFolder(async (f) => {
      writeFileSync(join(f, 'a.jpg'), stills[0]!.jpeg);
      expect(String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(f, 'a.jpg')])).trim()).toBe('720,1280');
    });
  });

  it('reads a video without sound, records what it cost, and leaves nothing behind', async () => {
    serve(silent);
    const { stills, speech, soundFailed } = await readVideo(LINK, job());
    expect([stills.length, speech, soundFailed]).toEqual([3, [], false]);
    expect(usage).toMatchObject([{ provider: 'railway', step: 'stills', model: 'ffmpeg', inputTokens: 0 }]);
    expect(usage[0]!.costUsd).toBeGreaterThan(0);
    expect(left()).toEqual([]);
  });

  it('keeps the stills when speech recognition breaks, and says so', async () => {
    vi.stubEnv('SPEECH_MODELS_DIR', join(folder, 'nowhere'));
    serve(beeping);
    expect(await readVideo(LINK, job())).toMatchObject({ speech: [], soundFailed: true, stills: { length: 3 } });
    expect(left()).toEqual([]);
  });

  it('a file that is no video, or a playlist pretending to be one, is unusable', async () => {
    const playlist = `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1.0,\nfile://${silent}\n#EXT-X-ENDLIST\n`;
    for (const body of ['not a video', playlist, `ffconcat version 1.0\nfile '${silent}'\n`]) {
      meta(video(body));
      await expect(readVideo(LINK, job())).rejects.toMatchObject({ why: 'unusable' });
    }
    expect(left()).toEqual([]);
  });

  it('opens mp4 and no other format, so that ffmpeg has less code to attack', async () => {
    serve(make('other.mkv', '-i', silent, '-c', 'copy'));
    await expect(readVideo(LINK, job())).rejects.toMatchObject({ why: 'unusable' });
    meta(video(readFileSync(make('picture.png', '-i', silent, '-frames:v', '1', '-update', '1'))));
    await expect(readVideo(LINK, job())).rejects.toMatchObject({ why: 'unusable' });
  });

  it('a video with sound only is unusable, and what trying cost is recorded', async () => {
    serve(make('sound.mp4', '-f', 'lavfi', '-t', '1', '-i', 'sine=440'));
    await expect(readVideo(LINK, job())).rejects.toMatchObject({ why: 'unusable' });
    expect(usage).toMatchObject([{ provider: 'railway', step: 'stills' }]);
    expect(left()).toEqual([]);
  });

  it('takes the right stills when the picture starts after the sound', async () => {
    const late = make('late.mp4', '-itsoffset', '1', ...colours(), '-f', 'lavfi', '-t', '4', '-i', 'anullsrc', ...joined, '-map', '3:a', '-shortest');
    const stills = await withTempFolder((f) => takeStills(late, f, never));
    const colour = async (jpeg: Buffer) => withTempFolder(async (f) => {
      writeFileSync(join(f, 'a.jpg'), jpeg);
      const [r, g, b] = execFileSync('ffmpeg', ['-v', 'error', '-i', join(f, 'a.jpg'), '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']);
      return r! > 200 && g! > 200 ? 'white' : r! > 200 ? 'red' : b! > 200 ? 'blue' : 'other';
    });
    expect(await Promise.all(stills.map((s) => colour(s.jpeg)))).toEqual(['red', 'white', 'blue']);
  });

  describe('when ffmpeg fails', () => {
    /** Stand-ins for ffmpeg and ffprobe that do what they're told. */
    const tools = (ffmpeg: string, ffprobe = 'echo 0') => {
      const bin = mkdtempSync(join(folder, 'bin-'));
      for (const [name, body] of [['ffmpeg', ffmpeg], ['ffprobe', ffprobe]]) writeFileSync(join(bin, name!), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      vi.stubEnv('PATH', `${bin}:${process.env.PATH}`);
    };
    it('is never asked to open more than one local mp4 file', async () => {
      const calls = join(folder, 'calls.txt');
      tools(`echo "$*" >> ${calls}; exit 1`, `echo "$*" >> ${calls}; echo 1`);
      await expect(withTempFolder((f) => takeStills(silent, f, never))).rejects.toMatchObject({ why: 'unusable' });
      await takeSound(silent, join(folder, 'calls.wav'), never);
      const lines = readFileSync(calls, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(3);
      for (const line of lines) expect(line).toMatch(new RegExp(`-protocol_whitelist file -f mov .*${silent}`));
    });
    it('on the file, the file is unusable, or its sound is', async () => {
      tools('exit 1');
      await expect(withTempFolder((f) => takeStills(silent, f, never))).rejects.toMatchObject({ why: 'unusable' });
      expect(await takeSound(silent, join(folder, 'broken.wav'), never)).toBe('broken');
    });
    it('because it was stopped, says nothing about the file, so the job is tried again', async () => {
      for (const stopped of ['kill -9 $$', 'exit 255']) {
        tools(stopped);
        await expect(withTempFolder((f) => takeStills(silent, f, never))).rejects.toBeInstanceOf(ProgramFailed);
        await expect(takeSound(silent, join(folder, 'stopped.wav'), never)).rejects.toBeInstanceOf(ProgramFailed);
      }
    });
  });

  it('leaves nothing behind when the job is cancelled halfway', async () => {
    const long = make('long.mp4', '-f', 'lavfi', '-t', '60', '-i', 'testsrc2=s=720x1280:r=30', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast');
    const stop = new AbortController();
    serve(long);
    const reading = readVideo(LINK, job(stop.signal));
    await vi.waitFor(() => expect(left()).toHaveLength(1));
    setTimeout(() => stop.abort(), 200);
    await expect(reading).rejects.toThrow('cancelled');
    expect(left()).toEqual([]);
  });

  it('the worker refuses to start reading videos without the speech models', async () => {
    vi.stubEnv('SPEECH_MODELS_DIR', join(folder, 'nowhere'));
    await expect(checkVideoTools()).rejects.toThrow('Run pnpm models');
  });

  it.skipIf(process.platform !== 'darwin' || missingModels().length > 0)('writes down what is said and not what is sung', async () => {
    const say = async (voice: string, words: string) => {
      execFileSync('say', ['-v', voice, '-o', join(folder, `${voice}.aiff`), words]);
      const wav = join(folder, `${voice}.wav`);
      const mp4 = make(`${voice}.mp4`, '-f', 'lavfi', '-t', '8', '-i', 'color=red:s=360x640', '-i', join(folder, `${voice}.aiff`), '-pix_fmt', 'yuv420p');
      expect(await takeSound(mp4, wav, never)).toBe('saved');
      return listen(wav, never);
    };
    const [spoken, sung] = await Promise.all([say('Daniel', 'The Crooked Spoon in Bristol has the best cardamom buns.'), say('Cellos', 'Meet me at the Blue Heron Cafe, down in old Savannah.')]);
    expect(spoken.lines.join(' ')).toMatch(/Crooked Spoon in Bristol/i);
    expect(spoken.cpuSeconds).toBeGreaterThan(0);
    expect(sung.lines).toEqual([]);
  }, 60_000);
});

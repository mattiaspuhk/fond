/**
 * pnpm models
 *
 * Downloads the speech models, about 1.1 GB on disk, into server/models or SPEECH_MODELS_DIR. Does nothing
 * when they're already there. Run it once on a Mac, and in the build on a server. Needs curl and tar.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DOWNLOADS, missingModels, modelsFolder } from '../src/video/models.ts';

const folder = modelsFolder();
mkdirSync(folder, { recursive: true });
const missing = missingModels(folder);
for (const { url, sha256, keep } of DOWNLOADS) {
  if (!keep.some((file) => missing.includes(file))) continue;
  console.log(`Downloading ${basename(url)}`);
  const work = mkdtempSync(join(folder, 'download-')); // on the same disk, so that moving is instant
  try {
    const file = join(work, basename(url));
    execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', '--output', file, url], { stdio: 'inherit' });
    const hash = createHash('sha256');
    await pipeline(createReadStream(file), hash);
    if (hash.digest('hex') !== sha256) throw new Error(`${basename(url)} is not the file we expected`);
    if (file.endsWith('.tar.bz2')) execFileSync('tar', ['-xjf', file, '-C', work, '--strip-components', '1']);
    for (const name of keep) renameSync(join(work, name), join(folder, name));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
console.log(`Speech models are in ${folder}`);

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIXTURE_TEST_SECRET } from '../src/lib/fixtureSecret.ts';
import { verifySignature } from '../src/meta/signature.ts';

// Once pnpm report:dm has run on real deliveries, every recorded fixture must verify
// with the test secret, so later pieces can replay them through the real webhook route.
const dir = new URL('../fixtures/dm-test/', import.meta.url).pathname;
const sigFile = dir + 'signatures.json';

describe.skipIf(!existsSync(sigFile))('recorded DM fixtures', () => {
  it('are signed with the fixture test secret', () => {
    const sigs = JSON.parse(readFileSync(sigFile, 'utf8')) as Record<string, string>;
    for (const [file, sig] of Object.entries(sigs)) {
      if (file.startsWith('_')) continue;
      expect(verifySignature(readFileSync(dir + file), sig, FIXTURE_TEST_SECRET), file).toBe(true);
    }
  });

  it('contain no real sender IDs', () => {
    const csv = readFileSync(dir + 'report.csv', 'utf8');
    for (const line of csv.split('\n').slice(1).filter(Boolean)) expect(line.split(',')[2]).toMatch(/^(FAKE_IGSID_\d+)?$/);
  });
});

import { describe, expect, it } from 'vitest';
import { signBody, verifySignature } from '../src/meta/signature.ts';

const secret = 'known-secret';
const body = new TextEncoder().encode('{"object":"instagram","entry":[]}');

describe('verifySignature', () => {
  it('passes a known body and secret', () => {
    // Known answer, so the test does not only compare our code with itself.
    // Computed separately with: printf '%s' '<body>' | openssl dgst -sha256 -hmac known-secret
    const known = 'sha256=3fc6bf6d0086b5aacc98d9dc8598275d1643e3d88b8f7a3a1bb223a98cda7eda';
    expect(signBody(body, secret)).toBe(known);
    expect(verifySignature(body, known, secret)).toBe(true);
  });

  it('fails when one byte of the body changes', () => {
    const header = signBody(body, secret);
    const changed = new Uint8Array(body);
    changed[5] = changed[5]! ^ 1;
    expect(verifySignature(changed, header, secret)).toBe(false);
  });

  it('fails with a missing or malformed header', () => {
    expect(verifySignature(body, undefined, secret)).toBe(false);
    expect(verifySignature(body, '', secret)).toBe(false);
    expect(verifySignature(body, 'sha1=abc', secret)).toBe(false);
    expect(verifySignature(body, 'sha256=zz', secret)).toBe(false);
  });

  it('fails with the wrong secret', () => {
    expect(verifySignature(body, signBody(body, 'other'), secret)).toBe(false);
  });

  it('accepts an upper-case hex digest', () => {
    expect(verifySignature(body, signBody(body, secret).toUpperCase().replace('SHA256=', 'sha256='), secret)).toBe(true);
  });
});

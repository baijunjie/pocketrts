import { describe, expect, it } from 'vitest';
import { sha256 } from '../src/sha256.js';

describe('sha256', () => {
  it('matches the standard test vectors', async () => {
    expect(sha256('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sha256('a'.repeat(1000))).toBe('41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
    // Multi-byte characters and block-boundary lengths: compare with Web Crypto
    for (const text of ['€✓', 'pässwörd🙂', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64)]) {
      const ref = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
      expect(sha256(text), text).toBe(Array.from(ref, b => b.toString(16).padStart(2, '0')).join(''));
    }
  });
});

describe('sha256 inputs', () => {
  it('same input same output, different input different output; empty and salted inputs differ', () => {
    expect(sha256('salt' + 'pw')).toBe(sha256('saltpw'));
    expect(sha256('saltpw')).not.toBe(sha256('saltpx'));
    expect(sha256('abc')).toHaveLength(64);
    expect(sha256('')).not.toBe(sha256(' '));
  });
});

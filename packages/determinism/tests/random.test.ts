import { describe, expect, it } from 'vitest';
import { fbm, hash2, RNG, smooth, vnoise } from '../src/index.js';

describe('RNG', () => {
  it('produces a fixed sequence for a seed', () => {
    const r = new RNG(42);
    expect(Array.from({ length: 5 }, () => r.next())).toEqual([
      0.6011037519201636, 0.44829055899754167, 0.8524657934904099, 0.6697340414393693, 0.17481389874592423,
    ]);
  });

  it('two generators with the same seed agree; seed 0 behaves as seed 1; seeds are taken modulo 2^32', () => {
    const a = new RNG(7), b = new RNG(7);
    for (let i = 0; i < 1000; i++) expect(a.next()).toBe(b.next());
    expect(new RNG(0).next()).toBe(new RNG(1).next());
    expect(new RNG(2 ** 32 + 5).next()).toBe(new RNG(5).next());
  });

  it('keeps the mulberry32 sequence after millions of draws', () => {
    const rng = new RNG(73);
    const draws = 5_000_000;
    for (let i = 0; i < draws; i++) rng.next();
    // Jump to the same point with exact integer arithmetic, including the wrap at 32 bits.
    const state = Number(BigInt.asUintN(32, 73n + BigInt(draws) * 0x6d2b79f5n));
    const resumed = new RNG(state);
    for (let i = 0; i < 8; i++) expect(rng.next()).toBe(resumed.next());
  });

  it('next is in [0, 1); range, int and pick stay in their ranges and reach both ends of int', () => {
    const r = new RNG(3);
    const seen = new Set<number>();
    for (let i = 0; i < 5000; i++) {
      const x = r.next();
      expect(x >= 0 && x < 1).toBe(true);
      const y = r.range(-2, 3);
      expect(y >= -2 && y < 3).toBe(true);
      const k = r.int(1, 4);
      expect(Number.isInteger(k) && k >= 1 && k <= 4).toBe(true);
      seen.add(k);
      expect(['a', 'b', 'c']).toContain(r.pick(['a', 'b', 'c']));
    }
    expect([...seen].sort()).toEqual([1, 2, 3, 4]);
  });
});

describe('noise', () => {
  it('hash2, vnoise and fbm give fixed values', () => {
    expect(hash2(3, -7, 11)).toBe(0.055276594357565045);
    expect(vnoise(1.25, 2.5, 9)).toBe(0.6254745990263473);
    expect(fbm(3.3, 4.4, 5, 4)).toBe(0.48487461772776647);
  });

  it('vnoise equals hash2 at lattice points and stays in [0, 1) between them', () => {
    for (let x = -3; x <= 3; x++) for (let y = -3; y <= 3; y++) expect(vnoise(x, y, 4)).toBe(hash2(x, y, 4));
    for (let k = 0; k < 2000; k++) {
      const v = vnoise(k * 0.173, k * 0.311, 8);
      expect(v >= 0 && v < 1).toBe(true);
    }
  });

  it('fbm with one octave is vnoise; more octaves stay in [0, 1)', () => {
    expect(fbm(2.7, 1.1, 6, 1)).toBe(vnoise(2.7, 1.1, 6));
    for (let k = 0; k < 500; k++) {
      const v = fbm(k * 0.37, k * 0.19, 2, 5);
      expect(v >= 0 && v < 1).toBe(true);
    }
  });
});

describe('smooth', () => {
  it('clamps outside [0, 1] and follows 3t² − 2t³ inside', () => {
    expect(smooth(-1)).toBe(0);
    expect(smooth(0)).toBe(0);
    expect(smooth(0.5)).toBe(0.5);
    expect(smooth(0.25)).toBe(0.15625);
    expect(smooth(1)).toBe(1);
    expect(smooth(2)).toBe(1);
  });
});

it('rejects invalid octave counts', () => {
  for (const n of [0, -1, 1.5, NaN, Infinity]) expect(() => fbm(1, 2, 3, n)).toThrow(RangeError);
  expect(fbm(1, 2, 3, 1025)).toBe(fbm(1, 2, 3, 1022));
});

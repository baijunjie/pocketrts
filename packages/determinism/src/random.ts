/**
 * Seeded randomness and noise built only from 32-bit integer operations, so every engine produces the same sequence.
 */

/** Reproducible pseudo-random numbers (mulberry32). A seed of 0 is treated as 1. */
export class RNG {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  /** Uniform in [0, 1), a multiple of 2^-32. */
  next(): number {
    // Keep the state in one word before repeated additions exceed integer precision.
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  /** Uniform in [a, b). */
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  /** Uniform integer in the closed range [a, b]. */
  int(a: number, b: number): number {
    return a + Math.floor(this.next() * (b - a + 1));
  }
  /** A uniformly chosen element; the array must not be empty. */
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
}

/** Hash of an integer lattice point and a seed, in [0, 1). Non-integer coordinates are truncated. */
export function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 2D value noise in [0, 1): `hash2` at the lattice corners, blended with smoothstep weights. */
export function vnoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x), yi = Math.floor(y);
  const fx = x - xi, fy = y - yi;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * Fractal value noise in [0, 1): `octaves` layers of `vnoise`, each at twice the frequency and half the amplitude of
 * the previous one, normalized by the total amplitude. Layer `o` uses seed `seed + o * 101`.
 */
export function fbm(x: number, y: number, seed: number, octaves: number): number {
  if (!Number.isSafeInteger(octaves) || octaves < 1) throw new RangeError('octaves must be a positive integer');
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    if (!Number.isFinite(x * freq) || !Number.isFinite(y * freq)) break;
    sum += amp * vnoise(x * freq, y * freq, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

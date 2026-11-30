import { describe, expect, it } from 'vitest';
import { dmath, mathFingerprint, RNG } from '../src/index.js';

const view = new DataView(new ArrayBuffer(8));
/** Position of a float on the number line: neighbouring floats differ by 1 */
function ordinal(x: number): bigint {
  view.setFloat64(0, x);
  const b = view.getBigInt64(0);
  return b < 0n ? -(b & 0x7fffffffffffffffn) : b;
}
function ulps(a: number, b: number): number {
  const d = ordinal(a) - ordinal(b);
  return Number(d < 0n ? -d : d);
}

/** Largest ulp distance from the reference (Node's Math; V8 also uses fdlibm) over random samples */
function worst(f: (a: number, b: number) => number, g: (a: number, b: number) => number, gen: (r: RNG) => [number, number], n = 100000): number {
  const r = new RNG(99);
  let w = 0;
  for (let i = 0; i < n; i++) {
    const [a, b] = gen(r);
    w = Math.max(w, ulps(f(a, b), g(a, b)));
  }
  return w;
}

describe('dmath', () => {
  it('stays within the error bounds stated in the file header', () => {
    expect(worst(dmath.sin, Math.sin, r => [r.range(-2e4, 2e4), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.cos, Math.cos, r => [r.range(-2e4, 2e4), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.sin, Math.sin, r => [r.range(-4, 4), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.cos, Math.cos, r => [r.range(-4, 4), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.tan, Math.tan, r => [r.range(-4, 4), 0])).toBeLessThanOrEqual(2);
    expect(worst(dmath.atan2, Math.atan2, r => [r.range(-2000, 2000), r.range(-2000, 2000)])).toBeLessThanOrEqual(1);
    expect(worst(dmath.atan2, Math.atan2, r => [r.range(-1, 1) * 10 ** r.range(-5, 5), r.range(-1, 1) * 10 ** r.range(-5, 5)])).toBeLessThanOrEqual(1);
    expect(worst(dmath.exp, Math.exp, r => [r.range(-700, 700), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.log, Math.log, r => [10 ** r.range(-300, 300), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.log, Math.log, r => [r.range(0.95, 1.05), 0])).toBeLessThanOrEqual(1);
    expect(worst(dmath.hypot, Math.hypot, r => [r.range(-2000, 2000), r.range(-2000, 2000)])).toBeLessThanOrEqual(2);
    // Integer exponents: relative error at most |y|·2^-52
    const r = new RNG(5);
    for (let i = 0; i < 20000; i++) {
      const x = r.range(0.5, 2), y = r.int(-30, 30);
      expect(Math.abs(dmath.pow(x, y) / Math.pow(x, y) - 1)).toBeLessThanOrEqual(Math.max(1, Math.abs(y)) * 2 ** -52);
      const yf = r.range(-20, 20);
      expect(Math.abs(dmath.pow(x, yf) / Math.pow(x, yf) - 1)).toBeLessThanOrEqual((Math.abs(yf * Math.log(x)) + 1) * 2 ** -52);
    }
  });

  it('follows the same special-value conventions as Math', () => {
    for (const [y, x] of [[0, 0], [-0, 0], [0, -0], [-0, -0], [0, -1], [-0, -1], [0, 1], [-0, 1], [1, 0], [-1, 0], [1, -0], [Infinity, 1], [1, -Infinity], [-1, Infinity], [Infinity, -Infinity], [NaN, 1]]) {
      expect(Object.is(dmath.atan2(y, x), Math.atan2(y, x)), `atan2(${y}, ${x})`).toBe(true);
    }
    for (const x of [0, -0, 1e-300, NaN, Infinity, -Infinity]) {
      expect(Object.is(dmath.sin(x), Math.sin(x)), `sin(${x})`).toBe(true);
      expect(Object.is(dmath.cos(x), Math.cos(x)), `cos(${x})`).toBe(true);
      expect(Object.is(dmath.tan(x), Math.tan(x)), `tan(${x})`).toBe(true);
    }
    for (const x of [0, 1, 5e-324, 1e-310, 1e308, Infinity, -1, NaN]) expect(Object.is(dmath.log(x), Math.log(x)), `log(${x})`).toBe(true);
    for (const x of [0, -0, 1000, -1000, Infinity, -Infinity, NaN]) expect(Object.is(dmath.exp(x), Math.exp(x)), `exp(${x})`).toBe(true);
    expect(ulps(dmath.exp(-740), Math.exp(-740))).toBeLessThanOrEqual(1);
    expect(dmath.pow(3, 0)).toBe(1);
    expect(dmath.pow(-2, 3)).toBe(-8);
    expect(dmath.pow(2, -2)).toBe(0.25);
    expect(dmath.pow(0, 1.5)).toBe(0);
    expect(dmath.pow(-2, 0.5)).toBeNaN();
    expect(dmath.hypot(3, 4)).toBe(5);
  });

  it('gives the same bits for the same input: the fingerprint over fixed samples does not change', () => {
    // Results depend only on IEEE 754 arithmetic, square root and rounding, identical on every engine. Update this
    // deliberately when the algorithm changes: every game's checksums change with it
    expect(mathFingerprint()).toBe('d71ccbc0');
  });
});

describe('dmath: agreement with the mathematical definitions', () => {
  const close = (a: number, b: number, tol = 1e-15): void => {
    expect(Math.abs(a - b)).toBeLessThanOrEqual(tol * Math.max(1, Math.abs(b)));
  };

  it('trigonometric values at quadrant boundaries and common angles', () => {
    const PI = Math.PI;
    expect(dmath.sin(0)).toBe(0);
    expect(dmath.cos(0)).toBe(1);
    close(dmath.sin(PI / 2), 1);
    close(dmath.cos(PI / 2), 0, 1e-15);
    close(dmath.sin(PI), 0, 2e-16);
    expect(dmath.cos(PI)).toBeCloseTo(-1, 15);
    close(dmath.sin(-PI / 2), -1);
    close(dmath.sin(PI / 6), 0.5);
    close(dmath.cos(PI / 3), 0.5);
    close(dmath.tan(PI / 4), 1);
    close(dmath.tan(-PI / 4), -1);
    // Reduction across many periods: integer multiples of 2π
    close(dmath.sin(100 * PI + PI / 2), 1, 1e-13);
    close(dmath.cos(-100 * PI), 1, 1e-13);
  });

  it('sin is odd and cos even (bit for bit), sin² + cos² = 1, signs are right in every quadrant', () => {
    const r = new RNG(3);
    for (let i = 0; i < 2000; i++) {
      const x = r.range(-1000, 1000);
      expect(Object.is(dmath.sin(-x), -dmath.sin(x))).toBe(true);
      expect(dmath.cos(-x)).toBe(dmath.cos(x));
      close(dmath.sin(x) ** 2 + dmath.cos(x) ** 2, 1, 4e-16);
    }
    for (let q = 0; q < 4; q++) {
      const a = (q + 0.5) * (Math.PI / 2);
      expect(Math.sign(dmath.sin(a))).toBe(q < 2 ? 1 : -1);
      expect(Math.sign(dmath.cos(a))).toBe(q === 0 || q === 3 ? 1 : -1);
      expect(Math.sign(dmath.tan(a))).toBe(q === 0 || q === 2 ? 1 : -1);
    }
  });

  it('atan2: the eight directions and quadrant boundaries, odd in y, heading round trips', () => {
    const PI = Math.PI;
    close(dmath.atan2(0, 1), 0);
    close(dmath.atan2(1, 0), PI / 2);
    close(dmath.atan2(0, -1), PI);
    close(dmath.atan2(-1, 0), -PI / 2);
    close(dmath.atan2(1, 1), PI / 4);
    close(dmath.atan2(1, -1), (3 * PI) / 4);
    close(dmath.atan2(-1, -1), (-3 * PI) / 4);
    close(dmath.atan2(-1, 1), -PI / 4);
    expect(Object.is(dmath.atan2(-0, -1), -PI)).toBe(true);
    const r = new RNG(11);
    for (let i = 0; i < 2000; i++) {
      const a = r.range(-PI, PI), len = r.range(0.01, 5000);
      const back = dmath.atan2(len * Math.sin(a), len * Math.cos(a));
      // ±π are the same heading at the seam
      const d = Math.abs(back - a);
      expect(Math.min(d, Math.abs(d - 2 * PI))).toBeLessThan(1e-12);
      expect(dmath.atan2(-len * Math.sin(a), len * Math.cos(a))).toBe(-dmath.atan2(len * Math.sin(a), len * Math.cos(a)));
    }
  });

  it('exp and log are inverse on their domain and hit known values', () => {
    expect(dmath.exp(0)).toBe(1);
    expect(dmath.log(1)).toBe(0);
    close(dmath.exp(1), Math.E);
    close(dmath.log(Math.E), 1);
    close(dmath.log(10), 2.302585092994046);
    close(dmath.exp(-1), 1 / Math.E);
    expect(dmath.log(0)).toBe(-Infinity);
    expect(dmath.exp(-Infinity)).toBe(0);
    expect(dmath.exp(Infinity)).toBe(Infinity);
    expect(dmath.log(Infinity)).toBe(Infinity);
    expect(dmath.log(-1)).toBeNaN();
    const r = new RNG(21);
    for (let i = 0; i < 2000; i++) {
      const x = r.range(-50, 50);
      expect(Math.abs(dmath.log(dmath.exp(x)) - x)).toBeLessThan(1e-13);
    }
  });

  it('pow: known values for integer and fractional exponents, negative and zero exponents, powers of 0', () => {
    expect(dmath.pow(2, 10)).toBe(1024);
    expect(dmath.pow(10, -2)).toBeCloseTo(0.01, 15);
    expect(dmath.pow(-3, 3)).toBe(-27);
    expect(dmath.pow(-3, 2)).toBe(9);
    expect(dmath.pow(5, 0)).toBe(1);
    expect(dmath.pow(0, 0)).toBe(1);
    expect(dmath.pow(NaN, 0)).toBe(1);
    expect(dmath.pow(0, -1)).toBe(Infinity);
    expect(dmath.pow(0, 2)).toBe(0);
    close(dmath.pow(2, 0.5), Math.SQRT2);
    close(dmath.pow(27, 1 / 3), 3, 1e-15);
    close(dmath.pow(1.035, 20), 1.989788, 1e-6);
    expect(dmath.pow(4, NaN)).toBeNaN();
    expect(dmath.pow(-4, 0.5)).toBeNaN();
  });

  it('hypot: Pythagorean triples, sign-independent, with 0 and Infinity', () => {
    expect(dmath.hypot(3, 4)).toBe(5);
    expect(dmath.hypot(-3, 4)).toBe(5);
    expect(dmath.hypot(-3, -4)).toBe(5);
    expect(dmath.hypot(0, 0)).toBe(0);
    expect(dmath.hypot(0, -7)).toBe(7);
    expect(dmath.hypot(Infinity, 1)).toBe(Infinity);
    expect(dmath.hypot(-Infinity, 1)).toBe(Infinity);
    expect(dmath.hypot(NaN, 1)).toBeNaN();
    expect(dmath.hypot(5, 12)).toBe(13);
  });

  it('does not borrow the engine Math functions: with them replaced by throwing stubs the results are bit-identical', () => {
    const names = ['sin', 'cos', 'tan', 'atan', 'atan2', 'asin', 'acos', 'exp', 'expm1', 'log', 'log1p', 'log2', 'log10', 'pow', 'hypot', 'cbrt', 'sinh', 'cosh', 'tanh'] as const;
    const run = (): number[] => {
      const out: number[] = [];
      const r = new RNG(77);
      for (let i = 0; i < 300; i++) {
        const a = r.range(-50, 50), b = r.range(0.1, 50);
        out.push(dmath.sin(a), dmath.cos(a), dmath.tan(a), dmath.atan2(a, b), dmath.exp(a / 10), dmath.log(b), dmath.pow(b, a / 7), dmath.pow(b, r.int(-8, 8)), dmath.hypot(a, b));
      }
      return out;
    };
    const base = run();
    const m = Math as unknown as Record<string, unknown>;
    const saved = new Map<string, unknown>();
    for (const n of names) {
      saved.set(n, m[n]);
      m[n] = () => { throw new Error(`dmath called Math.${n}`); };
    }
    try {
      expect(run()).toEqual(base);
    } finally {
      for (const [n, f] of saved) m[n] = f;
    }
  });
});

describe('dmath: special values agree with Math (behaviour as ECMAScript specifies)', () => {
  it('pow: negative base with ±Infinity exponent, or ±Infinity base, matches Math.pow', () => {
    for (const [x, y] of [[-2, Infinity], [-2, -Infinity], [-0.5, Infinity], [-0.5, -Infinity], [-Infinity, 0.5], [-Infinity, -0.5], [-Infinity, 1.5], [-Infinity, 3], [-Infinity, -3], [Infinity, 0.5], [Infinity, -0.5]]) {
      expect(Object.is(dmath.pow(x, y), Math.pow(x, y)), `pow(${x}, ${y})`).toBe(true);
    }
  });

  it('pow: integer exponents above 1024 take their sign from parity for a negative base (pow(-1, 1075) = -1), not NaN', () => {
    expect(dmath.pow(-1, 1075)).toBe(-1);
    expect(dmath.pow(-1, 1076)).toBe(1);
    expect(dmath.pow(-1, -1075)).toBe(-1);
  });

  it('pow: results in the subnormal range are subnormal, not 0 (pow(2, -1024) = 2^-1024)', () => {
    expect(dmath.pow(2, -1024)).toBe(Math.pow(2, -1024));
    expect(dmath.pow(2, -1060)).toBe(Math.pow(2, -1060));
  });

  it('hypot: Infinity when one side is ±Infinity and the other NaN (ECMAScript convention)', () => {
    expect(dmath.hypot(Infinity, NaN)).toBe(Infinity);
    expect(dmath.hypot(NaN, -Infinity)).toBe(Infinity);
  });
});

describe('dmath: pow and hypot edge cases', () => {
  it('special values match Math bit for bit: signed zeros, ±Infinity, NaN, exponents past the square-and-multiply range, parity of negative bases', () => {
    const vals = [0, -0, 1, -1, 0.5, -0.5, 2, -2, 3, -3, 1.5, -1.5, 0.25, Infinity, -Infinity, NaN, 1024, -1024, 1025, -1025, 1075, -1075, 2 ** 31, -(2 ** 31),
      2 ** 53, 2 ** 54, 1e300, -1e300, 5e-324];
    const bad: string[] = [];
    for (const x of vals) {
      for (const y of vals) {
        const a = dmath.pow(x, y), b = Math.pow(x, y);
        // Finite results may differ by a few ulp (exp·log path); special values and signs must agree
        const same = Object.is(a, b) || (Number.isFinite(a) && Number.isFinite(b) && b !== 0 && Math.abs(a / b - 1) <= 1e-12);
        if (!same) bad.push(`pow(${x}, ${y}) = ${a}, Math gives ${b}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('pow: specific values', () => {
    expect(Object.is(dmath.pow(-0, 3), -0)).toBe(true);
    expect(Object.is(dmath.pow(-0, 2), 0)).toBe(true);
    expect(dmath.pow(-0, -3)).toBe(-Infinity);
    expect(dmath.pow(0, -2)).toBe(Infinity);
    expect(dmath.pow(-Infinity, 3)).toBe(-Infinity);
    expect(dmath.pow(-Infinity, 2)).toBe(Infinity);
    expect(Object.is(dmath.pow(-Infinity, -3), -0)).toBe(true);
    expect(dmath.pow(1, Infinity)).toBeNaN();
    expect(dmath.pow(-1, -Infinity)).toBeNaN();
    expect(dmath.pow(0.5, -Infinity)).toBe(Infinity);
    expect(dmath.pow(2, -Infinity)).toBe(0);
    expect(dmath.pow(-2, 1025)).toBe(-Infinity);
    expect(dmath.pow(-2, 1026)).toBe(Infinity);
    expect(Object.is(dmath.pow(-2, -1075), -0)).toBe(true);
    expect(dmath.pow(-2, -1076)).toBe(0);
    expect(dmath.pow(2, -1074)).toBe(5e-324);
    expect(dmath.pow(2, -1075)).toBe(0);
  });

  it('ordinary inputs give the same bits as the plain algorithm (square-and-multiply, exp·log)', () => {
    // Reference: square-and-multiply for integer exponents with |y| ≤ 1024 (reciprocal for negative ones), special
    // cases for 0 and negative bases, exp(y·log x) otherwise
    const plain = (x: number, y: number): number => {
      if (y === 0) return 1;
      if (x !== x || y !== y) return NaN;
      if (y === Math.floor(y) && y >= -1024 && y <= 1024) {
        let n = y < 0 ? -y : y, b = x, r = 1;
        while (n > 0) {
          if (n & 1) r *= b;
          n >>= 1;
          if (n) b *= b;
        }
        return y < 0 ? 1 / r : r;
      }
      if (x === 0) return y > 0 ? 0 : Infinity;
      if (x < 0) return NaN;
      return dmath.exp(y * dmath.log(x));
    };
    const r = new RNG(123);
    for (let i = 0; i < 30000; i++) {
      const x = i % 5 === 0 ? -r.range(0.2, 5) : r.range(0.05, 20), y = i % 2 ? r.int(-40, 40) : r.range(-12, 12);
      if (x < 0 && y !== Math.floor(y)) continue;
      expect(Object.is(dmath.pow(x, y), plain(x, y)), `pow(${x}, ${y})`).toBe(true);
    }
    for (let i = 0; i < 20000; i++) {
      const a = r.range(-3000, 3000), b = r.range(-3000, 3000);
      expect(dmath.hypot(a, b)).toBe(Math.sqrt(a * a + b * b));
    }
  });

  it('hypot: Infinity whenever one side is ±Infinity (even with NaN on the other); NaN with one NaN and one finite side', () => {
    for (const inf of [Infinity, -Infinity]) {
      for (const o of [0, 1, -5, NaN, Infinity, -Infinity]) {
        expect(dmath.hypot(inf, o)).toBe(Infinity);
        expect(dmath.hypot(o, inf)).toBe(Infinity);
      }
    }
    expect(dmath.hypot(NaN, 3)).toBeNaN();
    expect(dmath.hypot(3, NaN)).toBeNaN();
  });
});

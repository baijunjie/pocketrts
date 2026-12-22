/**
 * Deterministic replacements for the Math functions whose results differ between JavaScript engines
 * (sin, cos, tan, atan2, exp, log, pow, hypot).
 *
 * ECMAScript only requires Math.sin and friends to be "approximations", and V8, JavaScriptCore and SpiderMonkey each
 * use their own implementation, which often differ in the last bit. A lockstep simulation must be bit-identical on
 * every peer, so these are rewritten after fdlibm using only + − × ÷, Math.sqrt and rounding (IEEE 754 requires those
 * to be correctly rounded, so every engine agrees). Float bits are read and written through a DataView (integer
 * operations, independent of byte order).
 *
 * Error bounds (against Node's Math, checked by random sampling in the tests; fdlibm itself is within 1 ulp of the
 * true value):
 * - sin, cos: at most 1 ulp (sampled up to |x| ≤ 20 000); past |x| > 2^20·π/2 (about 1.65 million) the argument
 *   reduction is no longer exact and extreme finite arguments can give NaN
 * - tan: at most 2 ulp (sin ÷ cos)
 * - atan2: at most 1 ulp
 * - exp, log: at most 1 ulp
 * - pow: square-and-multiply for integer exponents with |y| < 2^31, relative error at most |y|·2^-52;
 *   otherwise exp(y·log x), relative error at most (|y·ln x| + 1)·2^-52
 * - hypot: sqrt(x² + y²), at most 2 ulp when the squares and their sum neither overflow nor underflow
 * Special values (NaN, ±Infinity, signed zeros) follow the ECMAScript conventions of the Math function of the same name.
 */

const view = new DataView(new ArrayBuffer(8));

function hiWord(x: number): number {
  view.setFloat64(0, x);
  return view.getInt32(0);
}

function withHiWord(x: number, hi: number): number {
  view.setFloat64(0, x);
  view.setInt32(0, hi);
  return view.getFloat64(0);
}

// ---- Trigonometry: reduce the argument to [-π/4, π/4], then polynomials (fdlibm k_sin / k_cos / e_rem_pio2) ----

const INV_PIO2 = 6.36619772367581382433e-01;
const PIO2_1 = 1.57079632673412561417e+00;
const PIO2_2 = 6.07710050630396597660e-11;
const PIO2_2T = 2.02226624879595063154e-21;
const PIO2_3 = 2.02226624871116645580e-21;
const PIO2_3T = 8.47842766036889956997e-32;

const S1 = -1.66666666666666324348e-01, S2 = 8.33333333332248946124e-03, S3 = -1.98412698298579493134e-04;
const S4 = 2.75573137070700676789e-06, S5 = -2.50507602534068634195e-08, S6 = 1.58969099521155010221e-10;
const C1 = 4.16666666666666019037e-02, C2 = -1.38888888888741095749e-03, C3 = 2.48015872894767294178e-05;
const C4 = -2.75573143513906633035e-07, C5 = 2.08757232129817482790e-09, C6 = -1.13596475577881948265e-11;

/** Reduction result: x = n·π/2 + (y0 + y1), with |y0 + y1| about π/4 at most */
let redN = 0, redY0 = 0, redY1 = 0;

function reduce(x: number): void {
  const fn = Math.round(x * INV_PIO2);
  // Cody-Waite: π/2 split into pieces whose significant bits keep fn × piece exact for |fn| < 2^20.
  // fdlibm does one to three rounds depending on how many bits the reduction lost; this always does all three, which is only more accurate
  let r = x - fn * PIO2_1;
  let t = r;
  let w = fn * PIO2_2;
  r = t - w;
  w = fn * PIO2_2T - ((t - r) - w);
  t = r;
  w = fn * PIO2_3;
  r = t - w;
  w = fn * PIO2_3T - ((t - r) - w);
  const y0 = r - w;
  redY0 = y0;
  redY1 = (r - y0) - w;
  redN = fn & 3;
}

function kSin(x: number, y: number): number {
  const z = x * x, v = z * x;
  const r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
  return x - ((z * (0.5 * y - v * r) - y) - v * S1);
}

function kCos(x: number, y: number): number {
  const z = x * x;
  const r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
  const hz = 0.5 * z, w = 1 - hz;
  return w + (((1 - w) - hz) + (z * r - x * y));
}

export function sin(x: number): number {
  if (!(x - x === 0)) return NaN;
  if (x > -7.450580596923828e-9 && x < 7.450580596923828e-9) return x;
  reduce(x);
  switch (redN) {
    case 0: return kSin(redY0, redY1);
    case 1: return kCos(redY0, redY1);
    case 2: return -kSin(redY0, redY1);
    default: return -kCos(redY0, redY1);
  }
}

export function cos(x: number): number {
  if (!(x - x === 0)) return NaN;
  reduce(x);
  switch (redN) {
    case 0: return kCos(redY0, redY1);
    case 1: return -kSin(redY0, redY1);
    case 2: return -kCos(redY0, redY1);
    default: return kSin(redY0, redY1);
  }
}

export function tan(x: number): number {
  if (!(x - x === 0)) return NaN;
  if (x > -7.450580596923828e-9 && x < 7.450580596923828e-9) return x;
  reduce(x);
  const s = kSin(redY0, redY1), c = kCos(redY0, redY1);
  return redN & 1 ? -c / s : s / c;
}

// ---- Arctangent (fdlibm s_atan / e_atan2) ----

const ATAN_HI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATAN_LO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT0 = 3.33333333333329318027e-01, AT1 = -1.99999999998764832476e-01, AT2 = 1.42857142725034663711e-01;
const AT3 = -1.11111104054623557880e-01, AT4 = 9.09088713343650656196e-02, AT5 = -7.69187620504482999495e-02;
const AT6 = 6.66107313738753120669e-02, AT7 = -5.83357013379057348645e-02, AT8 = 4.97687799461593236017e-02;
const AT9 = -3.65315727442169155270e-02, AT10 = 1.62858201153657823623e-02;
const PI = 3.1415926535897931160e+00, PI_LO = 1.2246467991473531772e-16, PI_O_2 = 1.5707963267948965580e+00;

/** Arctangent of a non-negative number */
function atanPos(x: number): number {
  if (x >= 7.378697629483821e19) return ATAN_HI[3] + ATAN_LO[3];
  let id: number;
  if (x < 0.4375) {
    if (x < 3.725290298461914e-9) return x;
    id = -1;
  } else if (x < 1.1875) {
    if (x < 0.6875) {
      id = 0;
      x = (2 * x - 1) / (2 + x);
    } else {
      id = 1;
      x = (x - 1) / (x + 1);
    }
  } else if (x < 2.4375) {
    id = 2;
    x = (x - 1.5) / (1 + 1.5 * x);
  } else {
    id = 3;
    x = -1 / x;
  }
  const z = x * x, w = z * z;
  const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
  const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
  if (id < 0) return x - x * (s1 + s2);
  return ATAN_HI[id] - ((x * (s1 + s2) - ATAN_LO[id]) - x);
}

/** Same quadrant and signed-zero conventions as Math.atan2 */
export function atan2(y: number, x: number): number {
  if (y !== y || x !== x) return NaN;
  if (y === 0) {
    // atan2(±0, +0 or positive) = ±0; atan2(±0, -0 or negative) = ±π
    if (x > 0 || (x === 0 && 1 / x > 0)) return y;
    return 1 / y > 0 ? PI : -PI;
  }
  if (x === 0) return y > 0 ? PI_O_2 : -PI_O_2;
  const ay = y < 0 ? -y : y, ax = x < 0 ? -x : x;
  let z: number;
  if (ay === Infinity) z = ax === Infinity ? ATAN_HI[1] : PI_O_2;
  else if (ax === Infinity) z = 0;
  else z = atanPos(ay / ax);
  if (x > 0) return y > 0 ? z : -z;
  return y > 0 ? PI - (z - PI_LO) : (z - PI_LO) - PI;
}

// ---- Exponential and logarithm (fdlibm e_exp / e_log) ----

const LN2_HI = 6.93147180369123816490e-01, LN2_LO = 1.90821492927058770002e-10, INV_LN2 = 1.44269504088896338700e+00;
const P1 = 1.66666666666666019037e-01, P2 = -2.77777777770155933842e-03, P3 = 6.61375632143793436117e-05;
const P4 = -1.65339022054652515390e-06, P5 = 4.13813679705723846039e-08;
const LG1 = 6.666666666666735130e-01, LG2 = 3.999999999940941908e-01, LG3 = 2.857142874366239149e-01;
const LG4 = 2.222219843214978396e-01, LG5 = 1.818357216161805012e-01, LG6 = 1.531383769920937332e-01;
const LG7 = 1.479819860511658591e-01;

/** 2^k for k ∈ [-1074, 1023], built by repeated doubling and halving, so every entry is exact */
const POW2 = new Float64Array(1074 + 1024);
{
  let p = 1;
  for (let k = 0; k <= 1023; k++, p *= 2) POW2[1074 + k] = p;
  p = 1;
  for (let k = 0; k <= 1074; k++, p /= 2) POW2[1074 - k] = p;
}

export function exp(x: number): number {
  if (x !== x) return NaN;
  if (x > 7.09782712893383973096e+02) return Infinity;
  if (x < -7.45133219101941108420e+02) return 0;
  if (x > -3.725290298461914e-9 && x < 3.725290298461914e-9) return 1 + x;
  const k = Math.round(x * INV_LN2);
  const hi = x - k * LN2_HI, lo = k * LN2_LO;
  const r = hi - lo;
  const t = r * r;
  const c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
  const y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  if (k > 1023) return y * POW2[1074 + 1023] * 2;
  if (k < -1022) return y * POW2[1074 + k + 54] * POW2[1074 - 54];
  return y * POW2[1074 + k];
}

export function log(x: number): number {
  if (x !== x || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let k = 0;
  if (x < 2.2250738585072014e-308) {
    x *= 18014398509481984; // 2^54: scale subnormals up first
    k -= 54;
  }
  let hx = hiWord(x);
  k += (hx >> 20) - 1023;
  hx &= 0x000fffff;
  let i = (hx + 0x95f64) & 0x100000;
  x = withHiWord(x, hx | (i ^ 0x3ff00000)); // mantissa normalized to [√2/2, √2)
  k += i >> 20;
  const f = x - 1;
  if ((0x000fffff & (2 + hx)) < 3) {
    if (f === 0) return k === 0 ? 0 : k * LN2_HI + k * LN2_LO;
    const R = f * f * (0.5 - 0.33333333333333333 * f);
    return k === 0 ? f - R : k * LN2_HI - ((R - k * LN2_LO) - f);
  }
  const s = f / (2 + f);
  const z = s * s;
  i = hx - 0x6147a;
  const w = z * z;
  const j = 0x6b851 - hx;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  i |= j;
  const R = t2 + t1;
  if (i > 0) {
    const hfsq = 0.5 * f * f;
    return k === 0 ? f - (hfsq - s * (hfsq + R)) : k * LN2_HI - ((hfsq - (s * (hfsq + R) + k * LN2_LO)) - f);
  }
  return k === 0 ? f - s * (f - R) : k * LN2_HI - ((s * (f - R) - k * LN2_LO) - f);
}

export function pow(x: number, y: number): number {
  // Special values follow ECMAScript Number::exponentiate
  if (y === 0) return 1;
  if (x !== x || y !== y) return NaN;
  const intY = y === Math.floor(y) && y !== Infinity && y !== -Infinity;
  // Whether an integer exponent is odd (every integer above 2^53 is even)
  const odd = intY && Math.abs(y) < 9007199254740992 && y % 2 !== 0;
  if (y === Infinity || y === -Infinity) {
    const a = Math.abs(x);
    if (a === 1) return NaN;
    return (a > 1) === (y > 0) ? Infinity : 0;
  }
  if (x === Infinity) return y > 0 ? Infinity : 0;
  if (x === -Infinity) return y > 0 ? (odd ? -Infinity : Infinity) : odd ? -0 : 0;
  if (x === 0) {
    const neg = Object.is(x, -0) && odd;
    return y > 0 ? (neg ? -0 : 0) : neg ? -Infinity : Infinity;
  }
  if (intY && Math.abs(y) < 2147483648) {
    // Integer exponent: square-and-multiply
    const n0 = y < 0 ? -y : y;
    let n = n0, b = x, r = 1;
    while (n > 0) {
      if (n & 1) r *= b;
      n >>= 1;
      if (n) b *= b;
    }
    if (y > 0) return r;
    if (r !== Infinity && r !== -Infinity && r !== 0) return 1 / r;
    // x^|y| overflowed (or underflowed), so 1 / r lost the subnormal result: multiply by 1/x instead
    n = n0;
    b = 1 / x;
    r = 1;
    while (n > 0) {
      if (n & 1) r *= b;
      n >>= 1;
      if (n) b *= b;
    }
    return r;
  }
  if (x < 0) {
    if (!intY) return NaN;
    const m = exp(y * log(-x));
    return odd ? -m : m;
  }
  return exp(y * log(x));
}

export function hypot(x: number, y: number): number {
  // ECMAScript: Infinity when either side is ±Infinity, even if the other is NaN
  if (x === Infinity || x === -Infinity || y === Infinity || y === -Infinity) return Infinity;
  return Math.sqrt(x * x + y * y);
}

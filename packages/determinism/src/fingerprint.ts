import * as dmath from './dmath.js';

/**
 * A fingerprint of `dmath` results over fixed samples, as 8 hex digits. It is the same on every engine; compare it
 * across browsers or devices to confirm they compute bit-identical math (for example on a diagnostics page).
 */
export function mathFingerprint(): string {
  const view = new DataView(new ArrayBuffer(8));
  const bits = (x: number): string => {
    view.setFloat64(0, x);
    return view.getBigUint64(0).toString(16).padStart(16, '0');
  };
  const xs = [-12345.678, -3.5, -1, -0.25, 0.1, 0.5, 0.7853981633974483, 1, 1.5707963267948966, 2.5, 3.141592653589793, 100.125, 98765.4321];
  const out: string[] = [];
  for (const x of xs) {
    out.push(bits(dmath.sin(x)), bits(dmath.cos(x)), bits(dmath.tan(x)), bits(dmath.atan2(x, 0.75)), bits(dmath.hypot(x, 2.5)));
    out.push(bits(dmath.exp(x / 100)), bits(dmath.log(Math.abs(x))), bits(dmath.pow(Math.abs(x), 0.37)), bits(dmath.pow(1.035, Math.round(x) % 20)));
  }
  let h = 0x811c9dc5;
  for (const s of out) for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

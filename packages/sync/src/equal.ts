import { isTypedArray } from './typed.js';

/**
 * Structural equality of synced data: primitives, arrays, typed arrays and plain objects, compared element by element
 * and key by key; NaN equals NaN. Any other object (Map, Set, Date, class instances) throws, since comparing its keys
 * would call any two of them equal.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return a !== a && b !== b;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  if (isTypedArray(a)) {
    if (!isTypedArray(b) || a.constructor !== b.constructor || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && (a[i] === a[i] || b[i] === b[i])) return false;
    return true;
  }
  if (isTypedArray(b)) return false;
  if (!isPlain(a) || !isPlain(b)) {
    const odd = isPlain(a) ? b : a;
    throw new TypeError(`cannot compare a ${odd.constructor?.name ?? 'object'}: synced data holds primitives, arrays, typed arrays and plain objects`);
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  let n = 0;
  for (const k in x) {
    if (!Object.hasOwn(y, k) || !deepEqual(x[k], y[k])) return false;
    n++;
  }
  for (const _ in y) n--;
  return n === 0;
}

function isPlain(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

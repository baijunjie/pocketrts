/** Any typed array a snapshot can carry. */
export type TypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array
  | BigInt64Array
  | BigUint64Array;

/** The typed arrays whose elements are numbers (every kind but the 64-bit integer ones). */
export type NumberArray = Exclude<TypedArray, BigInt64Array | BigUint64Array>;

export type TypedArrayConstructor = new (buffer: ArrayBuffer, byteOffset: number, length: number) => TypedArray;

export function isTypedArray(v: unknown): v is TypedArray {
  return ArrayBuffer.isView(v) && !(v instanceof DataView);
}

export function ctorOf(a: TypedArray): TypedArrayConstructor {
  return a.constructor as TypedArrayConstructor;
}

/** A view of `count` elements of `a`'s kind on `buffer` at `byteOffset`. */
export function viewOn(a: TypedArray, buffer: ArrayBuffer, byteOffset: number, count: number): TypedArray {
  return new (ctorOf(a))(buffer, byteOffset, count);
}

/** Copy `src` into `dst` at element `at`; both are of the same kind. */
export function copyInto(dst: TypedArray, src: TypedArray, at = 0): void {
  (dst as Float64Array).set(src as Float64Array, at);
}

export const align8 = (n: number): number => (n + 7) & ~7;

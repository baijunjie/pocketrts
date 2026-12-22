/**
 * 32-bit checksums of simulation state, for lockstep peers to compare.
 *
 * `Hasher` mixes 32-bit words with murmur3 (32-bit). Numbers are hashed by their float64 bits, so -0 and 0 differ;
 * every NaN is hashed as the same word, because engines may produce different NaN bit patterns. Typed arrays are hashed
 * element by element by value (8- and 16-bit ones) or by their 32-bit words, never by raw bytes, so the result does
 * not depend on byte order beyond the float64 word order (little-endian on every platform browsers run on).
 *
 * `StateHasher` walks a state graph: arrays, typed arrays, Maps, Sets and plain objects, in iteration order (for an
 * object, `Object.keys` order, which is declaration order for class fields). Property names of nested objects are not
 * hashed, only their values; container lengths are. Functions are ignored; every `bigint` hashes to one tag word, and
 * 64-bit integer arrays are not supported.
 */

/** The word every NaN is hashed as. */
const NAN_WORD = 0x7fc00000;

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

export class Hasher {
  private h = 0x2f1a6c3b;

  /** Mix one 32-bit word (only the low 32 bits of `k` count). */
  word(k: number): void {
    k = Math.imul(k, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    let h = this.h ^ k;
    h = (h << 13) | (h >>> 19);
    this.h = (Math.imul(h, 5) + 0xe6546b64) | 0;
  }

  /** A number by its float64 bits (two words); every NaN hashes the same. */
  num(x: number): void {
    if (x !== x) {
      this.word(NAN_WORD);
      this.word(NAN_WORD);
      return;
    }
    f64[0] = x;
    this.word(u32[0]);
    this.word(u32[1]);
  }

  /** A string: its length, then each UTF-16 code unit. */
  str(s: string): void {
    this.word(s.length);
    for (let i = 0; i < s.length; i++) this.word(s.charCodeAt(i));
  }

  /**
   * The first `n` elements of a typed array (all by default), preceded by a tag holding `n`. Float32 elements hash by
   * their bits (any NaN as one word), 32-bit integers by their words, float64 like `num`, the rest by value.
   */
  typed(a: ArrayBufferView, n?: number): void {
    const arr = a as unknown as ArrayLike<number> & ArrayBufferView;
    if (arr.length === undefined) throw new TypeError('expected a typed array');
    if (n === undefined || n > arr.length) n = arr.length;
    this.word(0x7e000000 | n);
    if (arr instanceof Float32Array) {
      const v = new Uint32Array(arr.buffer, arr.byteOffset, n);
      for (let i = 0; i < n; i++) this.word(arr[i] !== arr[i] ? NAN_WORD : v[i]);
    } else if (arr instanceof Int32Array || arr instanceof Uint32Array) {
      const v = new Uint32Array(arr.buffer, arr.byteOffset, n);
      for (let i = 0; i < n; i++) this.word(v[i]);
    } else if (arr instanceof Float64Array) {
      for (let i = 0; i < n; i++) this.num(arr[i]);
    } else {
      for (let i = 0; i < n; i++) this.word(arr[i]);
    }
  }

  /** The 32-bit unsigned checksum of everything mixed so far (murmur3 finalizer). Does not reset the state. */
  digest(): number {
    let h = this.h;
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
    h = Math.imul(h, 0xc2b2ae35);
    h ^= h >>> 16;
    return h >>> 0;
  }
}

export interface StateHasherOptions {
  /** How many levels of nested containers to descend into; deeper ones are ignored. Default 8 (guards against cycles). */
  maxDepth?: number;
  /** Objects never descended into, such as back-references to the root; checked for the object passed to `value` too. */
  skip?: (value: object) => boolean;
  /**
   * Custom hashing of a property of a plain object at any depth (static definitions by name, caches by identity, …).
   * Return `true` when the property was handled; otherwise its value is hashed as usual.
   */
  property?: (key: string, value: unknown, hasher: StateHasher) => boolean;
}

/** Options of `StateHasher.fields`, for the root object of the state. */
export interface FieldOptions {
  /** Fields left out entirely (static data, render-only state, structures rebuilt every step). */
  omit?: ReadonlySet<string> | ((key: string) => boolean);
  /** How many elements of a typed-array field count (for fixed-capacity slot arrays: the slots in use). Default: all. */
  length?: (key: string, length: number) => number;
  /** Custom hashing of a field; return `true` when handled. Runs after the field name is hashed. */
  property?: (key: string, value: unknown, hasher: StateHasher) => boolean;
}

export class StateHasher extends Hasher {
  private readonly maxDepth: number;
  private readonly skip?: (value: object) => boolean;
  private readonly property?: (key: string, value: unknown, hasher: StateHasher) => boolean;

  constructor(options: StateHasherOptions = {}) {
    super();
    this.maxDepth = options.maxDepth ?? 8;
    this.skip = options.skip;
    this.property = options.property;
  }

  /** Any value: primitives, null, typed arrays, arrays, Maps, Sets, plain objects. `depth` is the current nesting level. */
  value(v: unknown, depth = 0): void {
    switch (typeof v) {
      case 'number': this.num(v); return;
      case 'boolean': this.word(v ? 0x7f000001 : 0x7f000002); return;
      case 'string': this.str(v); return;
      case 'undefined': this.word(0x7f000003); return;
      case 'function': return;
      case 'object': break;
      default: this.word(0x7f000004); return;
    }
    if (v === null) {
      this.word(0x7f000005);
      return;
    }
    if (depth > this.maxDepth || this.skip?.(v)) return;
    if (ArrayBuffer.isView(v)) {
      this.typed(v);
      return;
    }
    if (Array.isArray(v)) {
      this.word(0x7d000000 | v.length);
      for (const x of v) this.value(x, depth + 1);
      return;
    }
    if (v instanceof Map) {
      this.word(0x7c000000 | v.size);
      for (const [k, x] of v) {
        this.value(k, depth + 1);
        this.value(x, depth + 1);
      }
      return;
    }
    if (v instanceof Set) {
      this.word(0x7b000000 | v.size);
      for (const x of v) this.value(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      const x = o[k];
      if (!this.property?.(k, x, this)) this.value(x, depth + 1);
    }
  }

  /**
   * The fields of the root state object, each preceded by its name, so adding a field to the state class makes it
   * count automatically. Field values are hashed at depth 0.
   */
  fields(root: object, options: FieldOptions = {}): void {
    const { omit, length, property = this.property } = options;
    const o = root as Record<string, unknown>;
    for (const k of Object.keys(o)) {
      if (omit && (typeof omit === 'function' ? omit(k) : omit.has(k))) continue;
      this.str(k);
      const v = o[k];
      if (property?.(k, v, this)) continue;
      if (ArrayBuffer.isView(v)) this.typed(v, length ? length(k, (v as unknown as ArrayLike<number>).length) : undefined);
      else this.value(v, 0);
    }
  }
}

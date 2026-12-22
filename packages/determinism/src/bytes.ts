/**
 * Compact binary writer and reader for commands and other data exchanged between peers.
 *
 * Unsigned integers up to 2^32 − 1 are written as LEB128 varints, numbers as little-endian float32, lists as a length
 * followed by varints. Only integer arithmetic and the IEEE 754 float32 conversion are used, so every engine produces
 * the same bytes. A float32 field carries a different value than the float64 the sender started with unless that value
 * is exactly representable: run the sender's own copy of a command through encode and decode too, so every peer
 * executes the same value.
 *
 * Errors (a value out of range, a list over its limit, truncated or malformed input) throw a `RangeError`.
 */

export class ByteWriter {
  private buf = new Uint8Array(64);
  private n = 0;
  private readonly f32 = new DataView(new ArrayBuffer(4));

  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    const nb = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    nb.set(this.buf.subarray(0, this.n));
    this.buf = nb;
  }

  /** The low 8 bits of `v`. */
  byte(v: number): void {
    this.room(1);
    this.buf[this.n++] = v & 0xff;
  }

  /** An integer in [0, 2^32 − 1] as a varint (1 to 5 bytes). */
  uint(v: number): void {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError(`ByteWriter: ${v} is not a 32-bit unsigned integer`);
    do {
      const b = v % 128;
      v = Math.floor(v / 128);
      this.byte(v > 0 ? b | 0x80 : b);
    } while (v > 0);
  }

  /** `v` rounded to float32, little-endian (4 bytes). */
  float(v: number): void {
    if (Number.isNaN(v)) this.f32.setUint32(0, 0x7fc00000, true);
    else this.f32.setFloat32(0, v, true);
    for (let k = 0; k < 4; k++) this.byte(this.f32.getUint8(k));
  }

  /** A length, then each element as `uint`. Throws when the list is longer than `max`. */
  list(v: readonly number[], max: number): void {
    if (v.length > max) throw new RangeError(`ByteWriter: list of ${v.length} exceeds the limit of ${max}`);
    const start = this.n;
    try {
      this.uint(v.length);
      for (const x of v) this.uint(x);
    } catch (error) {
      this.n = start;
      throw error;
    }
  }

  /** Raw bytes, without a length. */
  bytes(v: Uint8Array): void {
    this.room(v.length);
    this.buf.set(v, this.n);
    this.n += v.length;
  }

  /** A copy of everything written so far. */
  done(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}

export class ByteReader {
  private p = 0;
  private readonly dv: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  /** Whether every byte has been read. */
  get end(): boolean {
    return this.p >= this.buf.length;
  }

  byte(): number {
    if (this.p >= this.buf.length) throw new RangeError('ByteReader: unexpected end of data');
    return this.buf[this.p++];
  }

  /** A varint written by `ByteWriter.uint`. Throws when it is longer than 5 bytes or above 2^32 − 1. */
  uint(): number {
    let v = 0, mul = 1;
    for (let k = 0; k < 5; k++) {
      const b = this.byte();
      v += (b & 0x7f) * mul;
      if (!(b & 0x80)) {
        if (v > 0xffffffff) break;
        return v;
      }
      mul *= 128;
    }
    throw new RangeError('ByteReader: integer too long');
  }

  float(): number {
    if (this.p + 4 > this.buf.length) throw new RangeError('ByteReader: unexpected end of data');
    const v = this.dv.getFloat32(this.p, true);
    this.p += 4;
    return v;
  }

  /** A list written by `ByteWriter.list`. Throws when its length is above `max`. */
  list(max: number): number[] {
    const n = this.uint();
    if (n > max) throw new RangeError(`ByteReader: list of ${n} exceeds the limit of ${max}`);
    const out = new Array<number>(n);
    for (let k = 0; k < n; k++) out[k] = this.uint();
    return out;
  }

  /** The next `n` raw bytes, as a view into the input (not a copy). */
  bytes(n: number): Uint8Array {
    if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('ByteReader.bytes: n must be a nonnegative safe integer');
    if (this.p + n > this.buf.length) throw new RangeError('ByteReader: unexpected end of data');
    const out = this.buf.subarray(this.p, this.p + n);
    this.p += n;
    return out;
  }
}

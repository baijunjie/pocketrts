import type { NumberArray } from './typed.js';

/**
 * A fixed-capacity queue of fixed-size numeric records in one typed array, such as visual effects (kind, x, y,
 * angle). The simulation adds records, a snapshot takes them, the replica appends them for the renderer to drain.
 * A record that does not fit is dropped whole, never split.
 */
export class RecordQueue<A extends NumberArray = Float32Array> {
  /** Records `[0, count)` are queued, `stride` numbers each. */
  readonly data: A;
  readonly stride: number;
  /** How many records fit. */
  readonly capacity: number;
  count = 0;

  constructor(data: A, stride: number) {
    if (!Number.isInteger(stride) || stride < 1) throw new RangeError(`stride must be a positive integer, got ${stride}`);
    this.data = data;
    this.stride = stride;
    this.capacity = Math.floor(data.length / stride);
  }

  get full(): boolean {
    return this.count >= this.capacity;
  }

  /** Add one record from `values` (its first `stride` numbers); returns false and drops it when the queue is full. */
  push(values: ArrayLike<number>): boolean {
    if (this.count >= this.capacity) return false;
    const o = this.count++ * this.stride;
    for (let i = 0; i < this.stride; i++) this.data[o + i] = values[i];
    return true;
  }

  /**
   * Reserve one record and return the index of its first number in `data`, for the caller to fill; -1 when the queue
   * is full. Avoids building a temporary array per record.
   */
  add(): number {
    if (this.count >= this.capacity) return -1;
    return this.count++ * this.stride;
  }

  /** The queued records as a view of `data`; it stays valid until the queue changes. */
  records(): A {
    return this.data.subarray(0, this.count * this.stride) as A;
  }

  /** The queued records as a view (valid until the next add), emptying the queue. */
  take(): A {
    const out = this.records();
    this.count = 0;
    return out;
  }

  clear(): void {
    this.count = 0;
  }

  /** Append the whole records of `src` that fit, in order; returns how many were appended. */
  append(src: ArrayLike<number>): number {
    const n = Math.min(Math.floor(src.length / this.stride), this.capacity - this.count);
    const o = this.count * this.stride;
    const len = n * this.stride;
    if (ArrayBuffer.isView(src)) (this.data as Float64Array).set((src as unknown as Float64Array).subarray(0, len), o);
    else for (let i = 0; i < len; i++) this.data[o + i] = src[i];
    this.count += n;
    return n;
  }
}

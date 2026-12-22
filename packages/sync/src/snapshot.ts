import { deepEqual } from './equal.js';
import type { SyncSchema } from './schema.js';
import { align8, copyInto, ctorOf, isTypedArray, viewOn, type NumberArray, type TypedArray } from './typed.js';

/**
 * One snapshot of the declared fields. Typed-array contents (changed spans of arrays, queued records) are packed into
 * `buf`; the rest is structured-clonable data. Post it with `transfer` as the transfer list.
 */
export interface Snapshot {
  /** Position in the writer's sequence; 0 is a full snapshot, which a replica accepts at any time. */
  seq: number;
  /** In full snapshots only: the authority's field layout, which the replica checks against its own. */
  layout?: string[];
  /** Four numbers per changed array span: field index, byte offset in `buf`, first element, element count. */
  arrays: Int32Array;
  /** Three numbers per non-empty record queue: field index, byte offset in `buf`, number count. */
  queues: Int32Array;
  buf: ArrayBuffer;
  /** [field index, value] for each value sent. */
  values: [number, unknown][];
  /** [field index, list length, [item index, data][]] for each list compared. */
  lists: [number, number, [number, unknown][]][];
  /** [field index, events] for each non-empty event queue. */
  events: [number, unknown[]][];
}

export interface WrittenSnapshot {
  snapshot: Snapshot;
  /** The buffers to transfer with it; the authority keeps none of them. */
  transfer: ArrayBuffer[];
}

/** The field layout a full snapshot carries: names in order, array kinds and lengths, queue kinds and strides. */
export function layoutOf<S>(schema: SyncSchema<S>, state: S): string[] {
  return [
    ...schema.arrays.map(f => {
      const a = f.get(state);
      return `array ${f.name}: ${ctorOf(a).name}[${a.length}]`;
    }),
    ...schema.values.map(f => `value ${f.name}`),
    ...schema.lists.map(f => `list ${f.name}`),
    ...schema.events.map(f => `events ${f.name}`),
    ...schema.queues.map(f => {
      const q = f.get(state);
      return `queue ${f.name}: ${ctorOf(q.data).name} / ${q.stride}`;
    }),
  ];
}

/** An array, the copy of what the replica holds, and word and byte views of both for comparison. */
interface Shadow {
  src: TypedArray;
  copy: TypedArray;
  /** null when the array is not 4-byte aligned */
  a4: Int32Array | null;
  c4: Int32Array | null;
  a1: Uint8Array;
  c1: Uint8Array;
}

function shadowOf(src: TypedArray, copy: TypedArray): Shadow {
  const aligned = src.byteOffset % 4 === 0;
  const n4 = src.byteLength >> 2;
  return {
    src,
    copy,
    a4: aligned ? new Int32Array(src.buffer, src.byteOffset, n4) : null,
    c4: aligned ? new Int32Array(copy.buffer, copy.byteOffset, n4) : null,
    a1: new Uint8Array(src.buffer, src.byteOffset, src.byteLength),
    c1: new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength),
  };
}

/** The first byte in `[0, bytes)` where the array differs from its copy, or -1. */
function firstDiff(sh: Shadow, bytes: number): number {
  const { a4, c4, a1, c1 } = sh;
  let b = 0;
  if (a4 && c4) {
    const n4 = bytes >> 2;
    let i = 0;
    while (i < n4 && a4[i] === c4[i]) i++;
    b = i << 2;
  }
  while (b < bytes && a1[b] === c1[b]) b++;
  return b < bytes ? b : -1;
}

/** The last byte in `[from, bytes)` where the array differs from its copy; byte `from` is known to differ. */
function lastDiff(sh: Shadow, from: number, bytes: number): number {
  const { a4, c4, a1, c1 } = sh;
  let b = bytes - 1;
  if (a4 && c4) {
    const whole = bytes >> 2;
    // The bytes past the last whole word, then whole words down to the one holding `from`
    for (; b >= whole << 2 && b > from; b--) if (a1[b] !== c1[b]) return b;
    if (b <= from) return from;
    let i = whole - 1;
    while (i > from >> 2 && a4[i] === c4[i]) i--;
    b = (i << 2) + 3;
  }
  while (b > from && a1[b] === c1[b]) b--;
  return b;
}

/**
 * The authority's end: remembers what each replica-bound field last carried and writes snapshots of what changed.
 * Every snapshot copies the data it sends into a new buffer, so the authority keeps writing its own arrays while the
 * snapshot is in flight.
 */
export class SnapshotWriter<S> {
  private next = 0;
  private shadows: (Shadow | null)[];
  private sentValues: unknown[];
  private sentLists: unknown[][];

  constructor(readonly schema: SyncSchema<S>, readonly state: S) {
    this.shadows = schema.arrays.map(() => null);
    this.sentValues = schema.values.map(() => undefined);
    this.sentLists = schema.lists.map(() => []);
  }

  /** The `seq` the next snapshot will carry. */
  get seq(): number {
    return this.next;
  }

  /** Make the next snapshot a full one (for a new replica). Queued events and records stay queued. */
  reset(): void {
    this.next = 0;
    this.shadows = this.schema.arrays.map(() => null);
    this.sentValues = this.schema.values.map(() => undefined);
    this.sentLists = this.schema.lists.map(() => []);
  }

  /** Write the next snapshot. On failure reset before retrying. Already taken events and records are consumed. */
  write(): WrittenSnapshot {
    const { schema, state } = this;
    const seq = this.next++;
    const full = seq === 0;

    // [field, source array, first element, count]
    const spans: [number, TypedArray, number, number][] = [];
    let bytes = 0;
    schema.arrays.forEach((f, i) => {
      const a = f.get(state);
      if (!isTypedArray(a)) throw new TypeError(`synced array "${f.name}" is not a typed array`);
      let sh = this.shadows[i];
      if (full || !sh) {
        // The whole array goes out once, so the copy matches the replica everywhere, past the active length too
        this.shadows[i] = shadowOf(a, a.slice());
        spans.push([i, a, 0, a.length]);
        bytes += align8(a.byteLength);
        return;
      }
      if (sh.src !== a) {
        if (a.constructor !== sh.copy.constructor || a.length !== sh.copy.length) {
          throw new Error(`synced array "${f.name}" changed its kind or length`);
        }
        sh = this.shadows[i] = shadowOf(a, sh.copy);
      }
      if (seq % f.every !== 0) return;
      const n = f.length ? Math.max(0, Math.min(a.length, f.length(state))) : a.length;
      const bpe = a.BYTES_PER_ELEMENT;
      const first = firstDiff(sh, n * bpe);
      if (first < 0) return;
      const start = Math.floor(first / bpe);
      const end = Math.floor(lastDiff(sh, first, n * bpe) / bpe) + 1;
      copyInto(sh.copy, a.subarray(start, end), start);
      spans.push([i, a, start, end - start]);
      bytes += align8((end - start) * bpe);
    });

    const records: [number, TypedArray][] = [];
    schema.queues.forEach((f, i) => {
      const r = f.get(state).take();
      if (!r.length) return;
      records.push([i, r]);
      bytes += align8(r.byteLength);
    });

    const buf = new ArrayBuffer(bytes);
    const arrays = new Int32Array(spans.length * 4);
    let off = 0;
    spans.forEach(([i, a, start, count], k) => {
      copyInto(viewOn(a, buf, off, count), a.subarray(start, start + count));
      arrays.set([i, off, start, count], k * 4);
      off += align8(count * a.BYTES_PER_ELEMENT);
    });
    const queues = new Int32Array(records.length * 3);
    records.forEach(([i, r], k) => {
      copyInto(viewOn(r, buf, off, r.length), r);
      queues.set([i, off, r.length], k * 3);
      off += align8(r.byteLength);
    });

    const values: Snapshot['values'] = [];
    schema.values.forEach((f, i) => {
      if (!full && seq % f.every !== 0) return;
      const v = f.get(state);
      if (!full && deepEqual(v, this.sentValues[i])) return;
      this.sentValues[i] = structuredClone(v);
      values.push([i, structuredClone(this.sentValues[i])]);
    });

    const lists: Snapshot['lists'] = [];
    schema.lists.forEach((f, i) => {
      const src = f.get(state);
      const sent = this.sentLists[i];
      const had = sent.length;
      if (!full && seq % f.every !== 0 && src.length === had) return;
      const items: [number, unknown][] = [];
      for (let j = 0; j < src.length; j++) {
        const fresh = j >= sent.length;
        if (!fresh && f.same(src[j], sent[j], state)) continue;
        const data = f.encode(src[j], fresh, state);
        sent[j] = structuredClone(f.kept(src[j], data, fresh, state));
        items.push([j, structuredClone(data)]);
      }
      sent.length = src.length;
      if (full || items.length || src.length !== had) lists.push([i, src.length, items]);
    });

    const events: Snapshot['events'] = [];
    schema.events.forEach((f, i) => {
      const evs = f.take(state);
      // Cloned here so an event that cannot be posted fails the run, where the host reports it
      if (evs.length) events.push([i, structuredClone(Array.from(evs))]);
    });

    const snapshot: Snapshot = { seq, arrays, queues, buf, values, lists, events };
    if (full) snapshot.layout = layoutOf(schema, state);
    return { snapshot, transfer: [buf, arrays.buffer as ArrayBuffer, queues.buffer as ArrayBuffer] };
  }
}

/**
 * The replica's end: applies snapshots, in order, to a state built the same way as the authority's (same code, same
 * setup), so fields that are not synced, such as static map data, already match.
 */
export class SnapshotReplica<S> {
  private next = 0;

  constructor(readonly schema: SyncSchema<S>, readonly state: S) {}

  /** The `seq` of the last snapshot applied, or -1 before the first. */
  get seq(): number {
    return this.next - 1;
  }

  /**
   * Apply a snapshot. The first must be a full one (seq 0), and its layout must match this replica's; after it, each
   * snapshot must follow the previous one. A full snapshot is accepted at any time and restarts the sequence.
   */
  apply(snap: Snapshot): void {
    const { schema, state } = this;
    if (snap.seq === 0) {
      if (!snap.layout) throw new Error('full snapshot without a layout');
      const mine = layoutOf(schema, state);
      const mismatch = mine.findIndex((line, i) => line !== snap.layout![i]);
      if (mismatch !== -1 || mine.length !== snap.layout.length) {
        const k = mismatch === -1 ? mine.length : mismatch;
        throw new Error(`snapshot layout differs from the replica's at "${snap.layout[k] ?? '(end)'}" (replica: "${mine[k] ?? '(end)'}")`);
      }
    } else if (snap.seq !== this.next) {
      throw new Error(this.next === 0 ? `the first snapshot must be a full one, got seq ${snap.seq}` : `expected snapshot ${this.next}, got ${snap.seq}`);
    }
    const t = snap.arrays;
    for (let k = 0; k < t.length; k += 4) {
      const a = schema.arrays[t[k]].get(state);
      copyInto(a, viewOn(a, snap.buf, t[k + 1], t[k + 3]), t[k + 2]);
    }
    for (const [i, v] of snap.values) schema.values[i].set(state, v);
    for (const [i, len, items] of snap.lists) {
      const f = schema.lists[i];
      const dst = f.get(state);
      if (dst.length > len) dst.length = len;
      for (const [j, data] of items) dst[j] = f.apply(j < dst.length ? dst[j] : undefined, data, state);
      if (dst.length !== len) throw new Error(`list "${f.name}" is missing items after the snapshot`);
    }
    for (const [i, evs] of snap.events) schema.events[i].put(state, evs);
    const q = snap.queues;
    for (let k = 0; k < q.length; k += 3) {
      const rq = schema.queues[q[k]].get(state);
      rq.append(viewOn(rq.data, snap.buf, q[k + 1], q[k + 2]) as NumberArray);
    }
    this.next = snap.seq + 1;
  }
}

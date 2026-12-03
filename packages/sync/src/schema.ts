import { deepEqual } from './equal.js';
import type { RecordQueue } from './queue.js';
import { isTypedArray, type NumberArray, type TypedArray } from './typed.js';

/**
 * A typed array of the state. Elements `[0, length)` are compared with what was last sent and, when any differ, the
 * span from the first to the last differing element is sent. The first snapshot sends the whole array, so elements past
 * the active length keep on the replica whatever they last received.
 */
export interface ArrayField<S> {
  /** The array, on the authority and on the replica alike; defaults to `state[name]`. It may be replaced by another array of the same kind and length. */
  get?: (state: S) => TypedArray;
  /** The active length in elements (live units, flying projectiles, …); defaults to the whole array. */
  length?: (state: S) => number;
  /** Compare only every `every`-th snapshot (the first always); defaults to 1. */
  every?: number;
}

/**
 * A value of the state made of primitives, arrays, typed arrays and plain objects (no Map, Set, Date or class
 * instances, which cannot be compared). It is sent when it differs (deep comparison) from what was last sent.
 */
export interface ValueField<S, V = unknown> {
  /** Defaults to `state[name]`. */
  get?: (state: S) => V;
  /**
   * Write the received value into the replica. Defaults to updating `state[name]` in place when both the old and the
   * new value are arrays (elements replaced, length followed) or both plain objects (keys replaced, missing keys
   * deleted), so references held by the interface stay current, and to assigning it otherwise.
   */
  set?: (state: S, value: V) => void;
  /** Compare only every `every`-th snapshot (the first always); defaults to 1. */
  every?: number;
}

/**
 * A list of objects (buildings, squads, …). Each object is compared with what was last sent for its index, and only
 * changed and new ones are sent; the replica updates its objects in place, so references it hands out stay valid,
 * and its list length follows the authority's. Items are matched by index: a replica object is the item at its
 * index, so after the authority removes an item from the middle, the objects after it receive the data of the items
 * that moved into their indexes.
 */
export interface ListField<S, T extends object = Record<string, unknown>, P = Record<string, unknown>> {
  /** The list, on the authority and on the replica alike; defaults to `state[name]`. */
  get?: (state: S) => T[];
  /** Properties left out by the default encoding and comparison (simulation-only timers, back references, …). */
  skip?: readonly string[];
  /**
   * What is sent for an item. `fresh` is true when the replica does not have this index yet, so data that never changes
   * afterwards can be sent only then. Defaults to the item's own enumerable properties that are not functions and not
   * in `skip`. The result holds primitives, arrays, typed arrays and plain objects, as values do.
   */
  encode?: (item: T, fresh: boolean, state: S) => P;
  /**
   * Whether `item` still matches `sent`, the copy kept for its index: what was last sent for it, except that with a
   * custom `encode` and the default `same`, a fresh item whose fresh encoding carries all of `encode(item, false,
   * state)` keeps the latter, so data sent only when fresh does not make the next snapshot send it again. Defaults to
   * a deep comparison of the default encoding, or of `encode(item, false, state)` when `encode` is given. Write it to
   * avoid building the encoding.
   */
  same?: (item: T, sent: P, state: S) => boolean;
  /**
   * Write received data into the replica's item, or build one when `target` is undefined; returns the item to keep at
   * that index. Defaults to assigning each received property to the target (a plain object when there is none),
   * replacing the elements of arrays in place.
   */
  apply?: (target: T | undefined, data: P, state: S) => T;
  /** Compare only every `every`-th snapshot (the first always, and any snapshot where the length changed); defaults to 1. */
  every?: number;
}

/**
 * A queue of events (any structured-clonable objects). Each snapshot takes what the authority queued since the last
 * one and the replica appends it, so events reach the replica once and in order, however many snapshots arrive
 * before the replica drains them.
 */
export interface EventField<S, E = unknown> {
  /** Remove and return the queued events; defaults to emptying the array `state[name]` and returning its contents. */
  take?: (state: S) => readonly E[];
  /** Append received events on the replica; defaults to pushing them onto the array `state[name]`. */
  put?: (state: S, events: readonly E[]) => void;
}

/**
 * A `RecordQueue` of fixed-size numeric records (visual effects, …), carried in the snapshot's binary buffer. The
 * replica appends the records that fit its queue and drops the rest whole.
 */
export interface QueueField<S> {
  /** Defaults to `state[name]`. */
  get?: (state: S) => RecordQueue<NumberArray>;
}

/** What a game declares to sync, by category and field name. Both ends must declare the same fields in the same order. */
export interface SyncSpec<S> {
  arrays?: Record<string, ArrayField<S>>;
  values?: Record<string, ValueField<S, any>>;
  lists?: Record<string, ListField<S, any, any>>;
  events?: Record<string, EventField<S, any>>;
  queues?: Record<string, QueueField<S>>;
}

export interface SyncedArray<S> {
  readonly name: string;
  readonly get: (state: S) => TypedArray;
  readonly length: ((state: S) => number) | null;
  readonly every: number;
}

export interface SyncedValue<S> {
  readonly name: string;
  readonly get: (state: S) => unknown;
  readonly set: (state: S, value: unknown) => void;
  readonly every: number;
}

export interface SyncedList<S> {
  readonly name: string;
  readonly get: (state: S) => object[];
  readonly encode: (item: object, fresh: boolean, state: S) => unknown;
  readonly same: (item: object, sent: unknown, state: S) => boolean;
  /** The copy to keep for comparing an item next time, given the data just sent for it. */
  readonly kept: (item: object, data: unknown, fresh: boolean, state: S) => unknown;
  readonly apply: (target: object | undefined, data: unknown, state: S) => object;
  readonly every: number;
}

export interface SyncedEvents<S> {
  readonly name: string;
  readonly take: (state: S) => readonly unknown[];
  readonly put: (state: S, events: readonly unknown[]) => void;
}

export interface SyncedQueue<S> {
  readonly name: string;
  readonly get: (state: S) => RecordQueue<NumberArray>;
}

/** A checked sync declaration, shared by `SnapshotWriter` and `SnapshotReplica`. */
export interface SyncSchema<S> {
  readonly arrays: readonly SyncedArray<S>[];
  readonly values: readonly SyncedValue<S>[];
  readonly lists: readonly SyncedList<S>[];
  readonly events: readonly SyncedEvents<S>[];
  readonly queues: readonly SyncedQueue<S>[];
}

const field = (state: unknown, name: string): unknown => (state as Record<string, unknown>)[name];

function everyOf(where: string, every: number | undefined): number {
  const e = every ?? 1;
  if (!Number.isInteger(e) || e < 1) throw new RangeError(`${where}: every must be a positive integer, got ${every}`);
  return e;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v) || ArrayBuffer.isView(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Replace the elements of `dst` with those of `src`, in place. */
function copyArray(dst: unknown[], src: readonly unknown[]): void {
  dst.length = src.length;
  for (let i = 0; i < src.length; i++) dst[i] = src[i];
}

/** The default `ValueField.set`: in place for arrays and plain objects, assignment otherwise. */
function setInPlace(target: Record<string, unknown>, name: string, value: unknown): void {
  const old = target[name];
  if (Array.isArray(old) && Array.isArray(value)) copyArray(old, value);
  else if (isPlainObject(old) && isPlainObject(value)) {
    for (const k of Object.keys(old)) if (!Object.hasOwn(value, k)) delete old[k];
    Object.assign(old, value);
  } else target[name] = value;
}

const isFn = (v: unknown): boolean => typeof v === 'function';

function encodeDefault(item: object, skip: ReadonlySet<string>): Record<string, unknown> {
  const o = item as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k in o) if (Object.hasOwn(o, k) && !skip.has(k) && !isFn(o[k])) out[k] = o[k];
  return out;
}

/** Whether the item's own properties (but skipped ones and functions) equal those of `sent`, without building the encoding. */
function sameDefault(item: object, sent: Record<string, unknown>, skip: ReadonlySet<string>): boolean {
  const o = item as Record<string, unknown>;
  let n = 0;
  for (const k in o) {
    if (!Object.hasOwn(o, k) || skip.has(k)) continue;
    const v = o[k];
    if (isFn(v)) continue;
    if (!Object.hasOwn(sent, k) || !deepEqual(v, sent[k])) return false;
    n++;
  }
  for (const _ in sent) n--;
  return n === 0;
}

/** Whether plain object `data` holds every property of plain object `part` with an equal value. */
function covers(data: unknown, part: unknown): boolean {
  if (!isPlainObject(data) || !isPlainObject(part)) return false;
  for (const k of Object.keys(part)) if (!Object.hasOwn(data, k) || !deepEqual(part[k], data[k])) return false;
  return true;
}

function defaultApply(target: object | undefined, data: unknown): object {
  const t = (target ?? {}) as Record<string, unknown>;
  const d = data as Record<string, unknown>;
  for (const k of Object.keys(d)) {
    const v = d[k];
    const old = t[k];
    if (Array.isArray(v) && Array.isArray(old)) copyArray(old, v);
    else t[k] = v;
  }
  return t;
}

/** Check a sync declaration and fill in the defaults. */
export function defineSync<S>(spec: SyncSpec<S>): SyncSchema<S> {
  const arrays = Object.entries(spec.arrays ?? {}).map(([name, f]): SyncedArray<S> => ({
    name,
    get: f.get ?? (s => {
      const a = field(s, name);
      if (!isTypedArray(a)) throw new TypeError(`synced array "${name}" is not a typed array`);
      return a;
    }),
    length: f.length ?? null,
    every: everyOf(`array "${name}"`, f.every),
  }));
  const values = Object.entries(spec.values ?? {}).map(([name, f]): SyncedValue<S> => ({
    name,
    get: f.get ?? (s => field(s, name)),
    set: f.set ?? ((s, v) => setInPlace(s as Record<string, unknown>, name, v)),
    every: everyOf(`value "${name}"`, f.every),
  }));
  const lists = Object.entries(spec.lists ?? {}).map(([name, f]): SyncedList<S> => {
    const skip = new Set(f.skip ?? []);
    const encode = f.encode;
    return {
      name,
      get: f.get ?? (s => {
        const l = field(s, name);
        if (!Array.isArray(l)) throw new TypeError(`synced list "${name}" is not an array`);
        return l as object[];
      }),
      encode: encode ?? ((item: object) => encodeDefault(item, skip)),
      same: f.same ?? (encode
        ? (item: object, sent: unknown, state: S) => deepEqual(encode(item, false, state), sent)
        : (item: object, sent: unknown) => sameDefault(item, sent as Record<string, unknown>, skip)),
      // The default comparison builds encode(item, false). For a fresh item, keeping that instead of the fresh
      // encoding stops the next snapshot from seeing a change that is not there, but only when the fresh data holds
      // all of it; otherwise the fresh data is kept, so the next snapshot sends the item again and the replica gets
      // the rest
      kept: encode && !f.same
        ? (item: object, data: unknown, fresh: boolean, state: S) => {
          if (!fresh) return data;
          const plain = encode(item, false, state);
          return covers(data, plain) ? plain : data;
        }
        : (_item: object, data: unknown) => data,
      apply: f.apply ?? defaultApply,
      every: everyOf(`list "${name}"`, f.every),
    };
  });
  const events = Object.entries(spec.events ?? {}).map(([name, f]): SyncedEvents<S> => ({
    name,
    take: f.take ?? (s => {
      const q = field(s, name);
      if (!Array.isArray(q)) throw new TypeError(`synced event queue "${name}" is not an array`);
      return q.splice(0);
    }),
    put: f.put ?? ((s, evs) => {
      const q = field(s, name) as unknown[];
      for (const e of evs) q.push(e);
    }),
  }));
  const queues = Object.entries(spec.queues ?? {}).map(([name, f]): SyncedQueue<S> => ({
    name,
    get: f.get ?? (s => field(s, name) as RecordQueue<NumberArray>),
  }));
  const seen = new Set<string>();
  for (const { name } of [...arrays, ...values, ...lists, ...events, ...queues]) {
    if (seen.has(name)) throw new Error(`field "${name}" is declared twice`);
    seen.add(name);
  }
  return { arrays, values, lists, events, queues };
}

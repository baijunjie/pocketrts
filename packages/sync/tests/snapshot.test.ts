import { describe, expect, it } from 'vitest';
import { defineSync, RecordQueue, SnapshotReplica, SnapshotWriter, type Snapshot } from '../src/index.js';
import { createDots, run, schema, SPARKS, step, type Dots, type DotsEvent } from './dots.js';

/** Post a snapshot the way a worker does: a structured clone with the buffers transferred. */
function post(w: SnapshotWriter<Dots>): Snapshot {
  const { snapshot, transfer } = w.write();
  return structuredClone(snapshot, { transfer });
}

function pair(seed = 7, dots = 12) {
  const auth = createDots({ seed, dots });
  const rep = createDots({ seed, dots });
  const writer = new SnapshotWriter(schema, auth);
  const replica = new SnapshotReplica(schema, rep);
  const sync = (): Snapshot => {
    const s = post(writer);
    replica.apply(s);
    return s;
  };
  return { auth, rep, writer, replica, sync };
}

/** The synced fields of the replica match the authority's (arrays within the active range). */
function expectSynced(auth: Dots, rep: Dots): void {
  expect(rep.n).toBe(auth.n);
  for (const k of ['id', 'x', 'y', 'hp'] as const) expect(Array.from(rep[k].subarray(0, rep.n))).toEqual(Array.from(auth[k].subarray(0, auth.n)));
  expect(rep.tick).toBe(auth.tick);
  expect(rep.paused).toBe(auth.paused);
  expect(rep.score).toEqual(auth.score);
  expect(rep.weather).toEqual(auth.weather);
  expect(rep.posts.map(({ timer: _, ...p }) => p)).toEqual(auth.posts.map(({ timer: _, ...p }) => p));
}

const spans = (s: Snapshot): number[][] => {
  const out: number[][] = [];
  for (let k = 0; k < s.arrays.length; k += 4) out.push([s.arrays[k], s.arrays[k + 2], s.arrays[k + 3]]);
  return out;
};

describe('SnapshotWriter / SnapshotReplica', () => {
  it('captures values and nested list fields even when delivery is delayed', () => {
    const state = { value: [1], list: [{ items: [2] }] };
    const spec = defineSync<typeof state>({ values: { value: {} }, lists: { list: {} } });
    const writer = new SnapshotWriter(spec, state);
    const replica = new SnapshotReplica(spec, { value: [] as number[], list: [] as typeof state.list });
    const { snapshot } = writer.write();
    state.value[0] = 3;
    state.list[0].items[0] = 4;
    replica.apply(structuredClone(snapshot));
    expect(replica.state).toEqual({ value: [1], list: [{ items: [2] }] });
    replica.apply(writer.write().snapshot);
    expect(replica.state).toEqual(state);
    replica.state.value[0] = 8;
    replica.state.list[0].items[0] = 9;
    const next = writer.write().snapshot;
    expect(next.values).toEqual([]);
    expect(next.lists).toEqual([]);
  });

  it('the first snapshot is full and carries the layout; the replica matches the authority', () => {
    const { auth, rep, sync } = pair();
    for (let t = 0; t < 5; t++) step(auth, []);
    run(auth, [{ k: 'post', owner: 1 }]);
    const s = sync();
    expect(s.seq).toBe(0);
    expect(s.layout).toContain('array x: Float32Array[64]');
    expect(s.layout).toContain('queue sparks: Float32Array / 4');
    // Whole arrays, past the active length too
    expect(spans(s)).toEqual([[0, 0, 64], [1, 0, 64], [2, 0, 64], [3, 0, 64]]);
    expectSynced(auth, rep);
  });

  it('a snapshot with nothing changed carries no data; later snapshots carry no layout', () => {
    const { sync } = pair();
    sync();
    const s = sync();
    expect(s.seq).toBe(1);
    expect(s.layout).toBeUndefined();
    expect(s.buf.byteLength).toBe(0);
    expect(s.arrays.length).toBe(0);
    expect(s.values).toEqual([]);
    expect(s.lists).toEqual([]);
    expect(s.events).toEqual([]);
    expect(sync().buf.byteLength).toBe(0);
  });

  it('only the span from the first to the last changed element is sent', () => {
    const { auth, rep, sync } = pair();
    sync();
    auth.x[3] = 1;
    auth.x[8] = 2;
    auth.hp[5] = 3;
    const s = sync();
    expect(spans(s)).toEqual([[1, 3, 6], [3, 5, 1]]);
    expect(s.values).toEqual([]);
    expectSynced(auth, rep);
  });

  it('elements past the active length are not compared or sent', () => {
    const { auth, rep, sync } = pair();
    sync();
    auth.x[auth.n + 2] = 42;
    expect(spans(sync())).toEqual([]);
    expect(rep.x[auth.n + 2]).not.toBe(42);
  });

  it('the active length shrinking and growing: the replica follows, including slots written while out of range', () => {
    const { auth, rep, sync } = pair();
    sync();
    // Kill dot 2: the last one moves into its slot, n shrinks
    run(auth, [{ k: 'hit', id: auth.id[2], dmg: 99 }]);
    sync();
    expectSynced(auth, rep);
    // A slot past the active length changes, then the range grows over it
    auth.x[auth.n] = 123;
    sync();
    auth.n++;
    sync();
    expect(rep.x[rep.n - 1]).toBe(123);
    run(auth, [{ k: 'spawn', x: 5, y: 6 }, { k: 'spawn', x: 7, y: 8 }]);
    for (let t = 0; t < 3; t++) step(auth, []);
    sync();
    expectSynced(auth, rep);
  });

  it('values are sent when they change, arrays and plain objects updated in place on the replica', () => {
    const { auth, rep, sync } = pair();
    sync();
    const score = rep.score;
    const weather = rep.weather;
    auth.score[1] = 5;
    let s = sync();
    expect(s.values.map(([i]) => schema.values[i].name)).toEqual(['score']);
    auth.weather.rain = true;
    s = sync();
    expect(s.values.map(([i]) => schema.values[i].name)).toEqual(['weather']);
    expect(rep.score).toBe(score);
    expect(rep.weather).toBe(weather);
    expectSynced(auth, rep);
  });

  it('list items are compared one by one and updated in place; skipped fields do not count as changes; the length follows', () => {
    const { auth, rep, sync } = pair();
    run(auth, [{ k: 'post', owner: 0 }, { k: 'post', owner: 1 }]);
    sync();
    const held = rep.posts[1];
    const history = held.history;
    expect(held).not.toHaveProperty('timer');
    step(auth, []);
    // Only timers changed
    expect(sync().lists.find(([i]) => schema.lists[i].name === 'posts')).toBeUndefined();
    run(auth, [{ k: 'level', post: 1 }]);
    const s = sync();
    expect(s.lists).toEqual([[0, 2, [[1, expect.objectContaining({ level: 2 })]]]]);
    expect(rep.posts[1]).toBe(held);
    expect(held.history).toBe(history);
    expect(held.history).toEqual([1, 2]);
    run(auth, [{ k: 'post', owner: 1 }]);
    sync();
    expect(rep.posts.length).toBe(3);
    auth.posts.length = 1;
    sync();
    expect(rep.posts.length).toBe(1);
    expect(rep.posts[0]).not.toBe(held);
    expectSynced(auth, rep);
  });

  it('a low-frequency list is compared every few snapshots, or as soon as its length changes', () => {
    const { auth, rep, sync } = pair();
    const phases: number[] = [];
    for (let k = 0; k < 11; k++) {
      sync();
      phases.push(rep.beacons[0].phase);
      step(auth, []);
    }
    // Compared at seq 0, 5 and 10
    expect(phases).toEqual([0, 0, 0, 0, 0, 5, 5, 5, 5, 5, 10]);
    auth.beacons.push({ phase: 99 });
    sync();
    expect(rep.beacons.length).toBe(3);
    expect(rep.beacons[0].phase).toBe(auth.beacons[0].phase);
  });

  it('events from several snapshots applied before one drain arrive once and in order', () => {
    const { auth, rep, sync } = pair();
    sync();
    const drained: DotsEvent[] = [];
    run(auth, [{ k: 'spawn', x: 1, y: 1 }]);
    sync();
    for (let t = 0; t < 10; t++) step(auth, []);
    run(auth, [{ k: 'hit', id: auth.id[0], dmg: 99 }]);
    sync();
    expect(auth.events).toEqual([]);
    drained.push(...rep.events.splice(0));
    sync();
    drained.push(...rep.events.splice(0));
    expect(drained.map(e => e.k)).toEqual(['spawn', 'wave', 'death']);
  });

  it('records are appended whole; what does not fit the replica queue is dropped whole', () => {
    const { auth, rep, sync } = pair();
    sync();
    for (let k = 0; k < 3; k++) run(auth, [{ k: 'hit', id: auth.id[0], dmg: 1 }]);
    sync();
    expect(rep.sparks.count).toBe(3);
    // Fill the authority queue to capacity twice before the replica drains
    for (let k = 0; k < SPARKS; k++) run(auth, [{ k: 'hit', id: auth.id[1], dmg: 0 }]);
    sync();
    expect(rep.sparks.count).toBe(SPARKS);
    const r = rep.sparks.take();
    expect(r.length).toBe(SPARKS * 4);
    expect(Array.from(r.subarray(0, 4))).toEqual([1, auth.x[0], auth.y[0], 1]);
    expect(Array.from(r.subarray(12, 16))).toEqual([1, auth.x[1], auth.y[1], 0]);
  });

  it('after the buffers are transferred, the authority keeps writing and the next snapshots still apply', () => {
    const { auth, rep, writer, replica } = pair();
    for (let k = 0; k < 4; k++) {
      const { snapshot, transfer } = writer.write();
      const sent = structuredClone(snapshot, { transfer });
      expect(snapshot.buf.byteLength).toBe(0); // detached
      step(auth, []);
      auth.x[0] += 1;
      replica.apply(sent);
    }
    replica.apply(post(writer));
    expectSynced(auth, rep);
  });

  it('rejects a layout mismatch, a first snapshot that is not full, and a gap; a reset makes the next snapshot full', () => {
    const { writer, rep } = pair();
    const first = post(writer);
    const second = post(writer);
    const third = post(writer);
    expect(() => new SnapshotReplica(schema, rep).apply(second)).toThrow(/first snapshot must be a full one/);
    const other = defineSync<Dots>({ arrays: { x: {}, y: {} } });
    expect(() => new SnapshotReplica(other, rep).apply(first)).toThrow(/layout differs/);
    const r = new SnapshotReplica(schema, rep);
    expect(r.seq).toBe(-1);
    expect(() => r.apply({ ...first, seq: -1 })).toThrow(/first snapshot must be a full one/);
    expect(r.seq).toBe(-1);
    r.apply(first);
    expect(() => r.apply(third)).toThrow(/expected snapshot 1, got 2/);
    writer.reset();
    const full = post(writer);
    expect(full.seq).toBe(0);
    r.apply(full);
    expect(r.seq).toBe(0);
  });

  it('distinguishes a newline in one field name from two separate fields', () => {
    const writer = new SnapshotWriter(defineSync({ values: { a: {}, b: {} } }), { a: 1, b: 2 });
    const state = { ['a\nvalue b']: 0 };
    const replica = new SnapshotReplica(defineSync({ values: { ['a\nvalue b']: {} } }), state);
    expect(() => replica.apply(writer.write().snapshot)).toThrow(/layout differs/);
    expect(state['a\nvalue b']).toBe(0);
  });

  it('a value holding a Map, Set or Date cannot be compared: the write that has to compare it throws', () => {
    for (const v of [new Map([[1, 1]]), new Set([1]), new Date(0)]) {
      const w = new SnapshotWriter(defineSync<{ v: unknown }>({ values: { v: {} } }), { v });
      w.write();
      expect(() => w.write()).toThrow(/cannot compare a (Map|Set|Date)/);
      w.reset();
      expect(w.write().snapshot.seq).toBe(0);
    }
  });

  it('rejects declaring a field twice and a bad refresh period', () => {
    expect(() => defineSync({ arrays: { a: {} }, values: { a: {} } })).toThrow(/declared twice/);
    expect(() => defineSync({ lists: { a: { every: 0 } } })).toThrow(/positive integer/);
  });
});

describe('another state: field names, kinds and capacities of its own', () => {
  interface Board {
    count: number;
    cells: Uint8Array;
    heat: Float64Array;
    big: BigInt64Array;
    mask: Uint8Array;
    names: string[];
    sites: { at: number; tags: string[]; fresh?: number }[];
    fx: RecordQueue<Int16Array>;
    log: string[];
  }
  const make = (): Board => {
    const raw = new Uint8Array(41);
    return {
      count: 0,
      cells: new Uint8Array(37),
      heat: new Float64Array(9),
      big: new BigInt64Array(3),
      // Not 4-byte aligned
      mask: raw.subarray(1, 40),
      names: [],
      sites: [],
      fx: new RecordQueue(new Int16Array(6), 3),
      log: [],
    };
  };
  const boardSchema = defineSync<Board>({
    arrays: {
      cells: { length: b => b.count },
      heat: { get: b => b.heat },
      big: {},
      mask: { length: b => b.count, every: 2 },
    },
    values: { count: {}, names: { set: (b, v) => (b.names = [...(v as string[])].reverse()) } },
    lists: {
      sites: {
        encode: (s, fresh) => (fresh ? { at: s.at, tags: s.tags } : { at: s.at }),
        same: (s, sent) => s.at === sent.at,
        apply: (t, d) => Object.assign(t ?? { at: 0, tags: [] as string[], fresh: 1 }, d),
      },
    },
    events: { log: { take: b => b.log.splice(0), put: (b, e) => b.log.push(...e.map(x => x.toUpperCase())) } },
    queues: { fx: { get: b => b.fx } },
  });

  it('random edits over many snapshots: the replica matches within the active range at every refresh', () => {
    const a = make();
    const b = make();
    const w = new SnapshotWriter(boardSchema, a);
    const r = new SnapshotReplica(boardSchema, b);
    let seed = 1;
    const rnd = (n: number): number => ((seed = (seed * 48271) % 2147483647) % n);
    for (let k = 0; k < 300; k++) {
      a.count = Math.max(0, Math.min(37, a.count + rnd(7) - 3));
      for (let e = rnd(4); e > 0; e--) {
        a.cells[rnd(37)] = rnd(256);
        a.mask[rnd(39)] = rnd(256);
        a.heat[rnd(9)] = rnd(1000) / 7;
      }
      if (rnd(10) === 0) a.heat[rnd(9)] = NaN;
      if (rnd(5) === 0) a.big[rnd(3)] = BigInt(rnd(1e6)) << 20n;
      const { snapshot, transfer } = w.write();
      r.apply(structuredClone(snapshot, { transfer }));
      expect(Array.from(b.cells.subarray(0, a.count))).toEqual(Array.from(a.cells.subarray(0, a.count)));
      expect(Array.from(b.heat)).toEqual(Array.from(a.heat));
      expect(Array.from(b.big)).toEqual(Array.from(a.big));
      if (snapshot.seq % 2 === 0) expect(Array.from(b.mask.subarray(0, a.count))).toEqual(Array.from(a.mask.subarray(0, a.count)));
    }
  });

  it('a custom encode with fresh-only data and the default same: a fresh item is not sent again next time', () => {
    type Site = { at: number; outline: number[] };
    const sch = defineSync<{ sites: Site[] }>({
      lists: { sites: { encode: (s: Site, fresh) => (fresh ? { at: s.at, outline: s.outline } : { at: s.at }) } },
    });
    const a = { sites: [{ at: 1, outline: [1, 2, 3] }] };
    const b = { sites: [] as Site[] };
    const w = new SnapshotWriter(sch, a);
    const r = new SnapshotReplica(sch, b);
    const send = (): Snapshot => {
      const { snapshot, transfer } = w.write();
      const s = structuredClone(snapshot, { transfer });
      r.apply(s);
      return s;
    };
    expect(send().lists).toEqual([[0, 1, [[0, { at: 1, outline: [1, 2, 3] }]]]]);
    expect(send().lists).toEqual([]);
    a.sites.push({ at: 2, outline: [4] });
    expect(send().lists).toEqual([[0, 2, [[1, { at: 2, outline: [4] }]]]]);
    expect(send().lists).toEqual([]);
    a.sites[0].at = 5;
    expect(send().lists).toEqual([[0, 2, [[0, { at: 5 }]]]]);
    expect(b.sites).toEqual([{ at: 5, outline: [1, 2, 3] }, { at: 2, outline: [4] }]);
    // Shrink and regrow: the regrown index is fresh again
    a.sites.length = 1;
    send();
    a.sites.push({ at: 3, outline: [6] });
    expect(send().lists).toEqual([[0, 2, [[1, { at: 3, outline: [6] }]]]]);
    expect(send().lists).toEqual([]);
    // After a reset every item is fresh
    w.reset();
    expect(send().lists[0][2].length).toBe(2);
    expect(send().lists).toEqual([]);
  });

  it('a fresh encoding that leaves out part of the plain one: the item is sent again once, so the replica gets it', () => {
    type Unit = { kind: string; hp: number };
    const sch = defineSync<{ units: Unit[] }>({
      lists: { units: { encode: (u: Unit, fresh) => (fresh ? { kind: u.kind } : { kind: u.kind, hp: u.hp }) } },
    });
    const a = { units: [{ kind: 'a', hp: 7 }] };
    const b = { units: [] as Unit[] };
    const w = new SnapshotWriter(sch, a);
    const r = new SnapshotReplica(sch, b);
    const lists: Snapshot['lists'][] = [];
    for (let k = 0; k < 3; k++) {
      const { snapshot, transfer } = w.write();
      lists.push(snapshot.lists);
      r.apply(structuredClone(snapshot, { transfer }));
    }
    expect(lists[1]).toEqual([[0, 1, [[0, { kind: 'a', hp: 7 }]]]]);
    expect(lists[2]).toEqual([]);
    expect(b.units).toEqual([{ kind: 'a', hp: 7 }]);
  });

  it('custom encode, same, apply, set, take and put; fresh-only data; 16-bit records', () => {
    const a = make();
    const b = make();
    const w = new SnapshotWriter(boardSchema, a);
    const r = new SnapshotReplica(boardSchema, b);
    const send = (): Snapshot => {
      const { snapshot, transfer } = w.write();
      const s = structuredClone(snapshot, { transfer });
      r.apply(s);
      return s;
    };
    a.names = ['a', 'b'];
    a.sites.push({ at: 3, tags: ['x'] });
    a.log.push('hello');
    a.fx.push([1, 2, 3]);
    a.fx.push([4, 5, 6]);
    send();
    expect(b.names).toEqual(['b', 'a']);
    expect(b.sites).toEqual([{ at: 3, tags: ['x'], fresh: 1 }]);
    expect(b.log).toEqual(['HELLO']);
    expect(Array.from(b.fx.records())).toEqual([1, 2, 3, 4, 5, 6]);
    a.sites[0].at = 4;
    a.sites[0].tags.push('y');
    const s = send();
    expect(s.lists).toEqual([[0, 1, [[0, { at: 4 }]]]]);
    expect(b.sites[0]).toEqual({ at: 4, tags: ['x'], fresh: 1 });
    a.fx.push([7, 8, 9]);
    send();
    // Full replica queue: the record is dropped whole
    expect(b.fx.count).toBe(2);
  });
});

describe('RecordQueue', () => {
  it('push, add, take and append keep whole records within capacity', () => {
    const q = new RecordQueue(new Float32Array(10), 3);
    expect(q.capacity).toBe(3);
    expect(q.push([1, 2, 3])).toBe(true);
    const o = q.add();
    q.data.set([4, 5, 6], o);
    expect(q.push([7, 8, 9])).toBe(true);
    expect(q.full).toBe(true);
    expect(q.push([0, 0, 0])).toBe(false);
    expect(q.add()).toBe(-1);
    expect(Array.from(q.take())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(q.count).toBe(0);
    expect(q.append([1, 1, 1, 2, 2])).toBe(1);
    expect(q.append(new Float32Array([3, 3, 3, 4, 4, 4, 5, 5, 5]))).toBe(2);
    expect(Array.from(q.records())).toEqual([1, 1, 1, 3, 3, 3, 4, 4, 4]);
    expect(() => new RecordQueue(new Float32Array(4), 0)).toThrow(RangeError);
  });
});

import { describe, expect, it } from 'vitest';
import { Hasher, StateHasher } from '../src/index.js';

const sum = (v: unknown, options?: ConstructorParameters<typeof StateHasher>[0]): number => {
  const h = new StateHasher(options);
  h.value(v);
  return h.digest();
};

describe('Hasher', () => {
  it('gives fixed values: the empty digest and a mixed state graph', () => {
    expect(new Hasher().digest()).toBe(2730464384);
    expect(sum({ a: 1, b: [true, 'x', null, undefined], m: new Map([[1, 2]]), s: new Set([3]), t: new Float32Array([1.5, NaN]) })).toBe(1618676108);
  });

  it('is a 32-bit unsigned integer, and digest does not reset the state', () => {
    const h = new Hasher();
    h.str('state');
    const d = h.digest();
    expect(Number.isInteger(d) && d >= 0 && d < 2 ** 32).toBe(true);
    expect(h.digest()).toBe(d);
    h.word(1);
    expect(h.digest()).not.toBe(d);
  });

  it('hashes numbers by their bits: -0 differs from 0, every NaN bit pattern is the same', () => {
    expect(sum(0)).not.toBe(sum(-0));
    const f32 = new Float32Array(2), u = new Uint32Array(f32.buffer);
    u[0] = 0x7fc00000;
    u[1] = 0x7fc00001;
    expect(Number.isNaN(f32[0]) && Number.isNaN(f32[1])).toBe(true);
    expect(sum(new Float32Array([f32[0]]))).toBe(sum(new Float32Array([f32[1]])));
    const f64 = new Float64Array(2), w = new Uint32Array(f64.buffer);
    w[1] = 0x7ff80000;
    w[3] = 0x7ff80000;
    w[2] = 1;
    expect(sum(f64[0])).toBe(sum(f64[1]));
    expect(sum(new Float64Array([f64[0]]))).toBe(sum(new Float64Array([f64[1]])));
  });

  it('typed() counts only the first n elements, and n is part of the hash', () => {
    const a = (arr: ArrayBufferView, n?: number): number => {
      const h = new Hasher();
      h.typed(arr, n);
      return h.digest();
    };
    expect(a(Int32Array.of(1, 2, 3), 2)).toBe(a(Int32Array.of(1, 2, 99), 2));
    expect(a(Int32Array.of(1, 2, 3), 2)).not.toBe(a(Int32Array.of(1, 2, 3), 3));
    expect(a(Uint8Array.of(1, 2), 9)).toBe(a(Uint8Array.of(1, 2)));
    // Elements by value, not by bytes: 8- and 16-bit arrays with the same values agree
    expect(a(Uint8Array.of(1, 2))).toBe(a(Uint16Array.of(1, 2)));
  });
});

describe('StateHasher.value', () => {
  it('changes when any value in the graph changes, and comes back when it is changed back', () => {
    const state = { units: [{ hp: 10, pos: Float32Array.of(1, 2) }], tags: new Set(['a']), owners: new Map([[1, 'p1']]) };
    const base = sum(state);
    state.units[0].pos[1] = 3;
    expect(sum(state)).not.toBe(base);
    state.units[0].pos[1] = 2;
    expect(sum(state)).toBe(base);
    state.tags.add('b');
    expect(sum(state)).not.toBe(base);
  });

  it('distinguishes container kinds and lengths, booleans, null and undefined', () => {
    const vals = [[], [0], new Map(), new Set(), {}, true, false, null, undefined, '', 0, new Uint8Array(0)];
    expect(new Set(vals.map(v => sum([v]))).size).toBe(vals.length);
  });

  it('hashes nested property values in key order but not their names; ignores functions', () => {
    expect(sum({ a: 1, b: 2 })).not.toBe(sum({ b: 2, a: 1 }));
    expect(sum({ a: 1 })).toBe(sum({ z: 1 }));
    expect(sum({ a: 1, f: () => 1 })).toBe(sum({ a: 1 }));
  });

  it('stops at maxDepth and at skipped objects (back-references)', () => {
    const deep = (leaf: number): unknown => ({ a: { b: { c: leaf } } });
    expect(sum(deep(1), { maxDepth: 1 })).toBe(sum(deep(2), { maxDepth: 1 }));
    expect(sum(deep(1))).not.toBe(sum(deep(2)));
    const root: { n: number; child?: { parent: unknown; k: number } } = { n: 1 };
    root.child = { parent: root, k: 2 };
    expect(sum(root.child, { skip: v => v === root })).toBe(sum({ k: 2 }));
    // Without skip a cycle still ends at maxDepth
    expect(Number.isInteger(sum(root))).toBe(true);
  });

  it('lets a property hook replace the value of a property at any depth', () => {
    const property = (k: string, v: unknown, h: StateHasher): boolean => {
      if (k !== 'def') return false;
      h.str((v as { key: string }).key);
      return true;
    };
    const a = { list: [{ def: { key: 'spear', huge: [1, 2, 3] }, hp: 5 }] };
    const b = { list: [{ def: { key: 'spear', huge: [9] }, hp: 5 }] };
    expect(sum(a, { property })).toBe(sum(b, { property }));
    expect(sum(a)).not.toBe(sum(b));
  });
});

describe('StateHasher.fields', () => {
  class World {
    n = 2;
    x = new Float32Array(8);
    cache = new Int32Array(4);
    name = 'w';
    extra = [Float32Array.of(1, 2, 3, 4)];
  }
  const fieldSum = (w: World): number => {
    const h = new StateHasher();
    h.fields(w, {
      omit: new Set(['cache']),
      length: (k, len) => (k === 'x' ? Math.min(len, w.n) : len),
      property: (k, v, hs) => {
        if (k !== 'extra') return false;
        for (const a of v as Float32Array[]) hs.typed(a, w.n);
        return true;
      },
    });
    return h.digest();
  };

  it('hashes field names, so the same values under another name differ', () => {
    const h1 = new StateHasher(), h2 = new StateHasher();
    h1.fields({ a: 1 });
    h2.fields({ b: 1 });
    expect(h1.digest()).not.toBe(h2.digest());
  });

  it('leaves out omitted fields, counts only the slots in use, and applies the property hook', () => {
    const w = new World();
    const base = fieldSum(w);
    w.cache[0] = 5;
    w.x[5] = 1;
    w.extra[0][3] = 9;
    expect(fieldSum(w)).toBe(base);
    w.x[1] = 1;
    expect(fieldSum(w)).not.toBe(base);
    w.x[1] = 0;
    w.extra[0][1] = 7;
    expect(fieldSum(w)).not.toBe(base);
  });

  it('accepts omit as a function', () => {
    const h1 = new StateHasher(), h2 = new StateHasher();
    h1.fields({ a: 1, tmp: 2 }, { omit: k => k === 'tmp' });
    h2.fields({ a: 1 });
    expect(h1.digest()).toBe(h2.digest());
  });
});

it('rejects DataView rather than treating it as an empty typed array', () => {
  expect(() => sum(new DataView(new ArrayBuffer(4)))).toThrow(TypeError);
});

it('applies constructor property rules at the root unless overridden', () => {
  const seen: string[] = [];
  const h = new StateHasher({ property: key => { seen.push(key); return false; } });
  h.fields({ a: { b: 1 } });
  h.fields({ c: { d: 2 } }, { property: () => true });
  expect(seen).toEqual(['a', 'b']);
});

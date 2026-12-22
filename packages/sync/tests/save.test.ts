import { expect, it } from 'vitest';
import { packState, unpackState } from '../src/save.js';

it('restores a shared path, map keys, cycles, special values and sliced views', () => {
  const path = { cells: new Uint16Array([9, 33, 65535]).subarray(1) };
  const state = { path, orders: [path, path], active: new Set([path]), cache: new Map([[path, path.cells]]),
    values: [undefined, -0, NaN, Infinity, -Infinity], self: null as unknown, ['__proto__']: 'data' };
  state.self = state;
  const bytes = packState(state);
  const copy = unpackState(Buffer.concat([Buffer.alloc(3), bytes]).subarray(3)) as typeof state;
  expect(copy.self).toBe(copy);
  expect(copy.orders[0]).toBe(copy.path);
  expect(copy.orders[1]).toBe(copy.path);
  expect(copy.cache.get(copy.path)).toBe(copy.path.cells);
  expect(copy.active.has(copy.path)).toBe(true);
  expect(copy.path.cells).toEqual(Uint16Array.of(33, 65535));
  expect(copy.values).toStrictEqual(state.values);
  expect(copy.__proto__).toBe('data');
  expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
});

it('rejects incomplete, damaged, extended or unsupported states', () => {
  const bytes = packState({ health: Float64Array.of(-0, NaN) });
  for (const bad of [bytes.subarray(0, 3), bytes.subarray(0, -1), Uint8Array.of(...bytes, 1)]) {
    expect(() => unpackState(bad)).toThrow(TypeError);
  }
  bytes[bytes.length - 1] ^= 1;
  expect(() => unpackState(bytes)).toThrow(TypeError);
  expect(() => packState({ time: new Date() })).toThrow(TypeError);
});

it('rejects malformed node data even with intact framing', () => {
  function framed(nodes: unknown, extra = 0): Uint8Array {
    const header = new TextEncoder().encode(JSON.stringify(nodes));
    const data = new Uint8Array(header.length + 8 + extra);
    data.set(header, 8);
    const view = new DataView(data.buffer);
    view.setUint32(4, header.length);
    let h = 2166136261;
    for (const b of data.subarray(4)) h = Math.imul(h ^ b, 16777619);
    view.setUint32(0, h);
    return data;
  }
  expect(() => unpackState(framed([['array', [[1]]]]))).toThrow(TypeError);
  expect(() => unpackState(framed([['bytes', 4, 1]], 1))).toThrow(TypeError);
  expect(() => unpackState(framed([['object', [['k', 0], ['k', 1]]]]))).toThrow(TypeError);
});

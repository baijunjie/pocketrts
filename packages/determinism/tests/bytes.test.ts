import { describe, expect, it } from 'vitest';
import { ByteReader, ByteWriter } from '../src/index.js';

describe('ByteWriter / ByteReader', () => {
  it('writes a fixed byte layout: varints, little-endian float32, length-prefixed lists', () => {
    const w = new ByteWriter();
    w.uint(300);
    w.float(1.5);
    w.list([1, 128], 4);
    expect(Array.from(w.done())).toEqual([172, 2, 0, 0, 192, 63, 2, 1, 128, 1]);
  });

  it('round-trips every kind of field, with the end flag set only after the last byte', () => {
    const w = new ByteWriter();
    w.byte(0x1ff);
    w.uint(0);
    w.uint(127);
    w.uint(128);
    w.uint(0xffffffff);
    w.float(-0.1);
    w.list([5, 70000], 2);
    w.bytes(Uint8Array.of(9, 8, 7));
    const r = new ByteReader(w.done());
    expect(r.byte()).toBe(0xff);
    expect([r.uint(), r.uint(), r.uint(), r.uint()]).toEqual([0, 127, 128, 0xffffffff]);
    expect(r.float()).toBe(Math.fround(-0.1));
    expect(r.list(2)).toEqual([5, 70000]);
    expect(r.end).toBe(false);
    expect(Array.from(r.bytes(3))).toEqual([9, 8, 7]);
    expect(r.end).toBe(true);
  });

  it('grows past its initial buffer and done() returns a copy', () => {
    const w = new ByteWriter();
    const xs = Array.from({ length: 1000 }, (_, k) => k * 977);
    w.list(xs, 1000);
    const out = w.done();
    w.byte(1);
    expect(new ByteReader(out).list(1000)).toEqual(xs);
    expect(w.done().length).toBe(out.length + 1);
  });

  it('reads a view at an offset of a larger buffer', () => {
    const w = new ByteWriter();
    w.float(2.25);
    const big = new Uint8Array(10);
    big.set(w.done(), 3);
    expect(new ByteReader(big.subarray(3, 7)).float()).toBe(2.25);
  });

  it('rejects values it cannot represent', () => {
    const w = new ByteWriter();
    for (const v of [-1, 1.5, 2 ** 32, NaN, Infinity]) expect(() => w.uint(v), String(v)).toThrow(RangeError);
    expect(() => w.list([1, 2, 3], 2)).toThrow(RangeError);
    expect(() => w.list([1, -3], 5)).toThrow(RangeError);
  });

  it('rejects truncated and malformed input', () => {
    expect(() => new ByteReader(new Uint8Array(0)).byte()).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(0x80)).uint()).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x80, 0x01)).uint()).toThrow(RangeError);
    // 2^32 encoded as a five-byte varint: above the 32-bit range
    expect(() => new ByteReader(Uint8Array.of(0x80, 0x80, 0x80, 0x80, 0x10)).uint()).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(1, 2, 3)).float()).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(3, 1)).list(2)).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(2, 1)).list(5)).toThrow(RangeError);
    expect(() => new ByteReader(Uint8Array.of(1, 2)).bytes(3)).toThrow(RangeError);
  });
});

it('leaves both cursors intact on a bad length or list element', () => {
  const w = new ByteWriter();
  w.uint(8);
  expect(() => w.list([1, -1], 5)).toThrow(RangeError);
  w.uint(9);
  expect([...w.done()]).toEqual([8, 9]);
  const r = new ByteReader(w.done());
  expect(r.uint()).toBe(8);
  for (const n of [-1, 0.5, NaN, Infinity]) expect(() => r.bytes(n)).toThrow(RangeError);
  expect(r.byte()).toBe(9);
});

it('writes one float32 NaN regardless of sign or payload', () => {
  const w = new ByteWriter();
  w.float(new ByteReader(Uint8Array.of(1, 0, 192, 255)).float());
  expect([...w.done()]).toEqual([0, 0, 192, 127]);
});

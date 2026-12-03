import { describe, expect, it } from 'vitest';
import { BucketGrid } from '../src/index.js';

describe('BucketGrid', () => {
  const x = Float32Array.of(5, 15, 6, 35, 15, 1);
  const y = Float32Array.of(5, 5, 9, 25, 5, 39);
  const alive = Uint8Array.of(1, 1, 1, 1, 0, 1);

  it('groups living entities by cell, in index order, with run starts and a total', () => {
    const g = new BucketGrid(4, 4, 10, 16);
    g.build(6, x, y, alive);
    const cell = (c: number): number[] => Array.from(g.items.subarray(g.start[c], g.start[c + 1]));
    expect(cell(g.cellAt(5, 5))).toEqual([0, 2]);
    expect(cell(g.cellAt(15, 5))).toEqual([1]);
    expect(cell(g.cellAt(35, 25))).toEqual([3]);
    expect(cell(g.cellAt(1, 39))).toEqual([5]);
    expect(g.start[16]).toBe(5);
  });

  it('forEachNear visits the cells of the clamped square row by row, and can stop early', () => {
    const g = new BucketGrid(4, 4, 10, 16);
    g.build(6, x, y, alive);
    const seen: number[] = [];
    expect(g.forEachNear(8, 8, 9, i => void seen.push(i))).toBe(false);
    expect(seen).toEqual([0, 2, 1]);
    const all: number[] = [];
    g.forEachNear(20, 20, 100, i => void all.push(i));
    expect(all.sort()).toEqual([0, 1, 2, 3, 5]);
    let n = 0;
    expect(g.forEachNear(20, 20, 100, () => ++n === 2)).toBe(true);
    expect(n).toBe(2);
  });

  it('rebuilding reflects moves and deaths', () => {
    const g = new BucketGrid(4, 4, 10, 16);
    g.build(6, x, y, alive);
    const x2 = x.slice(), a2 = alive.slice();
    x2[0] = 25;
    a2[2] = 0;
    g.build(6, x2, y, a2);
    expect(Array.from(g.items.subarray(g.start[g.cellAt(5, 5)], g.start[g.cellAt(5, 5) + 1]))).toEqual([]);
    expect(Array.from(g.items.subarray(g.start[g.cellAt(25, 5)], g.start[g.cellAt(25, 5) + 1]))).toEqual([0]);
  });
});

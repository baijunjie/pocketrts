import { describe, expect, it } from 'vitest';
import { chamferDistance, lineReach, nearestCell } from '../src/index.js';
import { plain } from './helpers.js';

const T = 32;

describe('lineReach', () => {
  const g = plain(20, [[10, 5], [10, 6], [10, 7]]);
  const stuck = (_a: number, b: number): boolean => g.block[b] !== 0;

  it('is 1 along a clear line, and for a zero-length line', () => {
    expect(lineReach(3 * T, 3 * T, 15 * T, 3 * T, T, 20, stuck)).toBe(1);
    expect(lineReach(100, 100, 100, 100, T, 20, stuck)).toBe(1);
  });

  it('stops at the last clear sample before an obstacle', () => {
    const ax = 3 * T + 16, ay = 6 * T + 16, bx = 15 * T + 16;
    const r = lineReach(ax, ay, bx, ay, T, 20, stuck);
    expect(r).toBeGreaterThan(0);
    expect(r).toBeLessThan(1);
    const stopX = ax + (bx - ax) * r;
    expect(stopX).toBeLessThan(10 * T);
    expect(stopX).toBeGreaterThan(10 * T - 16 - 1);
  });

  it('crossing a corner diagonally is blocked only when both ways round are', () => {
    const h = plain(10, [[5, 4]]);
    const st = (_a: number, b: number): boolean => h.block[b] !== 0;
    // From cell (4, 4) to (5, 5) through the shared corner: one way round, via (4, 5), is open
    expect(lineReach(4 * T + 16, 4 * T + 16, 5 * T + 16, 5 * T + 16, T, 10, st, 32)).toBe(1);
    h.setBlocked(4, 5, true);
    expect(lineReach(4 * T + 16, 4 * T + 16, 5 * T + 16, 5 * T + 16, T, 10, st, 32)).toBe(0);
  });

  it('tries directed corner steps in order and stops at the preceding sample', () => {
    const seen: [number, number][] = [];
    const reach = lineReach(1.5 * T, 1.5 * T, 3.5 * T, 3.5 * T, T, 10, (a, b) => {
      seen.push([a, b]);
      return a === 23 || b === 32;
    }, T / 2);
    // Six samples, with the second corner crossed on the fifth. The first corner
    // needs only its horizontal route. At the second, both routes are blocked.
    expect(reach).toBe(4 / 6);
    expect(seen).toEqual([[11, 22], [11, 12], [12, 22], [22, 33], [22, 23], [23, 33], [22, 32]]);
  });

  it('uses the numbered cells for a corner across a row boundary', () => {
    const seen: [number, number][] = [];
    lineReach(9.5 * T, 1.5 * T, 10.5 * T, 1.5 * T, T, 10, (a, b) => (seen.push([a, b]), false));
    expect(seen).toEqual([[19, 20], [19, 10], [10, 20]]);
    seen.length = 0;
    lineReach(10.5 * T, 1.5 * T, 9.5 * T, 1.5 * T, T, 10, (a, b) => (seen.push([a, b]), false));
    expect(seen).toEqual([[20, 19], [20, 29], [29, 19]]);
  });

  it('passes from and to cells to stuck', () => {
    const seen: [number, number][] = [];
    lineReach(1.5 * T, 1.5 * T, 3.5 * T, 1.5 * T, T, 20, (a, b) => (seen.push([a, b]), false));
    expect(seen).toEqual([[21, 22], [22, 23]]);
  });
});

describe('nearestCell', () => {
  it('clips rings without changing row order or repeating cells on a rectangular map', () => {
    const seen: number[] = [];
    expect(nearestCell(4, 3, 4, Infinity, c => { seen.push(c); return false; })).toBe(4);
    expect(seen).toEqual([4, 0, 1, 5, 8, 9, 2, 6, 10, 3, 7, 11]);
  });

  it('prefers a closer cell in the next ring over a diagonal', () => {
    expect(nearestCell(10, 10, 0, 4, c => c === 33 || c === 4)).toBe(4);
  });

  it('returns the cell itself when accepted, else the closest accepted cell by distance', () => {
    const g = plain(20, [[10, 10], [11, 10], [9, 10], [10, 9], [10, 11]]);
    const free = (c: number): boolean => !g.block[c];
    expect(nearestCell(20, 20, g.cell(5, 5), 10, free)).toBe(g.cell(5, 5));
    // Straight neighbours are blocked, diagonals are at distance √2: the first in row order wins
    expect(nearestCell(20, 20, g.cell(10, 10), 10, free)).toBe(g.cell(9, 9));
  });

  it('returns the cell itself when nothing within maxR is accepted, and stays inside the grid', () => {
    expect(nearestCell(10, 10, 55, 3, () => false)).toBe(55);
    expect(nearestCell(10, 10, 0, 2, c => c === 22)).toBe(22);
  });
});

describe('chamferDistance', () => {
  it('is 0 on sources, 1 per straight step and √2 per diagonal step', () => {
    const src = new Uint8Array(9 * 9);
    src[4 * 9 + 4] = 1;
    const d = chamferDistance(src, 9, 9);
    expect(d[4 * 9 + 4]).toBe(0);
    expect(d[4 * 9 + 7]).toBe(3);
    expect(d[1 * 9 + 1]).toBeCloseTo(3 * Math.SQRT2, 5);
    expect(d[0 * 9 + 2]).toBeCloseTo(2 + 2 * Math.SQRT2, 5);
  });

  it('takes the nearest of several sources and reads 1e9 with none', () => {
    const src = new Uint8Array(10);
    src[0] = src[9] = 1;
    expect(Array.from(chamferDistance(src, 10, 1))).toEqual([0, 1, 2, 3, 4, 4, 3, 2, 1, 0]);
    expect(chamferDistance(new Uint8Array(4), 2, 2)[3]).toBe(1e9);
  });
});

import { describe, expect, it } from 'vitest';
import { cornerFree, LocalPathfinder } from '../src/index.js';
import { plain, type TestGrid } from './helpers.js';

const rules = (g: TestGrid) => ({ block: g.block, canStep: () => true, canStepDiag: (a: number, b: number) => cornerFree(g.block, g.n, a, b) });
const path = (pf: LocalPathfinder): number[] => Array.from(pf.path.subarray(0, pf.length));

describe('LocalPathfinder', () => {
  it('a clear straight line: the path runs straight from start to goal (goal first)', () => {
    const g = plain(20);
    const pf = new LocalPathfinder();
    expect(pf.find(20, 20, g.cell(3, 5), g.cell(9, 5), 10, rules(g))).toBe(true);
    expect(path(pf)).toEqual([9, 8, 7, 6, 5, 4, 3].map(x => g.cell(x, 5)));
  });

  it('goes around a short wall with 8-connected, allowed steps', () => {
    const g = plain(20, [[8, 3], [8, 4], [8, 5], [8, 6], [8, 7]]);
    const pf = new LocalPathfinder();
    const s = g.cell(5, 5), t = g.cell(11, 5);
    expect(pf.find(20, 20, s, t, 12, rules(g))).toBe(true);
    const p = path(pf);
    expect(p[0]).toBe(t);
    expect(p[p.length - 1]).toBe(s);
    for (let k = 1; k < p.length; k++) {
      const a = p[k], b = p[k - 1];
      const dx = Math.abs((a % 20) - (b % 20)), dy = Math.abs(((a / 20) | 0) - ((b / 20) | 0));
      expect(Math.max(dx, dy)).toBe(1);
      expect(g.block[b]).toBe(0);
      if (dx && dy) expect(cornerFree(g.block, 20, a, b)).toBe(true);
    }
    // It passes the wall's end
    expect(p.some(c => c === g.cell(8, 2) || c === g.cell(8, 8))).toBe(true);
  });

  it('fails when the only way round is longer than the limit', () => {
    const wall = Array.from({ length: 16 }, (_, k) => [8, k + 2]);
    const g = plain(20, wall);
    const pf = new LocalPathfinder();
    const s = g.cell(5, 10), t = g.cell(11, 10);
    expect(pf.find(20, 20, s, t, 8, rules(g))).toBe(false);
    expect(pf.length).toBe(0);
    expect(pf.find(20, 20, s, t, 30, rules(g))).toBe(true);
  });

  it('fails for a blocked goal', () => {
    const g = plain(20, [[10, 10]]);
    expect(new LocalPathfinder().find(20, 20, g.cell(5, 10), g.cell(10, 10), 50, rules(g))).toBe(false);
  });

  it('does not squeeze through a diagonal wall', () => {
    // A diagonal line of blocked cells from (5, 9) to (13, 1), long enough that going around exceeds the limit
    const g = plain(20, Array.from({ length: 9 }, (_, k) => [5 + k, 9 - k]));
    const pf = new LocalPathfinder();
    expect(pf.find(20, 20, g.cell(8, 5), g.cell(10, 7), 6, rules(g))).toBe(false);
  });

  it('gives up after maxNodes expansions', () => {
    const g = plain(60);
    expect(new LocalPathfinder(10).find(60, 60, g.cell(2, 2), g.cell(50, 50), 100, rules(g))).toBe(false);
    expect(new LocalPathfinder(1200).find(60, 60, g.cell(2, 2), g.cell(50, 50), 100, rules(g))).toBe(true);
  });

  it('can be reused across grids of different sizes, with the same result each time', () => {
    const pf = new LocalPathfinder();
    const a = plain(20, [[8, 4], [8, 5], [8, 6]]), b = plain(30);
    pf.find(20, 20, a.cell(5, 5), a.cell(11, 5), 12, rules(a));
    const first = path(pf);
    pf.find(30, 30, b.cell(2, 2), b.cell(20, 20), 40, rules(b));
    expect(pf.length).toBe(19);
    pf.find(20, 20, a.cell(5, 5), a.cell(11, 5), 12, rules(a));
    expect(path(pf)).toEqual(first);
  });
});

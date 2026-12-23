import { describe, expect, it } from 'vitest';
import { cornerFree, DIR_NONE, FlowFields, type FlowLayer, GridReach, gridRegions, RevisionMemo } from '../src/index.js';
import { plain, rockyCells, type TestGrid } from './helpers.js';

/** The outline of a square room: walls on the ring from (x0, y0) to (x1, y1). */
function ring(x0: number, y0: number, x1: number, y1: number): number[][] {
  const out: number[][] = [];
  for (let x = x0; x <= x1; x++) out.push([x, y0], [x, y1]);
  for (let y = y0 + 1; y < y1; y++) out.push([x0, y], [x1, y]);
  return out;
}

/** A 20 × 20 plain with a closed room whose floor is the 3 × 3 cells from (9, 9). */
function room(limit = 50): { g: TestGrid; grid: { revision: number }; reach: GridReach; inside: number; outside: number } {
  const g = plain(20, ring(8, 8, 12, 12)), grid = { revision: 1 };
  return { g, grid, reach: new GridReach(20, 20, grid, limit), inside: g.cell(10, 10), outside: g.cell(3, 10) };
}

describe('GridReach.area', () => {
  it('collects exactly the closed-off place, in increasing order', () => {
    const { g, reach, inside, outside } = room();
    const area = reach.area(g, [inside])!;
    const want: number[] = [];
    for (let y = 9; y <= 11; y++) for (let x = 9; x <= 11; x++) want.push(g.cell(x, y));
    expect(Array.from(area.cells)).toEqual(want);
    for (let c = 0; c < 400; c++) expect(area.has(c)).toBe(want.includes(c));
    expect(area.has(outside)).toBe(false);
  });

  it('a place of exactly the limit fits, one cell more does not', () => {
    expect(room(9).reach.area(room().g, [room().inside])!.cells.length).toBe(9);
    expect(room(8).reach.area(room().g, [room().inside])).toBeNull();
    // Goals count towards the limit as well, each once
    const { g, reach } = room(2);
    expect(reach.area(plain(20, [[1, 2], [2, 1], [2, 2]]), [21, 21])!.cells.length).toBe(1);
    expect(reach.area(g, [21, 22, 23])).toBeNull();
  });

  it('several goals give the cells that lead to any of them', () => {
    const g = plain(20, [...ring(2, 2, 6, 6), ...ring(10, 10, 14, 14)]);
    const reach = new GridReach(20, 20, { revision: 1 }, 50);
    const both = reach.area(g, [g.cell(4, 4), g.cell(12, 12)])!;
    expect(both.cells.length).toBe(18);
    expect(both.has(g.cell(3, 3)) && both.has(g.cell(13, 13))).toBe(true);
  });

  it('goes diagonally where the layer allows it, unlike gridRegions', () => {
    // Two open cells touching at a corner, on a layer that lets units squeeze through
    const g = plain(6);
    for (let y = 1; y < 5; y++) for (let x = 1; x < 5; x++) g.setBlocked(x, y, !(x === y && x < 3));
    const reach = new GridReach(6, 6, { revision: 1 }, 50);
    const squeeze: FlowLayer = { ...g, canStepDiag: () => true };
    expect(Array.from(reach.area(squeeze, [g.cell(1, 1)])!.cells)).toEqual([g.cell(1, 1), g.cell(2, 2)]);
    expect(Array.from(reach.area(g, [g.cell(1, 1)])!.cells)).toEqual([g.cell(1, 1)]);
    const r = gridRegions(6, 6, c => !g.block[c]);
    expect(r.sizes).toEqual([1, 1]);
  });
});

describe('GridReach.check', () => {
  it('can run out of budget before ruling out a blocked start', () => {
    const { g, reach, inside } = room(2);
    expect(reach.check(g, 0, [inside])).toBe('over-limit');
    expect(room(9).reach.check(g, 0, [inside])).toBe('cut-off');
    expect(reach.check(g, 0, [0])).toBe('reachable');
  });

  it('tells reachable, cut off and over the limit apart', () => {
    const { g, reach, inside, outside } = room();
    expect(reach.check(g, g.cell(9, 9), [inside])).toBe('reachable');
    expect(reach.check(g, outside, [inside])).toBe('cut-off');
    // The open ground is larger than the limit, even though there is no way out of the room
    expect(reach.check(g, inside, [outside])).toBe('over-limit');
    expect(reach.check(g, g.cell(4, 10), [outside])).toBe('reachable');
    expect(reach.check(g, inside, [inside])).toBe('reachable');
    // One goal of several is enough
    expect(reach.check(g, g.cell(9, 9), [outside, inside])).toBe('reachable');
  });

  it('respects one-way steps in the direction the unit moves', () => {
    const g = plain(9);
    for (let y = 1; y < 8; y++) if (y !== 4) g.setBlocked(4, y, true);
    // A ledge: units drop east through the gap and cannot climb back
    const ledge: FlowLayer = { ...g, canStep: (a, b) => !(a % 9 === 4 && b % 9 === 3) };
    const reach = new GridReach(9, 9, { revision: 1 }, 81);
    const west = g.cell(2, 4), east = g.cell(6, 4);
    expect(reach.check(ledge, west, [east])).toBe('reachable');
    expect(reach.check(ledge, east, [west])).toBe('cut-off');
    expect(reach.from(ledge, west).reaches(east)).toBe(true);
    expect(reach.from(ledge, east).reaches(west)).toBe(false);
  });

  it('agrees with a finished flow field for every start, and with the walk from it', () => {
    const n = 24, g = plain(n, rockyCells(n).concat(rockyCells(n, undefined, 99)));
    const ff = new FlowFields(n, n, [g]), reach = new GridReach(n, n, ff, n * n);
    const results = new Set<string>();
    for (const goal of [g.cell(20, 20), g.cell(5, 5), g.cell(12, 3), g.cell(2, 21)]) {
      const f = ff.get(goal, 0, 0, () => Int32Array.of(goal));
      ff.finish(f);
      for (let c = 0; c < ff.n; c++) {
        const r = reach.check(g, c, [goal]);
        results.add(r);
        expect(r).toBe(f.dirs[c] === DIR_NONE ? 'cut-off' : 'reachable');
        if (!g.block[c] && !g.block[goal]) expect(reach.from(g, c).reaches(goal)).toBe(r === 'reachable');
      }
    }
    expect(results.size).toBe(2);
  });

  it('answers the same whatever was asked before', () => {
    const g = plain(20, [...ring(2, 2, 6, 6), ...ring(10, 10, 14, 14)]);
    // Either room fits the limit, both together do not
    const make = (): GridReach => new GridReach(20, 20, { revision: 1 }, 12);
    const a = g.cell(4, 4), b = g.cell(12, 12), out = g.cell(8, 8);
    const used = make();
    expect(used.check(g, out, [a])).toBe('cut-off');
    expect(used.check(g, out, [b])).toBe('cut-off');
    for (const goals of [[a], [b], [a, b], [g.cell(3, 3), a], [out]]) {
      for (const from of [out, a, b, g.cell(5, 5)]) expect(used.check(g, from, goals)).toBe(make().check(g, from, goals));
    }
    expect(used.check(g, out, [a, b])).toBe('over-limit');
  });

  it('remembers closed-off places until the grid changes, per layer', () => {
    const { g, grid, reach, inside, outside } = room();
    let asked = 0;
    const counted: FlowLayer = { ...g, canStep: () => { asked++; return true; } };
    reach.check(counted, outside, [inside]);
    expect(asked).toBeGreaterThan(0);
    asked = 0;
    expect(reach.check(counted, g.cell(17, 2), [g.cell(9, 11)])).toBe('cut-off');
    expect(asked).toBe(0);
    // Another unit class with its own layer is not answered from this one's
    const open = plain(20, ring(8, 8, 12, 12).filter(([x, y]) => !(x === 8 && y === 10)));
    expect(reach.check(open, g.cell(7, 10), [inside])).toBe('reachable');
    g.setBlocked(8, 10, false);
    grid.revision++;
    expect(reach.check(g, g.cell(7, 10), [inside])).toBe('reachable');
    g.setBlocked(8, 10, true);
    grid.revision++;
    expect(reach.check(g, g.cell(7, 10), [inside])).toBe('cut-off');
  });

  it('forgets on restore, though the version is one it has seen', () => {
    const g = plain(20, ring(8, 8, 12, 12)), ff = new FlowFields(20, 20, [g]), reach = new GridReach(20, 20, ff, 50);
    const saved = ff.save();
    ff.invalidate();
    const inside = g.cell(10, 10), outside = g.cell(7, 10), version = ff.version;
    expect(reach.check(g, outside, [inside])).toBe('cut-off');
    ff.restore(saved);
    g.setBlocked(8, 10, false);
    ff.invalidate();
    expect(ff.version).toBe(version);
    expect(reach.check(g, outside, [inside])).toBe('reachable');
  });
});

describe('GridReach.nearestReachable', () => {
  it('checks each passable candidate once when nothing qualifies on a large map', () => {
    const g = plain(512), reach = new GridReach(512, 512, { revision: 1 }, 2);
    let calls = 0;
    expect(reach.nearestReachable(g, 513, 514, Infinity, () => { calls++; return false; })).toBe(-1);
    expect(calls).toBe(510 * 510);
  });

  it('keeps a goal that can be reached and otherwise takes the nearest cell on this side of the wall', () => {
    const { g, reach, inside, outside } = room();
    expect(reach.nearestReachable(g, g.cell(9, 9), inside, 10)).toBe(inside);
    const c = reach.nearestReachable(g, outside, inside, 10);
    // The room's wall is two cells from the goal: three straight cells is the nearest outside, the first in row order
    expect(c).toBe(g.cell(10, 7));
    expect(reach.nearestReachable(g, outside, inside, 10, k => k % 20 < 8)).toBe(g.cell(7, 10));
    expect(reach.nearestReachable(g, outside, inside, 2)).toBe(-1);
    expect(reach.nearestReachable(g, outside, inside, 10, () => false)).toBe(-1);
  });

  it('skips nearer open ground that is cut off as well', () => {
    // A river in columns 8 to 11, the goal in it next to the far bank
    const river: number[][] = [];
    for (let y = 1; y < 19; y++) for (let x = 8; x < 12; x++) river.push([x, y]);
    const g = plain(20, river), reach = new GridReach(20, 20, { revision: 1 }, 50);
    const goal = g.cell(11, 10);
    expect(reach.nearestReachable(g, g.cell(15, 10), goal, 8)).toBe(g.cell(12, 10));
    expect(reach.nearestReachable(g, g.cell(3, 10), goal, 8)).toBe(g.cell(7, 10));
  });

  it('a unit standing on an impassable cell can look for a way off it', () => {
    const { g, reach } = room();
    expect(reach.nearestReachable(g, g.cell(8, 10), g.cell(3, 10), 5)).toBe(g.cell(3, 10));
  });
});

describe('GridReach: workspace', () => {
  it('a walk is refused once another search has begun or the grid has changed', () => {
    const { g, grid, reach, inside, outside } = room();
    const first = reach.from(g, outside);
    expect(first.reaches(inside)).toBe(false);
    const second = reach.from(g, inside);
    expect(() => first.reaches(inside)).toThrow(Error);
    expect(second.reaches(g.cell(9, 9))).toBe(true);
    grid.revision++;
    expect(() => second.reaches(inside)).toThrow(Error);
  });

  it('rejects cells, layers and limits that do not fit the grid, the same once an answer is remembered', () => {
    const { g, reach, inside, outside } = room();
    const refuses = (): void => {
      for (const bad of [-1, 400, 10.5, NaN, Infinity]) {
        expect(() => reach.area(g, [inside, bad]), `area ${bad}`).toThrow(RangeError);
        expect(() => reach.check(g, bad, [inside]), `check from ${bad}`).toThrow(RangeError);
        expect(() => reach.check(g, bad, [bad]), `check ${bad} to itself`).toThrow(RangeError);
        expect(() => reach.check(g, outside, [outside, bad]), `check to ${bad}`).toThrow(RangeError);
        expect(() => reach.from(g, bad), `from ${bad}`).toThrow(RangeError);
        expect(() => reach.from(g, outside).reaches(bad), `reaches ${bad}`).toThrow(RangeError);
        expect(() => reach.nearestReachable(g, outside, bad, 3), `nearest to ${bad}`).toThrow(RangeError);
      }
      const other = plain(10);
      expect(() => reach.area(other, [])).toThrow(RangeError);
      expect(() => reach.check(other, 11, [11])).toThrow(RangeError);
      expect(() => reach.from(other, 11)).toThrow(RangeError);
    };
    refuses();
    expect(reach.check(g, outside, [inside])).toBe('cut-off');
    refuses();
    for (const limit of [0, -1, 1.5, NaN, Infinity]) expect(() => new GridReach(20, 20, { revision: 1 }, limit)).toThrow(RangeError);
  });

  it('no goals: nothing leads there', () => {
    const { g, reach, outside } = room();
    expect(reach.area(g, [])!.cells.length).toBe(0);
    expect(reach.area(g, [])!.has(outside)).toBe(false);
    expect(reach.check(g, outside, [])).toBe('cut-off');
  });

  it('an unbounded radius searches the whole grid and still ends', () => {
    const { g, reach, inside, outside } = room();
    expect(reach.nearestReachable(g, outside, inside, Infinity, () => false)).toBe(-1);
    expect(reach.nearestReachable(g, outside, inside, Infinity, c => c === g.cell(18, 18))).toBe(g.cell(18, 18));
    expect(reach.nearestReachable(g, g.cell(1, 1), g.cell(18, 18), Infinity, c => c === g.cell(1, 1))).toBe(g.cell(1, 1));
    for (const bad of [-1, NaN]) expect(() => reach.nearestReachable(g, outside, inside, bad)).toThrow(RangeError);
  });

  it('stays correct over far more closed-off places than it remembers', () => {
    // Every other cell of every other row is a pocket of its own
    const n = 64, g = plain(n), pockets: number[] = [];
    for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
      if (x % 2 && y % 2) pockets.push(g.cell(x, y));
      else g.setBlocked(x, y, true);
    }
    const reach = new GridReach(n, n, { revision: 1 }, 50);
    for (let round = 0; round < 2; round++) {
      for (let i = 1; i < pockets.length; i++) expect(reach.check(g, pockets[0], [pockets[i]])).toBe('cut-off');
    }
  });

  it('goals in the corners do not search past the edge', () => {
    const { g, reach } = room(1000);
    expect(reach.area(g, [0])!.has(21)).toBe(cornerFree(g.block, 20, 21, 0));
    expect(reach.area(g, [399])!.cells.length).toBeGreaterThan(0);
  });
});

describe('RevisionMemo', () => {
  it('makes a value once per key and revision, empty results included', () => {
    const grid = { revision: 1 }, memo = new RevisionMemo<string, number | undefined>(grid);
    let made = 0;
    const make = (): undefined => { made++; return undefined; };
    memo.get('a', make);
    memo.get('a', make);
    expect(made).toBe(1);
    memo.get('b', make);
    expect(made).toBe(2);
    grid.revision++;
    memo.get('a', make);
    expect(made).toBe(3);
  });
});

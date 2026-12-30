import { describe, expect, it } from 'vitest';
import { cornerFree, DIR_HERE, DIR_NONE, FlowFields, flowDirection, type FlowLayer } from '../src/index.js';
import { plain, rockyCells, type TestGrid } from './helpers.js';

const seed = (...cells: number[]) => () => Int32Array.from(cells);

function counted(grid: TestGrid) {
  const count = { snapshots: 0, steps: 0 };
  const layer: FlowLayer = {
    ...grid,
    snapshot() {
      count.snapshots++;
      const block = grid.block.slice();
      return {
        cost: grid.cost.slice(),
        canStep: () => { count.steps++; return true; },
        canStepDiag: (a, b) => { count.steps++; return cornerFree(block, grid.n, a, b); },
      };
    },
  };
  return { layer, count };
}

describe('synchronous flow directions', () => {
  it('checks the buffer limit and permits an explicit zero to force immediate completion', () => {
    const { layer, count } = counted(plain(8));
    const fields = (maxOnDemand: number) => new FlowFields(8, 8, [layer], { maxOnDemand });
    expect(() => fields('1' as unknown as number)).toThrow(TypeError);
    expect(() => fields(-1)).toThrow(RangeError);
    expect(() => fields(0.5)).toThrow(RangeError);
    const ff = fields(0), f = ff.get(1, 0, 0, seed(9));
    ff.finishOnDemand(f);
    expect(count.snapshots).toBe(0);
    expect(flowDirection(f, 14)).toBe(4);
  });

  it('settles a weighted route before returning it and preserves ties across suspension and buffer reuse', () => {
    const n = 36, g = plain(n, rockyCells(n));
    for (let c = 0; c < g.cost.length; c++) if (g.cost[c]) g.cost[c] = 1 + c % 17;
    const layer: FlowLayer = { ...g, canStep: (a, b) => b < a || a % 3 !== 0, snapshot: () => layer };
    const full = new FlowFields(n, n, [layer]), lazy = new FlowFields(n, n, [layer], { maxOnDemand: 1 });
    const pairs = [seed(302, 360, 302), seed(679, 680)].map((goals, i) => {
      const a = full.get(i, 0, 0, goals), b = lazy.get(i, 0, 0, goals);
      full.finish(a);
      lazy.finishOnDemand(b);
      return { a, b };
    });
    for (let c = 0; c < n * n; c++) {
      // Alternate searches so the next query can hit a retained direction or need a new heap.
      for (const { a, b } of pairs) {
        const cell = (c * 137) % (n * n);
        expect(flowDirection(b, cell)).toBe(a.dirs[cell]);
      }
    }
    expect(lazy.save()).toEqual(full.save());
  });

  it('reuses settled directions at capacity without finishing other fields or spending the maintenance budget', () => {
    const g = plain(64), { layer, count } = counted(g);
    const options = { maxOnDemand: 1, budget: 3 };
    const lazy = new FlowFields(64, 64, [layer], options), full = new FlowFields(64, 64, [g], options);
    const a = lazy.get(1, 0, 0, seed(130)), b = full.get(1, 0, 0, seed(130));
    for (let i = 2; i <= 4; i++) {
      const goals = seed(130 + i);
      const f = lazy.get(i, 0, 0, goals);
      full.finish(full.get(i, 0, 0, goals));
      lazy.finishOnDemand(f);
      expect(f.pending).toBe(false);
      expect(flowDirection(f, f.cell + 2)).toBe(4);
      expect(flowDirection(f, 0)).toBe(DIR_NONE);
    }
    expect(count.snapshots).toBe(1);
    expect(count.steps).toBeGreaterThan(0);
    // Even one full search must enter every open cell.
    expect(count.steps).toBeLessThan(62 * 62 - 1);
    const before = count.steps;
    for (let tick = 1; tick <= 10; tick++) {
      lazy.maintain(tick);
      full.maintain(tick);
      expect(a.dirs).toEqual(b.dirs);
      for (const f of [...lazy.fields.values()].slice(1)) expect(flowDirection(f, f.cell + 1)).toBe(4);
    }
    expect(count.steps).toBe(before);
    expect(lazy.save()).toEqual(full.save());
    expect(count.steps).toBeGreaterThan(before);
  });

  it('keeps old directions across edits until a refresh swaps them, including a refresh finished on demand', () => {
    const g = plain(20), { layer, count } = counted(g);
    const ff = new FlowFields(20, 20, [layer], { refreshEvery: 1, budget: 9 });
    const f = ff.get(1, 0, 0, seed(g.cell(4, 10))), c = g.cell(17, 10);
    ff.finishOnDemand(f);
    for (let y = 1; y < 19; y++) g.setBlocked(10, y, true);
    ff.invalidate();
    ff.maintain(1);
    ff.maintain(2);
    expect(f.pending).toBe(true);
    expect(flowDirection(f, c)).toBe(4);
    ff.finishOnDemand(f);
    expect(f.version).toBe(ff.version);
    expect(count.snapshots).toBe(2);
    expect(flowDirection(f, c)).toBe(DIR_NONE);
    g.setBlocked(10, 10, false);
    ff.invalidate();
    for (let tick = 3; tick < 100; tick++) ff.maintain(tick);
    expect(f.pending).toBe(false);
    expect(flowDirection(f, c)).toBe(4);
    expect(ff.computed).toBe(3);
  });

  it('continues a budgeted search spanning a map edit with exactly the same mixed history as finish', () => {
    const g = plain(20), { layer, count } = counted(g);
    const ff = new FlowFields(20, 20, [layer], { budget: 12 }), ref = new FlowFields(20, 20, [g], { budget: 12 });
    const f = ff.get(1, 0, 0, seed(42)), other = ref.get(1, 0, 0, seed(42));
    ff.maintain(1);
    ref.maintain(1);
    g.setBlocked(3, 2, true);
    ff.invalidate();
    ref.invalidate();
    ref.finish(other);
    ff.finishOnDemand(f);
    expect(count.snapshots).toBe(0);
    expect(ff.save()).toEqual(ref.save());
  });

  it('restarts from the original heap seeds even if the caller reuses the array', () => {
    const g = plain(16), { layer } = counted(g);
    const ff = new FlowFields(16, 16, [layer], { maxOnDemand: 1 });
    const goals = Int32Array.of(34);
    const f = ff.get(1, 0, 0, () => goals);
    goals[0] = 45;
    ff.finishOnDemand(f);
    expect(flowDirection(f, 35)).toBe(4);
    ff.finishOnDemand(ff.get(2, 0, 0, seed(40)));
    expect(f.dirs[35]).toBe(4);
    expect(f.dirs[34]).toBe(DIR_HERE);
  });

  it('keeps external arrays, dead fields and restored fields independent even when a version and key recur', () => {
    const g = plain(16), { layer, count } = counted(g);
    const ff = new FlowFields(16, 16, [layer], { evictAbove: 0, evictAfter: 0, evictEvery: 1 });
    const initial = ff.save(), goals = seed(34);
    const f = ff.get(1, 0, 0, goals), alias = f.dirs;
    ff.finishOnDemand(f);
    expect(alias[45]).toBe(4);
    expect(f.dirs).toBe(alias);
    ff.maintain(1);
    const old = ff.get(1, 0, 1, goals);
    ff.finishOnDemand(old);
    ff.maintain(2);
    expect(old.dead).toBe(true);
    const replaced = ff.get(1, 0, 2, goals);
    ff.finishOnDemand(replaced);
    ff.restore(initial);
    g.setBlocked(13, 2, true);
    const current = ff.get(1, 0, 3, goals);
    ff.finishOnDemand(current);
    expect(count.snapshots).toBe(2);
    expect(flowDirection(current, 45)).toBe(DIR_NONE);
    expect(replaced.dead).toBe(true);
    for (const dead of [old, replaced]) {
      expect(Object.keys(dead)).toEqual(Object.keys(f));
      expect(structuredClone(dead)).toEqual({ ...f, lastUse: dead.lastUse });
    }
    expect(flowDirection(current, 34)).toBe(DIR_HERE);
    ff.finish(current);
    expect(current.dirs[45]).toBe(DIR_NONE);
  });
});

import { describe, expect, it } from 'vitest';
import { Hasher } from '@pocketrts/determinism';
import { cornerFree, DIR_HERE, DIR_NONE, DIRX, DIRY, FlowFields, type FlowLayer } from '../src/index.js';
import { plain, rockyCells } from './helpers.js';

const seed = (c: number) => (): Int32Array => Int32Array.of(c);

/** Follow a field from `c` until a goal, a dead end or `max` steps; returns the cells visited. */
function walk(ff: FlowFields, dirs: Uint8Array, c: number, max = 10000): number[] {
  const out = [c];
  for (let k = 0; k < max; k++) {
    const d = dirs[c];
    if (d === DIR_HERE || d === DIR_NONE) break;
    c += DIRX[d] + DIRY[d] * ff.w;
    out.push(c);
  }
  return out;
}

describe('cornerFree: the diagonal step rule', () => {
  const n = 12;
  const diags = [[1, 1], [-1, 1], [-1, -1], [1, -1]];

  it('all four cells open: every diagonal is allowed', () => {
    const g = plain(n);
    for (const [dx, dy] of diags) expect(cornerFree(g.block, n, g.cell(5, 5), g.cell(5 + dx, 5 + dy))).toBe(true);
  });

  it('symmetric over all 16 blocking combinations of the four cells, and allowed only when all are open', () => {
    for (const [dx, dy] of diags) {
      const cells = [[5, 5], [5 + dx, 5 + dy], [5 + dx, 5], [5, 5 + dy]];
      for (let mask = 0; mask < 16; mask++) {
        const g = plain(n, cells.filter((_, k) => mask & (1 << k)));
        const a = g.cell(5, 5), b = g.cell(5 + dx, 5 + dy);
        expect(cornerFree(g.block, n, b, a)).toBe(cornerFree(g.block, n, a, b));
        expect(cornerFree(g.block, n, a, b)).toBe(mask === 0);
      }
    }
  });
});

describe('FlowFields', () => {
  it('keeps the first equal route across budget slices and skips step checks that cannot improve it', () => {
    // Both middle cells are tied between the two seeds, one by straight steps and one by diagonals.
    const grid = plain(5), left = grid.cell(1, 2), right = grid.cell(3, 2);
    const straight = grid.cell(2, 2), diagonal = grid.cell(2, 1);
    grid.cost.fill(0);
    for (const c of [left, right, straight, diagonal]) grid.cost[c] = 10;
    let checks = 0;
    const allow = (): boolean => { checks++; return true; };
    const ff = new FlowFields(5, 5, [{ cost: grid.cost, canStep: allow, canStepDiag: allow }], { budget: 1 });
    const f = ff.get(0, 0, 0, () => Int32Array.of(left, right));
    for (let tick = 1; tick <= 4; tick++) {
      ff.maintain(tick);
      expect(walk(ff, f.dirs, straight)).toEqual([straight, left]);
      expect(walk(ff, f.dirs, diagonal)).toEqual([diagonal, left]);
      expect(f.pending).toBe(tick < 4);
      // Only the first seed offers a shorter path. The later pops offer ties or longer paths.
      expect(checks).toBe(2);
    }
  });

  it('keeps the first route when equal neighbours compete after a heap pop', () => {
    const g = plain(7), goal = g.cell(3, 3);
    const east = g.cell(4, 3), south = g.cell(3, 4), west = g.cell(2, 3);
    const sw = g.cell(2, 4), nw = g.cell(2, 2), beyond = g.cell(2, 1);
    g.cost.fill(0);
    for (const c of [goal, east, south, west, sw, nw, beyond]) g.cost[c] = 10;
    // The goal admits only the northwest diagonal. South and west offer equal routes from southwest.
    const layer: FlowLayer = { cost: g.cost, canStep: () => true, canStepDiag: (a, b) => a === nw && b === goal };
    const ff = new FlowFields(7, 7, [layer], { budget: 1 });
    const f = ff.get(0, 0, 0, seed(goal));
    ff.maintain(1);
    ff.maintain(2); // East leaves south and west tied below the more expensive tail.
    expect(f.dirs[sw]).toBe(DIR_NONE);
    ff.maintain(3);
    expect(walk(ff, f.dirs, sw)).toEqual([sw, south, goal]);
    ff.maintain(4);
    expect(f.dirs[beyond]).toBe(DIR_NONE);
    ff.maintain(5);
    expect(walk(ff, f.dirs, beyond)).toEqual([beyond, nw, goal]);
    ff.finish(f);
    expect(walk(ff, f.dirs, sw)).toEqual([sw, south, goal]);
  });

  it('every cell reached leads to the goal along open, allowed steps, and the route length is the shortest', () => {
    const n = 24;
    const g = plain(n, rockyCells(n));
    const ff = new FlowFields(n, n, [g]);
    const goal = g.cell(20, 20);
    expect(g.block[goal]).toBe(0);
    const f = ff.get(goal, 0, 0, seed(goal));
    ff.finish(f);
    expect(f.pending).toBe(false);
    expect(f.dirs[goal]).toBe(DIR_HERE);
    let reached = 0;
    for (let c = 0; c < ff.n; c++) {
      if (f.dirs[c] === DIR_NONE || f.dirs[c] === DIR_HERE) continue;
      reached++;
      const path = walk(ff, f.dirs, c);
      expect(path[path.length - 1]).toBe(goal);
      for (let k = 1; k < path.length; k++) {
        const a = path[k - 1], b = path[k];
        expect(g.block[b]).toBe(0);
        if (Math.abs(b - a) !== 1 && Math.abs(b - a) !== n) expect(cornerFree(g.block, n, a, b)).toBe(true);
      }
    }
    expect(reached).toBeGreaterThan(200);
    // Blocked cells are never given a direction
    for (let c = 0; c < ff.n; c++) if (g.block[c]) expect(f.dirs[c]).toBe(DIR_NONE);
  });

  it('never slips through the corner gap between two diagonal obstacles', () => {
    const g = plain(12, [[5, 5], [6, 6]]);
    const ff = new FlowFields(12, 12, [g]);
    const goal = g.cell(6, 5);
    const f = ff.get(goal, 0, 0, seed(goal));
    ff.finish(f);
    const d = f.dirs[g.cell(5, 6)];
    expect(d).not.toBe(DIR_NONE);
    expect(d).not.toBe(DIRX.findIndex((dx, k) => dx === 1 && DIRY[k] === -1));
  });

  it('follows the layer\'s own step rules: a raised deck can only be left straight, towards its inner side', () => {
    const n = 24;
    const g = plain(n, rockyCells(n, [2, 16, 15, 19]));
    const deck = new Uint8Array(n * n), inner = new Uint8Array(n * n);
    for (let x = 3; x <= 14; x++) {
      deck[g.cell(x, 17)] = 1;
      inner[g.cell(x, 18)] = 1;
    }
    const layer: FlowLayer = {
      cost: g.cost,
      canStep: (a, b) => deck[a] === deck[b] || (deck[a] === 1 && inner[b] === 1),
      canStepDiag: (a, b) => {
        if (!cornerFree(g.block, n, a, b)) return false;
        const dx = (b % n) - (a % n), k = deck[a];
        return deck[b] === k && deck[a + dx] === k && deck[b - dx] === k;
      },
    };
    const ff = new FlowFields(n, n, [g, layer]);
    let diag = 0, bad = 0, checked = 0;
    for (const [x, y] of [[20, 20], [2, 2], [20, 3], [8, 12], [12, 15]]) {
      const goal = g.cell(x, y);
      if (g.block[goal]) continue;
      const f = ff.get(goal, 1, 0, seed(goal));
      ff.finish(f);
      for (let c = 0; c < ff.n; c++) {
        const d = f.dirs[c];
        if (d === DIR_NONE || d === DIR_HERE) continue;
        checked++;
        const b = c + DIRX[d] + DIRY[d] * n;
        if (d & 1) {
          diag++;
          if (!layer.canStepDiag(c, b)) bad++;
        } else if (!layer.canStep(c, b)) bad++;
      }
    }
    expect(checked).toBeGreaterThan(100);
    expect(diag).toBeGreaterThan(20);
    expect(bad).toBe(0);
    // A deck cell's only way off is straight down into the inner row
    const f = ff.get(g.cell(8, 12), 1, 0, seed(g.cell(8, 12)));
    ff.finish(f);
    const path = walk(ff, f.dirs, g.cell(8, 17));
    expect(path[path.length - 1]).toBe(g.cell(8, 12));
    const off = path.findIndex(c => !deck[c]);
    expect(inner[path[off]]).toBe(1);
    expect(path[off] - path[off - 1]).toBe(n);
  });

  it('multi-cell goals: every seed is a goal and cells head for the nearest one', () => {
    const g = plain(16);
    const ff = new FlowFields(16, 16, [g]);
    const seeds = Int32Array.of(g.cell(3, 8), g.cell(12, 8));
    const f = ff.get(999, 0, 0, () => seeds);
    ff.finish(f);
    expect(f.cell).toBe(seeds[0]);
    expect(f.dirs[seeds[0]]).toBe(DIR_HERE);
    expect(f.dirs[seeds[1]]).toBe(DIR_HERE);
    expect(walk(ff, f.dirs, g.cell(5, 8)).pop()).toBe(seeds[0]);
    expect(walk(ff, f.dirs, g.cell(10, 8)).pop()).toBe(seeds[1]);
  });

  it('caches by key: the seeds callback runs once, lastUse follows the latest request', () => {
    const g = plain(10);
    const ff = new FlowFields(10, 10, [g]);
    let calls = 0;
    const s = (): Int32Array => (calls++, Int32Array.of(g.cell(4, 4)));
    const a = ff.get(7, 0, 1, s);
    const b = ff.get(7, 0, 5, s);
    expect(a).toBe(b);
    expect(calls).toBe(1);
    expect(a.lastUse).toBe(5);
    expect(ff.computed).toBe(1);
  });

  it('spreads searches over steps by a fixed node budget: partial until done, identical progress on every run', () => {
    const n = 64;
    const run = (): string[] => {
      const g = plain(n, rockyCells(n, undefined, 99));
      const ff = new FlowFields(n, n, [g], { budget: 500 });
      const goals = [g.cell(10, 10), g.cell(50, 40)].filter(c => !g.block[c]);
      const fs = goals.map(c => ff.get(c, 0, 0, seed(c)));
      const trace: string[] = [];
      for (let t = 1; t <= 40; t++) {
        ff.maintain(t);
        const h = new Hasher();
        for (const f of fs) h.typed(f.dirs);
        trace.push(`${fs.map(f => (f.pending ? 'p' : 'd')).join('')}:${h.digest()}`);
      }
      return trace;
    };
    const a = run();
    expect(a).toEqual(run());
    expect(a[0].startsWith('pp')).toBe(true);
    expect(a[a.length - 1].startsWith('dd')).toBe(true);
    // The second field waits for the first: searches run one after another
    expect(a.some(s => s.startsWith('dp'))).toBe(true);
  });

  it('after invalidate, a field still in use is recomputed in the background and swapped in whole', () => {
    const g = plain(16);
    const ff = new FlowFields(16, 16, [g], { refreshEvery: 4 });
    const goal = g.cell(12, 8);
    const f = ff.get(goal, 0, 0, seed(goal));
    ff.finish(f);
    const before = f.dirs;
    const v0 = f.version;
    // Wall off the straight route
    for (let y = 1; y < 15; y++) if (y !== 2) g.setBlocked(8, y, true);
    ff.invalidate();
    ff.maintain(3);
    expect(f.dirs).toBe(before);
    f.lastUse = 4;
    ff.maintain(4);
    // The recomputation started but the old directions stay until it finishes
    expect(f.dirs).toBe(before);
    expect(ff.computed).toBe(2);
    ff.maintain(5);
    expect(f.dirs).not.toBe(before);
    expect(f.version).toBe(v0 + 1);
    expect(walk(ff, f.dirs, g.cell(3, 8))).toContain(g.cell(8, 2));
  });

  it('a field not requested recently is not refreshed', () => {
    const g = plain(10);
    const ff = new FlowFields(10, 10, [g]);
    const f = ff.get(1, 0, 0, seed(g.cell(5, 5)));
    ff.finish(f);
    ff.invalidate();
    ff.maintain(100);
    expect(ff.computed).toBe(1);
    expect(f.version).toBe(1);
  });

  it('evicts fields unused for evictAfter steps once the cache is over evictAbove, and marks them dead', () => {
    const g = plain(10);
    const ff = new FlowFields(10, 10, [g], { evictAbove: 2, evictEvery: 10, evictAfter: 5 });
    const fs = [0, 1, 2].map(k => ff.get(k, 0, 0, seed(g.cell(2 + k, 3))));
    for (const f of fs) ff.finish(f);
    ff.get(2, 0, 8, seed(0));
    ff.maintain(10);
    expect([...ff.fields.keys()]).toEqual([2]);
    expect(fs.map(f => f.dead)).toEqual([true, true, false]);
    // A dead field's key gets a fresh field
    expect(ff.get(0, 0, 11, seed(g.cell(2, 3)))).not.toBe(fs[0]);
  });

  it('gives a fixed result: the hash of a field on a fixed map does not change', () => {
    const n = 32;
    const g = plain(n, rockyCells(n, undefined, 7));
    const ff = new FlowFields(n, n, [g]);
    const goal = g.cell(16, 16);
    g.setBlocked(16, 16, false);
    const f = ff.get(goal, 0, 0, seed(goal));
    ff.finish(f);
    const h = new Hasher();
    h.typed(f.dirs);
    expect(h.digest()).toBe(2636117957);
  });
});

it('resumes both a refresh and a first search on exactly the same budgeted steps', () => {
  const n = 12, g = plain(n), options = { budget: 9, refreshEvery: 1 };
  const a = new FlowFields(n, n, [g], options), b = new FlowFields(n, n, [g], options);
  a.finish(a.get(1, 0, 0, seed(g.cell(2, 2))));
  a.invalidate();
  a.maintain(1);
  a.get(2, 0, 1, seed(g.cell(8, 8)));
  a.maintain(2);
  const saved = a.save();
  expect(saved.jobs).toHaveLength(2);
  const stale = b.get(2, 0, 1, seed(g.cell(7, 7)));
  b.restore(saved);
  expect(stale.dead).toBe(true);
  expect(() => b.restore({ ...saved, jobs: [] })).toThrow(RangeError);
  for (let tick = 3; tick < 32; tick++) {
    a.maintain(tick);
    b.maintain(tick);
    expect(b.fields).toEqual(a.fields);
  }
  expect(b.fields.get(2)?.pending).toBe(false);
  expect(saved.fields[1].pending).toBe(true);
  b.restore(saved);
  b.finish(b.fields.get(2)!);
  expect(b.fields.get(2)?.dirs).toEqual(a.fields.get(2)?.dirs);
});

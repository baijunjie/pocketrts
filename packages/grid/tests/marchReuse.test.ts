import { describe, expect, it } from 'vitest';
import {
  createMarch, exportMarchMemory, restoreMarchMemory, DEFAULT_MARCH_RULES as M, FlowFields, GridGround, lineFormation, MARCH_SLOT, marchSlot, rerouteMarch, updateMarches,
  type FormationUnit, type March, type MarchMembers,
} from '../src/index.js';
import { plain } from './helpers.js';

const CELL = 32, N = 60, DT = 1 / 30;
const mid = (c: number): number => (c + 0.5) * CELL;
const soldier: FormationUnit = { row: 0, radius: 6, speed: 90 };

/** Scattered rocks of 2 × 3 cells, and two walls that make the way to the goal a flow field's. */
function rocks(): ReturnType<typeof plain> {
  const cells: number[][] = [];
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 5; j++) {
      const x = 20 + 4 * i, y = 18 + 5 * j + (i & 1) * 2;
      for (let a = 0; a < 2; a++) for (let b = 0; b < 3; b++) cells.push([x + a, y + b]);
    }
  }
  for (let y = 1; y < 15; y++) cells.push([16, y]);
  for (let y = 45; y < 59; y++) cells.push([16, y]);
  return plain(N, cells);
}

/** A fresh ground on the rocks, with its own flow fields. */
function ground(): { gr: GridGround; ff: FlowFields } {
  const grid = rocks(), ff = new FlowFields(N, N, [grid]);
  return { gr: new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff }), ff };
}

/**
 * March `count` soldiers from cell (sx, sy) to cell (gx, gy) for up to `steps` steps, each member on its place: a
 * hash of where every place stood at every step.
 */
function march(marches: March[], w: { gr: GridGround; ff: FlowFields }, count: number, sx: number, sy: number, gx: number, gy: number, steps: number, restoreAt?: number): { g: March; hash: number } {
  const f = lineFormation(Array(count).fill(soldier), mid(gx), mid(gy), 1, 0);
  let g = createMarch(marches, w.gr, M, {
    layer: 0, x: mid(sx), y: mid(sy), destX: mid(gx), destY: mid(gy), destCell: w.gr.cellAt(mid(gx), mid(gy)), hold: false, fx: 1, fy: 0, formation: f,
  });
  const place = (i: number): typeof MARCH_SLOT => (marchSlot(g, f.row[i], f.col[i]), MARCH_SLOT);
  const mem: MarchMembers = {
    n: count, alive: () => true, march: () => g.id, leave: () => {}, x: i => place(i).x, y: i => place(i).y, row: i => f.row[i], col: i => f.col[i],
    state: () => 0,
  };
  let hash = 0;
  for (let tick = 1; tick <= steps && !g.arrived; tick++) {
    if (tick === restoreAt) {
      const memory = exportMarchMemory(g);
      expect(memory.beyond.length).toBeGreaterThan(0);
      const restored = structuredClone(g);
      w.ff.restore(w.ff.save());
      if (g.field) restored.field = w.ff.fields.get(g.field.key)!;
      restoreMarchMemory(restored, memory);
      marches[g.id] = g = restored;
    }
    w.gr.tick = tick;
    w.ff.maintain(tick);
    updateMarches(marches, () => w.gr, mem, M, DT, tick);
    for (let i = 0; i < count; i++) hash = (Math.imul(hash ^ Math.round(g.mX[i] * 1000), 16777619) ^ Math.round(g.mY[i] * 1000)) >>> 0;
  }
  return { g, hash };
}

describe('a march set going in one that has ended', () => {
  it('moves bit for bit as a new one does, whatever the ended march found about the obstacles on its way', () => {
    // The same history on both grounds: a large column through the rocks, which then ends
    const a = ground(), b = ground();
    const reused: March[] = [], fresh: March[] = [];
    march(reused, a, 250, 56, 50, 38, 31, 1500).g.alive = false;
    march(fresh, b, 250, 56, 50, 38, 31, 1500).g.alive = false;
    // A small column to the same goal: one in the ended march, the other in a march of its own
    const again = march(reused, a, 24, 6, 30, 38, 31, 1500);
    const other = march([], b, 24, 6, 30, 38, 31, 1500);
    expect(again.g).toBe(reused[0]);
    expect(other.g).not.toBe(fresh[0]);
    expect(again.hash).toBe(other.hash);
  }, 30_000);

  it('holds no spot, wait or blocked way of the members of the march before', () => {
    const w = ground(), marches: March[] = [];
    const first = march(marches, w, 40, 6, 30, 12, 30, 0).g;
    first.mSpotX.fill(100);
    first.mSpotY.fill(100);
    first.mWait.fill(0.5);
    first.mBlock.fill(1);
    first.alive = false;
    const g = march(marches, w, 30, 6, 30, 12, 30, 0).g;
    expect(g).toBe(first);
    for (let i = 0; i < 30; i++) {
      expect(g.mSpotX[i]).toBeNaN();
      expect(g.mSpotY[i]).toBeNaN();
      expect(g.mWait[i]).toBe(0);
      expect(g.mBlock[i]).toBe(0);
    }
  });
});

it('does not add the same approach twice when a short column order is repeated', () => {
  const { gr } = ground(), x = mid(15), y = mid(30), destCell = gr.cellAt(x, y);
  const formation = lineFormation(Array(100).fill(soldier), x, y, 1, 0, null, { aspect: 0.3 });
  const g = createMarch([], gr, M, {
    layer: 0, x: mid(9), y, destX: x, destY: y, destCell, hold: false, fx: 1, fy: 0, formation,
  });
  expect(g.depth).toBeGreaterThan(g.wide);
  expect(g.pDone).toBe(true);
  expect(g.lead).toBeGreaterThan(0);
  expect(g.lead).toBeLessThan(g.wide);
  const distance = g.odo, front = g.x;
  for (let i = 0; i < 3; i++) {
    rerouteMarch(gr, g, M, x, y, destCell, false, 1, 0);
    expect(g.x).toBeCloseTo(front);
    expect(g.odo).toBeCloseTo(distance);
    expect(g.laidOdo).toBeCloseTo(distance);
  }
});

describe('a column turned round', () => {
  it('forgets what its places held for their members: each place now belongs to another member', () => {
    const w = ground(), marches: March[] = [];
    const { g } = march(marches, w, 40, 6, 30, 12, 30, 30);
    const n = g.rowStart[g.rows];
    g.mSpotX.fill(100, 0, n);
    g.mSpotY.fill(100, 0, n);
    g.mWait.fill(0.5, 0, n);
    g.mBlock.fill(1, 0, n);
    expect(rerouteMarch(w.gr, g, M, mid(2), mid(30), w.gr.cellAt(mid(2), mid(30)), false, -1, 0)).toBe(true);
    for (let i = 0; i < n; i++) {
      expect(g.mSpotX[i]).toBeNaN();
      expect(g.mSpotY[i]).toBeNaN();
      expect(g.mWait[i]).toBe(0);
      expect(g.mBlock[i]).toBe(0);
    }
  });
});

it('carries remembered passages across a change of march identity and clears a reused destination', () => {
  const { g, hash } = march([], ground(), 250, 56, 50, 38, 31, 320);
  expect(march([], ground(), 250, 56, 50, 38, 31, 320, 180).hash).toBe(hash);
  const memory = exportMarchMemory(g);
  expect(memory.beyond.length).toBeGreaterThan(0);
  const copy = { ...g };
  const empty = exportMarchMemory(copy);
  restoreMarchMemory(copy, memory);
  expect(exportMarchMemory(copy)).toEqual(memory);
  restoreMarchMemory(copy, empty);
  expect(exportMarchMemory(copy)).toEqual(empty);
  expect(exportMarchMemory(g)).toEqual(memory);
});

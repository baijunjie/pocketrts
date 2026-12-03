import { describe, expect, it } from 'vitest';
import { CostPathfinder, type CellArea } from '../src/index.js';

/** Costs from rows of text: '.' 1, '~' 0.35, ':' 4, '#' 0 (impassable). */
function costs(rows: string[]) {
  const w = rows[0].length, h = rows.length;
  const cost = new Float32Array(w * h);
  const table: Record<string, number> = { '.': 1, '~': 0.35, ':': 4, '#': 0 };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cost[y * w + x] = table[rows[y][x]];
  return { w, h, cost, cell: (x: number, y: number) => y * w + x, all: { x0: 0, y0: 0, x1: w - 1, y1: h - 1 } as CellArea };
}

const path = (pf: CostPathfinder, w: number): [number, number][] =>
  Array.from(pf.path.subarray(0, pf.length), c => [c % w, (c / w) | 0]);

/** Every step moves to a neighbour, onto a passable cell, and never cuts a blocked corner. */
function expectValid(p: [number, number][], g: ReturnType<typeof costs>) {
  for (let k = 1; k < p.length; k++) {
    const [ax, ay] = p[k], [bx, by] = p[k - 1];
    expect(Math.max(Math.abs(ax - bx), Math.abs(ay - by))).toBe(1);
    expect(g.cost[g.cell(bx, by)]).not.toBe(0);
    if (ax !== bx && ay !== by) {
      expect(g.cost[g.cell(bx, ay)]).not.toBe(0);
      expect(g.cost[g.cell(ax, by)]).not.toBe(0);
    }
  }
}

describe('CostPathfinder', () => {
  it('runs straight across open ground, goal first', () => {
    const g = costs(['......', '......', '......']);
    const pf = new CostPathfinder();
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(5, 1), g.all, g.cost, 0.55)).toBe(true);
    expect(path(pf, g.w)).toEqual([[5, 1], [4, 1], [3, 1], [2, 1], [1, 1], [0, 1]]);
  });

  it('takes a cheap detour over a shorter, dearer way', () => {
    const g = costs([
      '.......',
      '.:::::.',
      '.~~~~~.',
    ]);
    const pf = new CostPathfinder();
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(6, 1), g.all, g.cost, 0.3)).toBe(true);
    const p = path(pf, g.w);
    expectValid(p, g);
    expect(p.filter(([, y]) => y === 2).length).toBeGreaterThanOrEqual(5);
    expect(p.some(([x, y]) => y === 1 && x > 0 && x < 6)).toBe(false);
  });

  it('never steps diagonally between two blocked cells or past a blocked corner', () => {
    const g = costs([
      '....',
      '.#..',
      '..#.',
      '....',
    ]);
    const pf = new CostPathfinder();
    expect(pf.find(g.w, g.h, g.cell(1, 2), g.cell(2, 1), g.all, g.cost, 0.55)).toBe(true);
    const p = path(pf, g.w);
    expectValid(p, g);
    expect(p.length).toBeGreaterThan(2);
    // A single blocked cell at a corner already refuses the diagonal
    const h = costs(['..', '#.']);
    expect(pf.find(h.w, h.h, h.cell(0, 0), h.cell(1, 1), h.all, h.cost, 0.55)).toBe(true);
    expect(path(pf, h.w)).toEqual([[1, 1], [1, 0], [0, 0]]);
    const m = costs(['.#', '..']);
    expect(pf.find(m.w, m.h, m.cell(0, 0), m.cell(1, 1), m.all, m.cost, 0.55)).toBe(true);
    expect(path(pf, m.w)).toEqual([[1, 1], [0, 1], [0, 0]]);
  });

  it('fails when the goal cannot be reached anywhere, or is itself impassable', () => {
    const g = costs([
      '...#...',
      '...#...',
      '...#...',
    ]);
    const pf = new CostPathfinder();
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(6, 1), g.all, g.cost, 0.55)).toBe(false);
    expect(pf.length).toBe(0);
    expect(pf.findAround(g.w, g.h, g.cell(0, 1), g.cell(6, 1), 1, g.all, g.cost, 0.55)).toBe(false);
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(3, 1), g.all, g.cost, 0.55)).toBe(false);
  });

  it('stays inside the search area', () => {
    const g = costs([
      '.......',
      '...#...',
      '.......',
    ]);
    const pf = new CostPathfinder();
    const row: CellArea = { x0: 0, y0: 1, x1: 6, y1: 1 };
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(6, 1), row, g.cost, 0.55)).toBe(false);
    const top: CellArea = { x0: 0, y0: 0, x1: 6, y1: 1 };
    expect(pf.find(g.w, g.h, g.cell(0, 1), g.cell(6, 1), top, g.cost, 0.55)).toBe(true);
    expect(path(pf, g.w).every(([, y]) => y <= 1)).toBe(true);
  });

  it('findAround: widens to the whole bounds when the box around the ends has no way through', () => {
    const g = costs([
      '..........',
      '.#######..',
      '.#.....#..',
      '.#.....#..',
      '.#######..',
      '..........',
    ]);
    const pf = new CostPathfinder();
    const bounds = g.all;
    const s = g.cell(3, 2), t = g.cell(5, 3);
    // Inside a closed room both ends are reached within a margin of 1
    expect(pf.findAround(g.w, g.h, s, t, 1, bounds, g.cost, 0.55)).toBe(true);
    // From inside the room to outside: no way at all
    expect(pf.findAround(g.w, g.h, s, g.cell(9, 3), 1, bounds, g.cost, 0.55)).toBe(false);
    // The box around (0, 0)–(4, 0) with margin 1 reaches only row 1; the only way round the wall is the gap in the bottom row
    const h = costs([
      '..#......',
      '..#......',
      '..#......',
      '..#......',
      '.........',
    ]);
    const a = h.cell(0, 0), b = h.cell(4, 0);
    expect(pf.find(h.w, h.h, a, b, { x0: 0, y0: 0, x1: 5, y1: 1 }, h.cost, 0.55)).toBe(false);
    expect(pf.findAround(h.w, h.h, a, b, 1, h.all, h.cost, 0.55)).toBe(true);
    const p = path(pf, h.w);
    expectValid(p, h);
    expect(p.some(([, y]) => y === 4)).toBe(true);
  });

  it('findAround never leaves the bounds, even when the only way round lies outside them', () => {
    const g = costs([
      '.......',
      '...#...',
      '...#...',
      '...#...',
      '.......',
    ]);
    const pf = new CostPathfinder();
    const s = g.cell(1, 2), t = g.cell(5, 2);
    expect(pf.findAround(g.w, g.h, s, t, 0, { x0: 1, y0: 1, x1: 5, y1: 3 }, g.cost, 0.55)).toBe(false);
    expect(pf.findAround(g.w, g.h, s, t, 0, { x0: 1, y0: 1, x1: 5, y1: 4 }, g.cost, 0.55)).toBe(true);
    const p = path(pf, g.w);
    expectValid(p, g);
    expect(p.every(([x, y]) => x >= 1 && x <= 5 && y >= 1 && y <= 4)).toBe(true);
    // Bounds larger than the grid act as the whole grid
    expect(pf.findAround(g.w, g.h, s, t, 0, { x0: -5, y0: -5, x1: 99, y1: 99 }, g.cost, 0.55)).toBe(true);
  });

  it('on a large random grid: the cheapest path when pull is at most the cheapest cost, a valid one otherwise', () => {
    const w = 40, h = 40, n = w * h;
    let seed = 12345;
    const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296;
    const cost = new Float32Array(n);
    for (let i = 0; i < n; i++) cost[i] = next() < 0.2 ? 0 : 0.5 + next() * 4;
    const start = 1 * w + 1, goal = 38 * w + 38;
    cost[start] = cost[goal] = 1;
    const g = { w, h, cost, cell: (x: number, y: number) => y * w + x, all: { x0: 0, y0: 0, x1: w - 1, y1: h - 1 } };
    // Exact cheapest cost by Dijkstra (linear scan) under the same step rules
    const dist = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
    dist[start] = 0;
    for (;;) {
      let c = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (c < 0 || dist[i] < dist[c])) c = i;
      if (c < 0) break;
      done[c] = 1;
      const cx = c % w, cy = (c / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nc = ny * w + nx;
        if (cost[nc] === 0 || (dx && dy && (cost[cy * w + nx] === 0 || cost[ny * w + cx] === 0))) continue;
        const d = dist[c] + cost[nc] * (dx && dy ? Math.SQRT2 : 1);
        if (d < dist[nc]) dist[nc] = d;
      }
    }
    expect(dist[goal]).toBeLessThan(Infinity);
    const pathCost = (p: [number, number][]) => {
      let sum = 0;
      for (let k = 0; k + 1 < p.length; k++) {
        const [x, y] = p[k], [px, py] = p[k + 1];
        sum += cost[y * w + x] * (x !== px && y !== py ? Math.SQRT2 : 1);
      }
      return sum;
    };
    const pf = new CostPathfinder();
    expect(pf.find(w, h, start, goal, g.all, cost, 0.5)).toBe(true);
    const best = path(pf, w);
    expectValid(best, g);
    expect(pathCost(best)).toBeCloseTo(dist[goal], 9);
    expect(pf.find(w, h, start, goal, g.all, cost, 10)).toBe(true);
    const fast = path(pf, w);
    expectValid(fast, g);
    expect(fast[0]).toEqual([38, 38]);
    expect(fast[fast.length - 1]).toEqual([1, 1]);
    expect(pathCost(fast)).toBeGreaterThanOrEqual(dist[goal] - 1e-9);
  });

  it('gives the same path every time, also when reused across grid sizes', () => {
    const g = costs([
      '..:..~..',
      '.~~:#~..',
      '..:..~:.',
      '.#..~...',
    ]);
    const pf = new CostPathfinder();
    expect(pf.find(g.w, g.h, g.cell(0, 0), g.cell(7, 3), g.all, g.cost, 0.55)).toBe(true);
    const first = path(pf, g.w);
    pf.find(3, 3, 0, 8, { x0: 0, y0: 0, x1: 2, y1: 2 }, new Float32Array(9).fill(1), 0.55);
    expect(pf.find(g.w, g.h, g.cell(0, 0), g.cell(7, 3), g.all, g.cost, 0.55)).toBe(true);
    expect(path(pf, g.w)).toEqual(first);
  });
});

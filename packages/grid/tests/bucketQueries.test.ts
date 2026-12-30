import { describe, expect, it } from 'vitest';
import { RNG } from '@pocketrts/determinism';
import { BucketGrid, BucketRows } from '../src/index.js';

function collect(grid: BucketGrid, x: number, y: number, range: number): number[] {
  const result: number[] = [];
  grid.forEachNear(x, y, range, i => void result.push(i));
  return result;
}

function scan(grid: BucketGrid, rows: BucketRows, group: number[], skip: number, bound?: number): number[] {
  const result: number[] = [], ends = grid.groupEnd;
  let k = 0, check = 0;
  while (rows.next(bound, k)) {
    for (k = rows.start; k < rows.end; k++) {
      const i = grid.items[k];
      if (k >= check) {
        check = ends ? ends[k] : k + 1;
        if (group[i] === skip) {
          k = check - 1;
          continue;
        }
      }
      result.push(i);
    }
  }
  return result;
}

describe('bucket groups', () => {
  it('jumps across cells and row ends but starts each clipped row at its own offset', () => {
    const g = new BucketGrid(4, 3, 10, 7), rows = new BucketRows(g);
    const group = [2, -1, -1, -1, -1, 2, 2];
    g.build(7, [11, 21, 31, 1, 11, 21, 31], [1, 1, 1, 11, 11, 11, 11], group);
    g.indexGroups(i => group[i]);
    expect(g.groupEnd![1]).toBe(5);
    rows.reset(20, 10, 9);
    expect(scan(g, rows, group, -1)).toEqual([0, 5]);

    group[4] = 2;
    g.invalidateGroups();
    expect(g.groupEnd).toBeUndefined();
    rows.reset(20, 10, 9);
    expect(scan(g, rows, group, -1)).toEqual([0, 4, 5]);
    g.indexGroups(i => group[i]);
    rows.reset(20, 10, 9);
    expect(scan(g, rows, group, -1)).toEqual([0, 4, 5]);
    expect(() => g.indexGroups(() => { throw new Error('missing key'); })).toThrow('missing key');
    expect(g.groupEnd).toBeUndefined();
  });

  it('invalidates on build, including empty builds and reused slots above the live capacity', () => {
    const g = new BucketGrid(2, 1, 10, 2), rows = new BucketRows(g);
    const group = [0, 0, 0, 1];
    for (const x of [1, 11]) {
      g.build(4, [5, 0, 0, x], [1, 1, 1, 1], [1, 0, 0, 1]);
      expect(g.groupEnd).toBeUndefined();
      g.indexGroups(i => group[i]);
      rows.reset(5, 5);
      expect(scan(g, rows, group, 0)).toEqual(group[3] ? [3] : []);
      g.build(0, [], [], []);
      expect(g.groupEnd).toBeUndefined();
      g.indexGroups(i => group[i]);
      rows.reset(5, 5);
      expect(rows.next()).toBe(false);
      group[3] = 0;
    }
  });

  it('rejects more live entities than the item buffer can hold and recovers on the next build', () => {
    const g = new BucketGrid(1, 1, 1, 0);
    expect(() => g.build(1, [0], [0], [1])).toThrow(RangeError);
    g.build(1, [0], [0], [0]);
    g.indexGroups(() => 1);
    expect(collect(g, 0, 0, Infinity)).toEqual([]);
  });

  it('represents exclusive ends beyond 16 bits', () => {
    const n = 65537, g = new BucketGrid(1, 1, 1, n), rows = new BucketRows(g);
    const zero = new Uint8Array(n), group = Array<number>(n).fill(0);
    group[n - 1] = 1;
    g.build(n, zero, zero, new Uint8Array(n).fill(1));
    g.indexGroups(i => group[i]);
    expect(g.groupEnd![0]).toBe(n - 1);
    rows.reset(0, 0);
    expect(scan(g, rows, group, 0)).toEqual([n - 1]);
  });
});

describe('bucket bounds', () => {
  it('covers repeated pushes, exact tangency, growth and extra reach, then forgets them on rebuild', () => {
    const g = new BucketGrid(10, 1, 10, 3);
    g.build(3, [5, 60, 99], [5, 5, 5], [1, 1, 1]);
    const query = () => collect(g, 5, 5, g.contactRange(2, 3));
    expect(query()).toEqual([0, 1, 2]);
    g.resetExtent(3);
    expect(query()).toEqual([0]);
    g.includeExtent(3, -20, 0);
    expect(query()).toEqual([0]);
    // A second push brings the centre to x=15 and the radius grows to 5.
    g.includeExtent(5, -45, 0);
    expect(g.maxDisplacement).toBe(45);
    expect(query()).toEqual([0, 1]);
    g.includeExtent(3, 0, 0);
    expect(query()).toEqual([0, 1]);
    g.build(3, [5, 15, 99], [5, 5, 5], [1, 1, 1]);
    expect(query()).toEqual([0, 1, 2]);
    expect(g.maxDisplacement).toBe(Infinity);
    g.resetExtent(5);
    expect(g.maxDisplacement).toBe(0);
    expect(query()).toEqual([0, 1]);
    g.includeExtent(3, NaN, 0);
    expect(query()).toEqual([0, 1, 2]);
  });

  it('falls back to unbounded searches for invalid motion or radii until reset', () => {
    const g = new BucketGrid(1, 1, 10, 1);
    g.build(1, [5], [5], [1]);
    for (const value of [NaN, Infinity, -Infinity]) {
      g.resetExtent(1);
      g.includeExtent(1, -3, value);
      g.includeExtent(1, 0, 0);
      expect(g.maxDisplacement).toBe(Infinity);
      expect(g.contactRange(2)).toBe(Infinity);
    }
    for (const radius of [NaN, -1, Infinity]) {
      g.resetExtent(1);
      g.includeExtent(radius, -2, -5);
      expect(g.maxDisplacement).toBe(5);
      expect(g.contactRange(2)).toBe(Infinity);
    }
  });

  it('keeps a far edge rounded up by division in the final cell on both axes', () => {
    // 1.7 is below 17 * 0.1, but 1.7 / 0.1 rounds to 17.
    for (const [width, height] of [[32, 17], [1, 17], [17, 32], [17, 1]]) {
      const g = new BucketGrid(width, height, 0.1, 3), rows = new BucketRows(g);
      const x = width === 17 ? 1.7 : 0, y = height === 17 ? 1.7 : 0;
      g.build(3, [0, x, 0], [0, y, 0], [1, 1, 1]);
      expect(g.cellAt(x, y)).toBe(width === 17 ? 16 : 16 * width);
      expect(g.start[width * height]).toBe(3);
      expect(collect(g, 0, 0, 0)).toEqual([0, 2]);
      expect(collect(g, x, y, 0)).toEqual([1]);
      rows.reset(x, y, 0);
      expect(scan(g, rows, [], -1)).toEqual([1]);
      rows.reset(x, y);
      expect(scan(g, rows, [], -1, 0)).toEqual([1]);
    }
  });

  it('clips both axes without revisiting rows or widening after a looser bound', () => {
    const g = new BucketGrid(7, 7, 10, 49), rows = new BucketRows(g);
    const cells = Array.from({ length: 49 }, (_, i) => i);
    g.build(49, cells.map(i => i % 7 * 10), cells.map(i => Math.floor(i / 7) * 10), cells.map(() => 1));
    rows.reset(35, 35, 2 ** 40);
    const segments = [];
    for (const bound of [undefined, 15, 5, Infinity, 1, 100]) {
      if (rows.next(bound)) segments.push([rows.firstCell, rows.start, rows.end]);
    }
    expect(segments).toEqual([[0, 0, 7], [8, 8, 13], [16, 16, 19], [23, 23, 26]]);
    rows.reset(35, 35, NaN);
    expect(scan(g, rows, [], -1)).toEqual(cells);
  });

  it('allows rounding in a tangency calculation that would omit the next cell', () => {
    const g = new BucketGrid(2, 1, 1, 1);
    g.build(1, [1], [0], [1]);
    g.resetExtent(0.7);
    // (0.2 + 0.7) + 0.1 rounds below the boundary at x = 1.
    expect(collect(g, 0, 0, g.contactRange(0.2, 0.1))).toEqual([0]);
  });

  it('keeps ties on later rows and the full initial square without a usable bound', () => {
    const g = new BucketGrid(5, 5, 10, 5), rows = new BucketRows(g);
    g.build(5, [20, 20, 30, 40, 20], [30, 10, 20, 20, 40], [1, 1, 1, 1, 1]);
    for (const bound of [undefined, Infinity, NaN, -1, 2 ** 40]) {
      rows.reset(20, 20, 20);
      expect(scan(g, rows, [], -1, bound)).toEqual([1, 2, 3, 0, 4]);
    }
    rows.reset(20, 20);
    expect(rows.next()).toBe(true);
    expect(g.items[rows.start]).toBe(1);
    expect(scan(g, rows, [], -1, 10)).toEqual([2, 0]);
    rows.reset(30, 20);
    expect(scan(g, rows, [], -1, 0)).toEqual([2]);
  });

  it('matches unpruned order, nearest ties and moving contacts across seeded rebuilds', () => {
    const rng = new RNG(67);
    for (const n of [1, 17, 197]) {
      const g = new BucketGrid(11, 8, 7.5, n), rows = new BucketRows(g);
      const sample = (max: number) => Array.from({ length: n }, () => rng.int(0, max));
      for (let step = 0; step < 100; step++) {
        const x = sample(82), y = sample(59), group = sample(2), r = sample(4), alive = sample(3);
        const ox = rng.int(0, 82), oy = rng.int(0, 59), range = rng.int(0, 80);
        g.build(n, x, y, alive);
        g.indexGroups(i => group[i]);
        rows.reset(ox, oy, range);
        expect(scan(g, rows, group, 1)).toEqual(collect(g, ox, oy, range).filter(i => group[i] !== 1));

        g.resetExtent(Math.max(...r));
        const bx = x.slice(), by = y.slice();
        for (let j = 0; j < n; j++) {
          const i = rng.int(0, n - 1);
          x[i] += rng.int(-8, 8);
          y[i] += rng.int(-8, 8);
          g.includeExtent(r[i], x[i] - bx[i], y[i] - by[i]);
        }
        const full = collect(g, ox, oy, 100);
        const distance = (i: number) => Math.sqrt((x[i] - ox) ** 2 + (y[i] - oy) ** 2);
        const hit = (i: number) => distance(i) <= 2 + r[i] + 1;
        rows.reset(ox, oy, g.contactRange(2, 1));
        expect(scan(g, rows, group, -1).filter(hit)).toEqual(full.filter(hit));

        const nearest = Math.min(...full.map(distance));
        let best = Infinity;
        const visited: number[] = [];
        rows.reset(ox, oy);
        while (rows.next(best + g.maxDisplacement)) {
          for (let k = rows.start; k < rows.end; k++) {
            const i = g.items[k];
            best = Math.min(best, distance(i));
            visited.push(i);
          }
        }
        expect(visited.filter(i => distance(i) === best)).toEqual(full.filter(i => distance(i) === nearest));
      }
    }
  });
});

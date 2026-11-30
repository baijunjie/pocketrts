import { describe, expect, it } from 'vitest';
import { chainLinks, chainOutSides, cornerFree, DIRX, DIRY, inPolygon, polygonDist, ringChain, stepCells } from '../src/index.js';

describe('inPolygon / polygonDist', () => {
  const square = [0, 0, 10, 0, 10, 10, 0, 10];
  const notch = [0, 0, 10, 0, 10, 10, 5, 4, 0, 10];

  it('inside and outside, convex and concave', () => {
    expect(inPolygon(square, 5, 5)).toBe(true);
    expect(inPolygon(square, 11, 5)).toBe(false);
    expect(inPolygon(square, -1, -1)).toBe(false);
    expect(inPolygon(notch, 5, 2)).toBe(true);
    expect(inPolygon(notch, 5, 8)).toBe(false);
  });

  it('distance to the outline from inside, outside and past a corner', () => {
    expect(polygonDist(square, 5, 5)).toBe(5);
    expect(polygonDist(square, 5, 2)).toBe(2);
    expect(polygonDist(square, 13, 5)).toBe(3);
    expect(polygonDist(square, 13, 14)).toBe(5);
    expect(polygonDist(square, 10, 0)).toBe(0);
  });
});

/** Cells reachable from the border (8-connected, no corner cutting) */
function floodOutside(w: number, h: number, blocked: (c: number) => boolean): Uint8Array {
  const seen = new Uint8Array(w * h);
  const stack: number[] = [];
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) stack.push(y * w + x);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) stack.push(y * w + x);
  for (const c of stack) seen[c] = 1;
  const block = Uint8Array.from({ length: w * h }, (_, c) => (blocked(c) ? 1 : 0));
  while (stack.length) {
    const c = stack.pop()!;
    const x = c % w, y = (c / w) | 0;
    for (let d = 0; d < 8; d++) {
      const nx = x + DIRX[d], ny = y + DIRY[d];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (seen[n] || block[n]) continue;
      if (d & 1 && !cornerFree(block, w, c, n)) continue;
      seen[n] = 1;
      stack.push(n);
    }
  }
  return seen;
}

describe('stepCells / ringChain', () => {
  it('every step between two points is 8-connected: straight, diagonal, straight', () => {
    const cells = stepCells(0, 0, 5, 2);
    expect(cells).toEqual([[1, 0], [2, 1], [3, 2], [4, 2], [5, 2]]);
    expect(stepCells(3, 3, 3, 3)).toEqual([]);
    expect(stepCells(0, 0, -2, -2)).toEqual([[-1, -1], [-2, -2]]);
  });

  it('a closed chain joins up, has no repeats and no extra corner cells', () => {
    const chain = ringChain([0, 0, 6, 0, 6, 6, 0, 6]);
    const n = chain.length / 2;
    const set = new Set<number>();
    for (let k = 0; k < n; k++) {
      const x = chain[k * 2], y = chain[k * 2 + 1], q = (k + 1) % n;
      set.add(y * 100 + x);
      expect(Math.max(Math.abs(chain[q * 2] - x), Math.abs(chain[q * 2 + 1] - y))).toBe(1);
    }
    expect(set.size).toBe(n);
    const diamond = ringChain([4, 0, 8, 4, 4, 8, 0, 4]);
    expect(diamond.length / 2).toBe(16);
  });

  it('a closed chain, even one with diagonal runs, seals its inside from the outside', () => {
    const W = 24;
    for (const marks of [[4, 4, 18, 4, 18, 18, 4, 18], [12, 2, 21, 11, 12, 20, 3, 11], [5, 3, 19, 6, 16, 19, 4, 15]]) {
      const chain = ringChain(marks);
      const wall = new Set<number>();
      for (let k = 0; k < chain.length; k += 2) wall.add(chain[k + 1] * W + chain[k]);
      const out = floodOutside(W, W, c => wall.has(c));
      expect(out[12 * W + 12], marks.join(',')).toBe(0);
      // Opening one cell lets the outside in
      const gap = chain[0] + chain[1] * W;
      wall.delete(gap);
      expect(floodOutside(W, W, c => wall.has(c))[12 * W + 12]).toBe(1);
    }
  });

  it('cuts loops formed by doubling back and keeps cells marked keep', () => {
    // The third waypoint doubles back over the first leg
    const loop = ringChain([0, 0, 8, 0, 4, 0, 4, 6]);
    const cells = new Set<string>();
    for (let k = 0; k < loop.length; k += 2) cells.add(`${loop[k]},${loop[k + 1]}`);
    expect(cells.size).toBe(loop.length / 2);
    const corner = ringChain([0, 0, 6, 0, 6, 6, 0, 6]);
    const kept = ringChain([0, 0, 6, 0, 6, 6, 0, 6], (x, y) => x === 0 && y === 0);
    expect(kept.length).toBeGreaterThanOrEqual(corner.length);
    expect(kept.slice(0, 2)).toEqual([0, 0]);
  });
});

describe('chainLinks / chainOutSides', () => {
  const grid = (rows: string[]) => (x: number, y: number): boolean => rows[y]?.[x] === '#';

  it('straight neighbours always join, diagonal ones only when neither cell between is part of a chain', () => {
    const g = grid(['#....', '.#...', '..###']);
    expect(chainLinks(g, 1, 1)).toBe((1 << 5) | (1 << 1));
    expect(chainLinks(g, 2, 2)).toBe((1 << 5) | (1 << 0));
    const l = grid(['##', '.#']);
    expect(chainLinks(l, 0, 0)).toBe(1 << 0);
    expect(chainLinks(l, 1, 1)).toBe(1 << 6);
  });

  it('marks which side of each joined segment faces outward', () => {
    // A horizontal wall segment joined east and west, outward pointing north (−y)
    const links = (1 << 0) | (1 << 4);
    // Direction 0 (east): side (−DIRY, DIRX) = (0, 1) faces south, so not outward; direction 4 (west): (0, −1) faces north
    expect(chainOutSides(links, 0, -1)).toBe(1 << 4);
    expect(chainOutSides(links, 0, 1)).toBe(1 << 0);
  });
});

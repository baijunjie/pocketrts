/**
 * Building blocks for the scenario maps: carving open ground out of solid rock along a route, rivers, walls with
 * gates, and scattered trees. Coordinates are in cells. No DOM here.
 */
import { RNG } from '@pocketrts/determinism';
import type { GridMap } from '@pocketrts/grid-demo/map';

export type Point = readonly [number, number];

/** A route's points for a turn: from `from`, `a` cells east, then `b` cells on, turned `deg` degrees to the left (north). */
export function bendRoute(from: Point, a: number, b: number, deg: number): Point[] {
  const corner: Point = [from[0] + a, from[1]];
  const t = (deg * Math.PI) / 180;
  return [from, corner, [corner[0] + Math.cos(t) * b, corner[1] - Math.sin(t) * b]];
}

/** Distance from point p to the segment from a to b. */
function segDist(px: number, py: number, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
  return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

/** Fill the whole map with wall (the outer ring is wall anyway). */
export function solid(m: GridMap): void {
  m.rect(0, 0, m.w - 1, m.h - 1, 'wall');
}

/**
 * Open every cell whose centre lies within `width / 2` cells of the polyline (a corridor `width` cells wide; with
 * `square`, the ends are cut square instead of rounded).
 */
export function carve(m: GridMap, line: readonly Point[], width: number, square = false): void {
  const r = width / 2;
  for (let y = 1; y < m.h - 1; y++) {
    for (let x = 1; x < m.w - 1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let d = Infinity;
      for (let k = 0; k + 1 < line.length; k++) d = Math.min(d, segDist(px, py, line[k], line[k + 1]));
      if (d > r) continue;
      if (square && !insideEnds(px, py, line)) continue;
      m.setCell(x, y, 'plain');
    }
  }
}

/** Whether p lies between the square-cut ends of the polyline (not beyond its first or last point along it). */
function insideEnds(px: number, py: number, line: readonly Point[]): boolean {
  const [a, b] = [line[0], line[1]];
  const [c, d] = [line[line.length - 2], line[line.length - 1]];
  return (px - a[0]) * (b[0] - a[0]) + (py - a[1]) * (b[1] - a[1]) >= 0 && (px - d[0]) * (c[0] - d[0]) + (py - d[1]) * (c[1] - d[1]) >= 0;
}

/** A wall `thick` cells thick along the polyline, closed except where it leaves the map. */
export function wallLine(m: GridMap, line: readonly Point[], thick: number): void {
  const r = thick / 2;
  for (let y = 1; y < m.h - 1; y++) {
    for (let x = 1; x < m.w - 1; x++) {
      let d = Infinity;
      for (let k = 0; k + 1 < line.length; k++) d = Math.min(d, segDist(x + 0.5, y + 0.5, line[k], line[k + 1]));
      if (d <= r) m.setCell(x, y, 'wall');
    }
  }
}

/**
 * A wall from north to south across the whole map, columns x0 to x1, with openings (each the rows y0 to y1). Used for
 * town walls, gates and (with the openings as bridges) rivers. With `from` and `to` it spans those rows only.
 */
export function crossWall(m: GridMap, x0: number, x1: number, openings: readonly (readonly [number, number])[], from = 1, to = m.h - 2): void {
  m.rect(x0, from, x1, to, 'wall');
  for (const [y0, y1] of openings) m.rect(x0, y0, x1, y1, 'plain');
}

/**
 * Trees: single wall cells at `density` of the cells of the rectangle, none next to another (straight or diagonally),
 * so the forest stays porous.
 */
export function forest(m: GridMap, x0: number, y0: number, x1: number, y1: number, density: number, seed: number): void {
  const rng = new RNG(seed);
  const want = Math.round((x1 - x0 + 1) * (y1 - y0 + 1) * density);
  for (let k = 0, tries = 0; k < want && tries < want * 20; tries++) {
    const x = rng.int(x0, x1), y = rng.int(y0, y1);
    let near = false;
    for (let dy = -1; dy <= 1 && !near; dy++) for (let dx = -1; dx <= 1; dx++) if (m.block[(y + dy) * m.w + x + dx]) near = true;
    if (near) continue;
    m.setCell(x, y, 'wall');
    k++;
  }
}

/** Boulders: `count` discs of radius 0 to `maxR` cells inside the rectangle. */
export function boulders(m: GridMap, x0: number, y0: number, x1: number, y1: number, count: number, maxR: number, seed: number): void {
  const rng = new RNG(seed);
  for (let k = 0; k < count; k++) m.disc(rng.int(x0, x1), rng.int(y0, y1), rng.int(0, maxR), 'wall');
}

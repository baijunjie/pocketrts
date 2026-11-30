/**
 * 8-connected cell chains, such as walls and fences: consecutive cells always touch straight or diagonally. With the
 * no-corner-cutting rule (`cornerFree`), a one-cell-wide closed chain separates its inside from its outside.
 */
import { DIRX, DIRY } from './dirs.js';

/**
 * The cells from (ax, ay) to (bx, by), excluding the start and including the end: half of the straight part, then the
 * diagonal part, then the other half of the straight part, every step 8-connected. The straight part runs along the
 * axis with the larger difference.
 */
export function stepCells(ax: number, ay: number, bx: number, by: number): [number, number][] {
  const out: [number, number][] = [];
  const dx = bx - ax, dy = by - ay, adx = Math.abs(dx), ady = Math.abs(dy);
  const sx = Math.sign(dx), sy = Math.sign(dy);
  const diag = Math.min(adx, ady), straight = Math.max(adx, ady) - diag;
  const hx = adx > ady ? sx : 0, hy = adx > ady ? 0 : sy;
  const first = straight >> 1;
  let x = ax, y = ay;
  const go = (mx: number, my: number, n: number): void => {
    for (let k = 0; k < n; k++) {
      x += mx;
      y += my;
      out.push([x, y]);
    }
  };
  go(hx, hy, first);
  go(sx, sy, diag);
  go(hx, hy, straight - first);
  return out;
}

const key = (x: number, y: number): number => (y << 16) | (x & 0xffff);

/**
 * A closed chain through waypoints (cell coordinates, x and y alternating, the last joining back to the first), as a
 * flat list of cells (x, y alternating, the first cell not repeated at the end). Small loops formed by doubling back
 * are cut out, and a corner cell whose neighbours already touch is dropped, so diagonal runs are clean single lines.
 * Cells are limited to coordinates in [0, 65535].
 * @param keep Cells that must not be dropped at corners (for example gates and the cells next to them).
 */
export function ringChain(marks: readonly number[], keep: (x: number, y: number) => boolean = () => false): number[] {
  const n = marks.length >> 1;
  let cells: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const ax = marks[k * 2], ay = marks[k * 2 + 1];
    const b = (k + 1) % n;
    if (k === 0) cells.push([ax, ay]);
    for (const c of stepCells(ax, ay, marks[b * 2], marks[b * 2 + 1])) cells.push(c);
  }
  if (cells.length > 1 && cells[cells.length - 1][0] === cells[0][0] && cells[cells.length - 1][1] === cells[0][1]) cells.pop();
  // Cut loops: when a cell comes up a second time, drop everything between its two visits
  const seen = new Map<number, number>();
  const out: [number, number][] = [];
  for (const c of cells) {
    const kk = key(c[0], c[1]);
    const at = seen.get(kk);
    if (at !== undefined) {
      for (let j = at + 1; j < out.length; j++) seen.delete(key(out[j][0], out[j][1]));
      out.length = at + 1;
      continue;
    }
    seen.set(kk, out.length);
    out.push(c);
  }
  cells = out;
  for (let changed = true; changed && cells.length > 4;) {
    changed = false;
    for (let k = 0; k < cells.length && cells.length > 4; k++) {
      const p = cells[(k + cells.length - 1) % cells.length], c = cells[k], q = cells[(k + 1) % cells.length];
      if (keep(c[0], c[1])) continue;
      if (Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1])) <= 1) {
        cells.splice(k, 1);
        k--;
        changed = true;
      }
    }
  }
  return cells.flat();
}

/**
 * Which of the eight neighbours of chain cell (x, y) it joins up with, as a bit mask (bit d = direction DIRX[d],
 * DIRY[d]). Straight neighbours always join; a diagonal neighbour joins only when neither cell between them is part
 * of a chain (otherwise the chain already turns through that cell, and a diagonal join would draw a second edge).
 * @param linked Whether a cell is part of a chain (wall, gate, tower, …).
 */
export function chainLinks(linked: (x: number, y: number) => boolean, x: number, y: number): number {
  let mask = 0;
  for (let d = 0; d < 8; d++) {
    const nx = x + DIRX[d], ny = y + DIRY[d];
    if (!linked(nx, ny)) continue;
    if (d & 1 && (linked(nx, y) || linked(x, ny))) continue;
    mask |= 1 << d;
  }
  return mask;
}

/**
 * For each joined direction in `links`, which side of that segment faces outward: bit d set means the side
 * (−DIRY[d], DIRX[d]) faces along (ox, oy), cleared means the opposite side does.
 * @param ox, oy A vector pointing outward at this cell (for example from the enclosure's centre to the cell).
 */
export function chainOutSides(links: number, ox: number, oy: number): number {
  let out = 0;
  for (let d = 0; d < 8; d++) if (links & (1 << d) && -DIRY[d] * ox + DIRX[d] * oy > 0) out |= 1 << d;
  return out;
}

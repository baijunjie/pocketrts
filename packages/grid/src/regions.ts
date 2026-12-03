/**
 * 4-connected regions of passable cells: which cells can reach each other moving only straight, and which region is
 * the largest (the main landmass of a generated map, say). What counts as passable is the caller's.
 */
import { DIRX, DIRY } from './dirs.js';

/** The result of `gridRegions`. */
export interface GridRegions {
  /** Per cell, its region number (0, 1, … in row-major order of each region's first cell), or -1 when impassable. */
  readonly region: Int32Array;
  /** Cells in each region, indexed by region number. */
  readonly sizes: number[];
  /** The region with the most cells, the lowest-numbered one on a tie; -1 when no cell is passable. */
  readonly largest: number;
}

/** Label the 4-connected regions of the cells of a `w` × `h` grid that `passable` accepts. */
export function gridRegions(w: number, h: number, passable: (cell: number) => boolean): GridRegions {
  const n = w * h;
  const region = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  const sizes: number[] = [];
  let largest = -1, largestSize = 0;
  for (let s = 0; s < n; s++) {
    if (region[s] >= 0 || !passable(s)) continue;
    const label = sizes.length;
    let head = 0, tail = 0;
    queue[tail++] = s;
    region[s] = label;
    while (head < tail) {
      const c = queue[head++], x = c % w, y = (c / w) | 0;
      for (let d = 0; d < 8; d += 2) {
        const nx = x + DIRX[d], ny = y + DIRY[d];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const j = ny * w + nx;
        if (region[j] < 0 && passable(j)) {
          region[j] = label;
          queue[tail++] = j;
        }
      }
    }
    sizes.push(tail);
    if (tail > largestSize) {
      largestSize = tail;
      largest = label;
    }
  }
  return { region, sizes, largest };
}

/**
 * A* over per-cell float costs on an 8-connected grid, inside a rectangular search area: for laying out roads, rails or
 * rivers on a generated map, where terrain makes some cells dearer than others and the route should follow the cheap
 * ones. It has no length limit, and its estimate is scaled by `pull`: at or below the cheapest cost the path is
 * optimal, above it the search runs faster and prefers heading straight for the goal over detours.
 *
 * One instance owns its search buffers and reuses them across calls; it is not re-entrant. Ties are broken by heap
 * order, so the same inputs always give the same path.
 */
import { dmath } from '@pocketrts/determinism';
import { DIRX, DIRY } from './dirs.js';

/** A rectangle of cells, corners included. */
export interface CellArea {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

const SQRT2 = Math.SQRT2;

export class CostPathfinder {
  /** The last path found, goal first, start last (`length` cells). Valid until the next search. */
  path = new Int32Array(0);
  /** Cells in `path`; 0 after a failed search. */
  length = 0;

  private cells = 0;
  private gen = 0;
  private stamp = new Int32Array(0);
  private closed = new Int32Array(0);
  private gScore = new Float64Array(0);
  private parent = new Int32Array(0);
  private heapF = new Float64Array(64);
  private heapC = new Int32Array(64);

  /**
   * Find a path from cell `start` to cell `goal` on a `w` × `h` grid, stepping only onto cells inside `area` (clamped
   * to the grid). Entering a cell costs `cost[cell]`, times √2 on a diagonal step; a cost of 0 means the cell cannot be
   * entered, and a diagonal step is refused when either orthogonal cell beside it costs 0. The estimate is the
   * Euclidean distance to the goal times `pull`; the path is the cheapest when `pull` is at most the cheapest cost in
   * `area`. Returns whether the goal was reached; the path is then in `path` / `length`. The start cell's own cost is
   * not checked.
   */
  find(w: number, h: number, start: number, goal: number, area: CellArea, cost: ArrayLike<number>, pull: number): boolean {
    const n = w * h;
    if (n !== this.cells) {
      this.cells = n;
      this.stamp = new Int32Array(n);
      this.closed = new Int32Array(n);
      this.gScore = new Float64Array(n);
      this.parent = new Int32Array(n);
      this.gen = 0;
    }
    if (++this.gen === 0x7fffffff) {
      this.stamp.fill(0);
      this.closed.fill(0);
      this.gen = 1;
    }
    this.length = 0;
    const { stamp, closed, gScore, parent, gen } = this;
    const lx = Math.max(0, area.x0), ly = Math.max(0, area.y0);
    const hx = Math.min(w - 1, area.x1), hy = Math.min(h - 1, area.y1);
    const gx = goal % w, gy = (goal / w) | 0;
    let hs = 0, found = false;
    stamp[start] = gen;
    gScore[start] = 0;
    parent[start] = -1;
    this.heapF[0] = 0;
    this.heapC[hs++] = start;
    while (hs > 0) {
      // Re-read on every pop: growHeap replaces the arrays
      const { heapF, heapC } = this;
      const c = heapC[0];
      hs--;
      if (hs > 0) {
        const lf = heapF[hs], lc = heapC[hs];
        let k = 0;
        for (;;) {
          let l = 2 * k + 1;
          if (l >= hs) break;
          if (l + 1 < hs && heapF[l + 1] < heapF[l]) l++;
          if (heapF[l] >= lf) break;
          heapF[k] = heapF[l];
          heapC[k] = heapC[l];
          k = l;
        }
        heapF[k] = lf;
        heapC[k] = lc;
      }
      if (closed[c] === gen) continue;
      closed[c] = gen;
      if (c === goal) {
        found = true;
        break;
      }
      const cx = c % w, cy = (c / w) | 0, gc = gScore[c];
      for (let d = 0; d < 8; d++) {
        const nx = cx + DIRX[d], ny = cy + DIRY[d];
        if (nx < lx || ny < ly || nx > hx || ny > hy) continue;
        const nc = ny * w + nx;
        if (closed[nc] === gen) continue;
        const rc = cost[nc];
        if (rc === 0) continue;
        if ((d & 1) && (cost[cy * w + nx] === 0 || cost[ny * w + cx] === 0)) continue;
        const ng = gc + (d & 1 ? rc * SQRT2 : rc);
        if (stamp[nc] === gen && gScore[nc] <= ng) continue;
        stamp[nc] = gen;
        gScore[nc] = ng;
        parent[nc] = c;
        if (hs === this.heapF.length) this.growHeap();
        this.siftUp(hs++, ng + dmath.hypot(nx - gx, ny - gy) * pull, nc);
      }
    }
    if (!found) return false;
    let len = 0;
    for (let c = goal; c !== -1; c = parent[c]) len++;
    if (this.path.length < len) this.path = new Int32Array(len);
    len = 0;
    for (let c = goal; c !== -1; c = parent[c]) this.path[len++] = c;
    this.length = len;
    return true;
  }

  /**
   * `find` within the bounding box of `start` and `goal` widened by `margin` cells on every side and clamped to
   * `bounds`, which keeps long maps cheap; when that fails, `find` again within all of `bounds`.
   */
  findAround(
    w: number, h: number, start: number, goal: number, margin: number, bounds: CellArea, cost: ArrayLike<number>,
    pull: number,
  ): boolean {
    const ax = start % w, ay = (start / w) | 0, bx = goal % w, by = (goal / w) | 0;
    const all: CellArea = {
      x0: Math.max(0, bounds.x0), y0: Math.max(0, bounds.y0), x1: Math.min(w - 1, bounds.x1), y1: Math.min(h - 1, bounds.y1),
    };
    const near: CellArea = {
      x0: Math.max(all.x0, Math.min(ax, bx) - margin), y0: Math.max(all.y0, Math.min(ay, by) - margin),
      x1: Math.min(all.x1, Math.max(ax, bx) + margin), y1: Math.min(all.y1, Math.max(ay, by) + margin),
    };
    if (this.find(w, h, start, goal, near, cost, pull)) return true;
    const whole = near.x0 === all.x0 && near.y0 === all.y0 && near.x1 === all.x1 && near.y1 === all.y1;
    return !whole && this.find(w, h, start, goal, all, cost, pull);
  }

  private siftUp(k: number, f: number, c: number): void {
    const { heapF, heapC } = this;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heapF[p] <= f) break;
      heapF[k] = heapF[p];
      heapC[k] = heapC[p];
      k = p;
    }
    heapF[k] = f;
    heapC[k] = c;
  }

  private growHeap(): void {
    const f = new Float64Array(this.heapF.length * 2), c = new Int32Array(this.heapC.length * 2);
    f.set(this.heapF);
    c.set(this.heapC);
    this.heapF = f;
    this.heapC = c;
  }
}

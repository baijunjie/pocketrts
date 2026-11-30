/**
 * Short-range A* on an 8-connected grid with a path-length limit, for steering around small obstacles where a whole
 * flow field per goal would be wasteful (a chaser whose target cell changes every few steps, say).
 *
 * One instance owns its search buffers and reuses them across calls; it is not re-entrant. Ties are broken by heap
 * order, so the same inputs always give the same path.
 */
import { DIRX, DIRY } from './dirs.js';

/** Step rules for `LocalPathfinder.find`. */
export interface LocalStepRules {
  /** Non-zero = the cell cannot be entered. */
  readonly block: ArrayLike<number>;
  /** Whether a unit may step straight from `a` to the adjacent passable cell `b`. */
  canStep(a: number, b: number): boolean;
  /** Whether a unit may step diagonally from `a` to `b`. */
  canStepDiag(a: number, b: number): boolean;
}

const SQRT2 = Math.SQRT2;

export class LocalPathfinder {
  /**
   * The last path found, goal first, start last (`length` cells, truncated to `maxNodes + 1` cells when longer).
   * Valid until the next `find`.
   */
  readonly path: Int32Array;
  /** Cells in `path`; 0 after a failed search. */
  length = 0;

  private readonly heapF: Float64Array;
  private readonly heapC: Int32Array;
  private cells = 0;
  private gen = 0;
  private stamp = new Int32Array(0);
  private gScore = new Float64Array(0);
  private parent = new Int32Array(0);
  private closed = new Int32Array(0);

  /** @param maxNodes Most cells a search expands before giving up (a safeguard beyond the length limit). Default 1200. */
  constructor(readonly maxNodes = 1200) {
    this.heapF = new Float64Array(maxNodes * 8 + 1);
    this.heapC = new Int32Array(maxNodes * 8 + 1);
    this.path = new Int32Array(maxNodes + 1);
  }

  /**
   * Find a path from cell `start` to cell `goal` on a `w` × `h` grid whose length (straight steps 1, diagonal √2)
   * stays within `limit` cells, using the octile distance as the estimate. Returns whether one was found; the path is
   * then in `path` / `length`. A blocked goal is never reached.
   */
  find(w: number, h: number, start: number, goal: number, limit: number, rules: LocalStepRules): boolean {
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
    const { heapF, heapC, stamp, closed, gScore, parent, gen } = this;
    const blk = rules.block;
    if (blk[goal]) return false;
    const gx = goal % w, gy = (goal / w) | 0;
    let hs = 0, expanded = 0, found = false;
    stamp[start] = gen;
    gScore[start] = 0;
    parent[start] = -1;
    heapF[0] = 0;
    heapC[hs++] = start;
    while (hs > 0) {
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
      if (++expanded > this.maxNodes) break;
      const cx = c % w, cy = (c / w) | 0, gc = gScore[c];
      for (let dir = 0; dir < 8; dir++) {
        const nx = cx + DIRX[dir], ny = cy + DIRY[dir];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const nc = ny * w + nx;
        if (closed[nc] === gen || blk[nc]) continue;
        let ng: number;
        if (dir & 1) {
          if (!rules.canStepDiag(c, nc)) continue;
          ng = gc + SQRT2;
        } else {
          if (!rules.canStep(c, nc)) continue;
          ng = gc + 1;
        }
        if (stamp[nc] === gen && gScore[nc] <= ng) continue;
        const hx = Math.abs(nx - gx), hy = Math.abs(ny - gy);
        const nf = ng + (hx > hy ? hx - hy + hy * SQRT2 : hy - hx + hx * SQRT2);
        if (nf > limit || hs >= heapF.length) continue;
        stamp[nc] = gen;
        gScore[nc] = ng;
        parent[nc] = c;
        let k = hs++;
        while (k > 0) {
          const p = (k - 1) >> 1;
          if (heapF[p] <= nf) break;
          heapF[k] = heapF[p];
          heapC[k] = heapC[p];
          k = p;
        }
        heapF[k] = nf;
        heapC[k] = nc;
      }
    }
    if (!found) return false;
    let len = 0;
    for (let c = goal; c !== -1 && len < this.path.length; c = parent[c]) this.path[len++] = c;
    this.length = len;
    return true;
  }
}

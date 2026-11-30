/**
 * A uniform bucket grid for neighbour queries, rebuilt from scratch every step by a counting sort: the indices of the
 * entities in cell `c` are `items[start[c]]` up to (not including) `items[start[c + 1]]`, in increasing index order.
 * Because cells are row-major, one row segment from column x0 to x1 is the single run `start[row + x0]` to
 * `start[row + x1 + 1]`.
 */
export class BucketGrid {
  /** Run starts per cell, plus the total at the end (`gw * gh + 1` entries). */
  readonly start: Int32Array;
  /** Scratch space for `build` (per-cell counts); its contents afterwards are unspecified. */
  readonly count: Int32Array;
  /** Entity indices grouped by cell. */
  readonly items: Int32Array;

  /**
   * @param gw, gh Size in cells; positions must fall inside (0 ≤ x < gw·cellSize, same for y).
   * @param capacity Largest entity count `build` is called with.
   */
  constructor(readonly gw: number, readonly gh: number, readonly cellSize: number, capacity: number) {
    this.start = new Int32Array(gw * gh + 1);
    this.count = new Int32Array(gw * gh);
    this.items = new Int32Array(capacity);
  }

  /** The cell holding world position (x, y). */
  cellAt(x: number, y: number): number {
    return ((y / this.cellSize) | 0) * this.gw + ((x / this.cellSize) | 0);
  }

  /** Re-sort entities 0 … n − 1 at (`x[i]`, `y[i]`), skipping those whose `alive[i]` is 0. */
  build(n: number, x: ArrayLike<number>, y: ArrayLike<number>, alive: ArrayLike<number>): void {
    const cs = this.start, cur = this.count, gw = this.gw, size = this.cellSize;
    cur.fill(0);
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      cur[((y[i] / size) | 0) * gw + ((x[i] / size) | 0)]++;
    }
    let acc = 0;
    const cells = cur.length;
    for (let c = 0; c < cells; c++) {
      cs[c] = acc;
      acc += cur[c];
      cur[c] = 0;
    }
    cs[cells] = acc;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const c = ((y[i] / size) | 0) * gw + ((x[i] / size) | 0);
      this.items[cs[c] + cur[c]++] = i;
    }
  }

  /**
   * Call `visit(i)` for every entity in the cells overlapping the square of half-size `range` around (x, y), clamped
   * to the grid, row by row; return `true` from `visit` to stop early. Entities are not filtered by distance.
   * Returns whether it was stopped.
   */
  forEachNear(x: number, y: number, range: number, visit: (i: number) => boolean | void): boolean {
    const gw = this.gw, gh = this.gh, size = this.cellSize, cs = this.start, items = this.items;
    let gx0 = ((x - range) / size) | 0, gx1 = ((x + range) / size) | 0;
    let gy0 = ((y - range) / size) | 0, gy1 = ((y + range) / size) | 0;
    if (gx0 < 0) gx0 = 0;
    if (gy0 < 0) gy0 = 0;
    if (gx1 >= gw) gx1 = gw - 1;
    if (gy1 >= gh) gy1 = gh - 1;
    for (let gy = gy0; gy <= gy1; gy++) {
      const row = gy * gw;
      for (let k = cs[row + gx0], k1 = cs[row + gx1 + 1]; k < k1; k++) if (visit(items[k])) return true;
    }
    return false;
  }
}

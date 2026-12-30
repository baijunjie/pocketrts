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
  #ends?: Int32Array;
  #indexed = false;
  #extent = Infinity;
  #move = Infinity;

  /**
   * @param gw, gh Size in cells; positions must fall inside (0 ≤ x < gw·cellSize, same for y).
   * @param capacity Largest number of live entities in one build.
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
    this.invalidateGroups();
    this.#extent = this.#move = Infinity;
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
    if (acc > this.items.length) throw new RangeError('Live entity count exceeds BucketGrid capacity');
    cs[cells] = acc;
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      const c = ((y[i] / size) | 0) * gw + ((x[i] / size) | 0);
      this.items[cs[c] + cur[c]++] = i;
    }
  }

  /**
   * Index consecutive equal numeric keys in item order. A run may span cells and rows.
   * Reindex or invalidate whenever a key changes. The callback runs once per indexed entity.
   */
  indexGroups(groupOf: (i: number) => number): void {
    this.invalidateGroups();
    const ends = this.#ends ??= new Int32Array(this.items.length);
    let next = NaN, end = this.start[this.count.length];
    for (let k = end - 1; k >= 0; k--) {
      const key = groupOf(this.items[k]);
      if (key !== next) end = k + 1;
      ends[k] = end;
      next = key;
    }
    this.#indexed = true;
  }

  /** Exclusive run ends by item offset. Borrow only until the next build, reindex or invalidation. */
  get groupEnd(): Int32Array | undefined {
    return this.#indexed ? this.#ends : undefined;
  }

  invalidateGroups(): void {
    this.#indexed = false;
  }

  /** Start tracking immediately after build with an upper bound on all indexed radii in world units. */
  resetExtent(maxRadius: number): void {
    this.#move = 0;
    this.#extent = maxRadius >= 0 ? maxRadius : Infinity;
  }

  /**
   * Report every move or radius change before querying again. Use the current radius and the total
   * displacement from the indexed position, including any earlier moves in this build.
   */
  includeExtent(radius: number, dx: number, dy: number): void {
    const move = Math.max(Math.abs(dx), Math.abs(dy));
    this.#move = move >= 0 ? Math.max(move, this.#move) : Infinity;
    const extent = radius + move;
    this.#extent = radius >= 0 && extent >= 0 ? Math.max(this.#extent, extent) : Infinity;
  }

  /** Largest absolute displacement along either axis since build, in world units. Infinity until resetExtent. */
  get maxDisplacement(): number {
    return this.#move;
  }

  /**
   * Square half-size in world units for contacts at the query body's current centre, including
   * extra surface separation (default zero). Until resetExtent, covers the whole grid.
   */
  contactRange(radius: number, extra = 0): number {
    return radius >= 0 && extra >= 0 ? (radius + this.#extent + extra) * ROUND_UP : Infinity;
  }

  /**
   * Call `visit(i)` for every entity in the cells overlapping the square of half-size `range` around (x, y), clamped
   * to the grid, row by row; return `true` from `visit` to stop early. Entities are not filtered by distance.
   * Returns whether it was stopped.
   */
  forEachNear(x: number, y: number, range: number, visit: (i: number) => boolean | void): boolean {
    const gw = this.gw, gh = this.gh, size = this.cellSize, cs = this.start, items = this.items;
    const gx0 = Math.max(0, Math.floor((x - range) / size)), gx1 = Math.min(gw - 1, Math.floor((x + range) / size));
    const gy0 = Math.max(0, Math.floor((y - range) / size)), gy1 = Math.min(gh - 1, Math.floor((y + range) / size));
    for (let gy = gy0; gy <= gy1; gy++) {
      const row = gy * gw;
      for (let k = cs[row + gx0], k1 = cs[row + gx1 + 1]; k < k1; k++) if (visit(items[k])) return true;
    }
    return false;
  }
}

// Allow for rounding when adding radii and displacement in a different order from the exact test.
const ROUND_UP = 1 + 8 * Number.EPSILON;

/** Reusable row cursor. Finish the query before rebuilding the grid or resetting this cursor. */
export class BucketRows {
  /** First cell of the current row segment, and its half-open interval in grid.items. */
  firstCell = 0;
  start = 0;
  end = 0;
  private x = 0;
  private y = 0;
  private range = 0;
  private row = 0;
  private last = -1;
  private left = 0;
  private right = 0;

  constructor(private readonly grid: BucketGrid) {}

  /** Start with the same square as forEachNear. Omit the range to search the whole grid. */
  reset(x: number, y: number, range = Infinity): void {
    this.x = x;
    this.y = y;
    this.row = 0;
    this.last = this.grid.gh - 1;
    this.narrow(range >= 0 ? range : Infinity);
  }

  private narrow(range: number): void {
    const { cellSize, gw } = this.grid;
    this.range = range;
    this.left = Math.max(0, Math.floor((this.x - range) / cellSize));
    this.right = Math.min(gw - 1, Math.floor((this.x + range) / cellSize));
    this.row = Math.max(this.row, Math.floor((this.y - range) / cellSize));
    this.last = Math.min(this.last, Math.floor((this.y + range) / cellSize));
  }

  /**
   * Advance to the next nonempty segment. A smaller nonnegative bound permanently narrows the
   * remaining rows. It must cover all still relevant build positions, including ties and motion.
   * Omitted, negative or nonfinite bounds leave the current square intact.
   * Pass the item offset after a skipped run as `from` (default 0) to skip its tail across rows.
   */
  next(bound?: number, from = 0): boolean {
    if (bound !== undefined && bound >= 0 && bound < this.range) {
      const range = bound * ROUND_UP;
      if (range < this.range) this.narrow(range);
    }
    const { start, gw } = this.grid;
    while (this.row <= this.last) {
      const base = this.row++ * gw;
      const end = start[base + this.right + 1];
      if (end <= from) continue;
      const first = base + this.left, begin = start[first];
      if (begin >= end) continue;
      this.firstCell = first;
      this.start = begin < from ? from : begin;
      this.end = end;
      return true;
    }
    return false;
  }
}

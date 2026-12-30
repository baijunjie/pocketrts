/**
 * A uniform bucket grid for neighbour queries, rebuilt from scratch every step by a counting sort: the indices of the
 * entities in cell `c` are `items[start[c]]` up to (not including) `items[start[c + 1]]`, in increasing index order.
 * Because cells are row-major, one row segment from column x0 to x1 is the single run `start[row + x0]` to
 * `start[row + x1 + 1]`.
 */
export class BucketGrid {
  /** Run starts per cell, plus the total at the end (`gw * gh + 1` entries). */
  readonly start: Int32Array;
  /** Scratch space for `build`; its contents afterwards are unspecified. */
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
    // A coordinate just inside the far edge can divide to exactly the grid dimension.
    const col = (x / this.cellSize) | 0, row = (y / this.cellSize) | 0;
    return (row < this.gh ? row : this.gh - 1) * this.gw + (col < this.gw ? col : this.gw - 1);
  }

  /** Re-sort entities 0 … n − 1 at (`x[i]`, `y[i]`), skipping those whose `alive[i]` is 0. */
  build(n: number, x: ArrayLike<number>, y: ArrayLike<number>, alive: ArrayLike<number>): void {
    const cs = this.start, scratch = this.count, items = this.items;
    this.invalidateGroups();
    this.#extent = this.#move = Infinity;
    cs.fill(0);
    const cells = scratch.length, size = this.cellSize, gw = this.gw, gh = this.gh;
    // On sparse grids a native fill across empty cells costs less than a prefix sum in JS.
    // Reserve the bitmap for fewer than two slots per 32 cells. With more scattered
    // entries, repeated short fills can cost more than the linear scan on a JIT.
    const words = n * 16 < cells ? Math.ceil(cells / 32) : 0;
    scratch.fill(0, 0, words);
    for (let i = 0; i < n; i++) {
      if (!alive[i]) continue;
      // Keep the hot loop free of per-slot calls, including the far-edge correction.
      let col = (x[i] / size) | 0, row = (y[i] / size) | 0;
      if (col === gw) col--;
      if (row === gh) row--;
      const c = row * gw + col;
      cs[c]++;
      if (words) scratch[c >>> 5] |= 1 << (31 - (c & 31));
      // The sparse path always has room after the bitmap. Denser builds can have
      // more slots than cells, so only cache the prefix that fits.
      if (i < cells) scratch[words + i] = c;
    }

    let acc = 0;
    if (words) {
      let first = 0;
      for (let w = 0; w < words; w++) {
        let bits = scratch[w];
        while (bits) {
          const bit = Math.clz32(bits), c = w * 32 + bit;
          bits ^= 1 << (31 - bit);
          if (first < c) cs.fill(acc, first, c);
          acc += cs[c];
          cs[c] = acc;
          first = c + 1;
        }
      }
      cs.fill(acc, first);
    } else {
      for (let c = 0; c < cells; c++) {
        acc += cs[c];
        cs[c] = acc;
      }
      cs[cells] = acc;
    }
    if (acc > items.length) throw new RangeError('Live entity count exceeds BucketGrid capacity');

    // Scatter backwards so the exclusive ends become run starts and equal cells stay in slot order.
    for (let i = n - 1; i >= 0; i--) {
      if (!alive[i]) continue;
      const c = i < cells ? scratch[words + i] : this.cellAt(x[i], y[i]);
      items[--cs[c]] = i;
    }
  }

  /**
   * Index consecutive equal numeric keys in item order. A run may span cells and rows.
   * Reindex or invalidate whenever a key changes. The callback runs once per indexed entity.
   */
  indexGroups(groupOf: (i: number) => number): void {
    this.invalidateGroups();
    const items = this.items, ends = this.#ends ??= new Int32Array(items.length);
    let next = NaN, end = this.start[this.count.length];
    for (let k = end - 1; k >= 0; k--) {
      const key = groupOf(items[k]);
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
    if (dx !== dx || dy !== dy) {
      this.#move = this.#extent = Infinity;
      return;
    }
    const x = dx < 0 ? -dx : dx, y = dy < 0 ? -dy : dy;
    const move = x > y ? x : y;
    if (move > this.#move) this.#move = move;
    const extent = radius >= 0 ? radius + move : Infinity;
    if (extent > this.#extent) this.#extent = extent;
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
    const gx0 = firstCell(x - range, size, gw), gx1 = Math.min(gw - 1, Math.floor((x + range) / size));
    const gy0 = firstCell(y - range, size, gh), gy1 = Math.min(gh - 1, Math.floor((y + range) / size));
    for (let gy = gy0; gy <= gy1; gy++) {
      const row = gy * gw;
      for (let k = cs[row + gx0], k1 = cs[row + gx1 + 1]; k < k1; k++) if (visit(items[k])) return true;
    }
    return false;
  }
}

// Keep an in-grid lower edge in the last cell even if division rounds up. A square
// entirely beyond the grid still starts past the last cell.
function firstCell(edge: number, size: number, count: number): number {
  if (edge <= 0) return 0;
  const cell = Math.floor(edge / size);
  return cell === count && edge < count * size ? count - 1 : cell;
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
    const { cellSize, gw, gh } = this.grid;
    if (!(range >= 0)) range = Infinity;
    this.range = range;
    const right = (x + range) / cellSize, bottom = (y + range) / cellSize;
    this.left = firstCell(x - range, cellSize, gw);
    this.right = right < gw ? Math.floor(right) + 1 : gw;
    this.row = firstCell(y - range, cellSize, gh);
    this.last = bottom < gh ? Math.floor(bottom) : gh - 1;
  }

  /**
   * Advance to the next nonempty segment. A smaller nonnegative bound permanently narrows the
   * remaining rows. It must cover all still relevant build positions, including ties and motion.
   * Omitted, negative or nonfinite bounds leave the current square intact.
   * Pass the item offset after a skipped run as `from` (default 0) to skip its tail across rows.
   */
  next(bound?: number, from = 0): boolean {
    let row = this.row, last = this.last;
    if (row > last) return false;
    const { start, gw, gh, cellSize } = this.grid;
    if (bound !== undefined && bound < this.range && bound >= 0) {
      const range = bound * ROUND_UP;
      if (range < this.range) {
        this.range = range;
        const right = (this.x + range) / cellSize, bottom = (this.y + range) / cellSize;
        this.left = firstCell(this.x - range, cellSize, gw);
        if (right < this.right) this.right = Math.floor(right) + 1;
        const top = firstCell(this.y - range, cellSize, gh);
        if (top > row) row = top;
        if (bottom < last) this.last = last = Math.floor(bottom);
      }
    }
    const left = this.left, right = this.right;
    while (row <= last) {
      const base = row++ * gw;
      const end = start[base + right];
      if (end <= from) continue;
      const first = base + left, begin = start[first];
      if (begin >= end) continue;
      this.row = row;
      this.firstCell = first;
      this.start = begin < from ? from : begin;
      this.end = end;
      return true;
    }
    this.row = row;
    return false;
  }
}

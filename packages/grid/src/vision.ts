/**
 * Field of view on a cell raster: each viewer reveals a disc of cells, and a per-cell record of the largest radius
 * already stamped there lets many viewers standing in the same cell cost one stamp. Fog of war keeps, per side, the
 * cells seen now and the cells ever seen, and which side's view is shown.
 */

/**
 * Mark the disc of radius `r` cells around cell (cx, cy) in `vis` (set to 1), clipped to the `w` × `h` raster.
 * Row dy spans ⌊√(r² + r − dy²)⌋ cells to each side, a slightly fuller disc than r² would give. `stamped` holds, per
 * cell, the largest radius stamped from it since it was last cleared; a disc no larger than that is skipped. Clear
 * `vis` and `stamped` together (fill with 0) before each recomputation.
 */
export function stampDisc(vis: Uint8Array, stamped: Uint8Array | Uint16Array, w: number, h: number, cx: number, cy: number, r: number): void {
  const c = cy * w + cx;
  if (stamped[c] >= r) return;
  stamped[c] = r;
  for (let dy = -r; dy <= r; dy++) {
    const yy = cy + dy;
    if (yy < 0 || yy >= h) continue;
    const span = Math.floor(Math.sqrt(r * r + r - dy * dy));
    let xa = cx - span, xb = cx + span;
    if (xa < 0) xa = 0;
    if (xb >= w) xb = w - 1;
    const row = yy * w;
    for (let xx = xa; xx <= xb; xx++) vis[row + xx] = 1;
  }
}

/**
 * Fog of war for several sides (alliances, or any party with a shared view) on one cell raster: what each side sees now,
 * what each side has ever seen, and the view being shown. Sides are numbered 1 to `sides`; side 0 is the whole-map view,
 * where every cell is visible and explored. The game computes each side's visible cells (with `stampDisc`, say) and hands
 * them in with a version that changes whenever they are recomputed; `update` copies and accumulates them only when the
 * version changes, so calling it every frame is cheap and every reader of one frame sees the same cells.
 */
export class FogOfWar {
  /** Cells the side sees now (1 = visible), per side; [0] is the whole map, all 1 */
  private readonly visibleBy: Uint8Array[];
  /** Cells the side has ever seen (1 = explored), per side; [0] is the whole map, all 1 */
  private readonly exploredBy: Uint8Array[];
  private viewSide = 0;
  private lastVersion = NaN;

  /** All cells start unseen and unexplored, and the view starts on side `side` (default 0, the whole map) */
  constructor(readonly w: number, readonly h: number, readonly sides: number, side = 0) {
    if (!Number.isInteger(sides) || sides < 0) throw new RangeError(`sides must be a non-negative integer, got ${sides}`);
    const n = w * h, all = new Uint8Array(n).fill(1);
    this.visibleBy = Array.from({ length: sides + 1 }, (_, s) => (s ? new Uint8Array(n) : all));
    this.exploredBy = Array.from({ length: sides + 1 }, (_, s) => (s ? new Uint8Array(n) : all));
    this.watch(side);
  }

  /** The side being viewed; 0 = the whole map */
  get side(): number {
    return this.viewSide;
  }

  /** The version of the last update, NaN before the first */
  get version(): number {
    return this.lastVersion;
  }

  /**
   * The viewed side's cells visible now (1 = visible). The array belongs to the side, so `watch` makes this return
   * another array: read it through this getter rather than keeping it. Do not write to it.
   */
  get visible(): Uint8Array {
    return this.visibleBy[this.viewSide];
  }

  /** The viewed side's explored cells (1 = explored); like `visible`, a different array after `watch`. Do not write to it */
  get explored(): Uint8Array {
    return this.exploredBy[this.viewSide];
  }

  /** Side `side`'s cells visible now, whatever the view; do not write to it */
  visibleOf(side: number): Uint8Array {
    return this.visibleBy[this.check(side)];
  }

  /** Side `side`'s explored cells, whatever the view; do not write to it */
  exploredOf(side: number): Uint8Array {
    return this.exploredBy[this.check(side)];
  }

  /** Show side `side`'s view (0 = the whole map). Every side keeps its own history, so switching loses nothing */
  watch(side: number): void {
    this.viewSide = this.check(side);
  }

  /**
   * Take each side's visible cells: `vis[s]` holds side s's cells (any nonzero = visible, `w` × `h`, row-major) for s
   * from 1 to `sides`; `vis[0]` is ignored. Nothing happens when `version` equals the last update's. Otherwise every
   * side's current cells are replaced and added to its explored cells, whichever side is viewed. Returns whether it
   * took them.
   */
  update(vis: readonly ArrayLike<number>[], version: number): boolean {
    if (version === this.lastVersion) return false;
    const n = this.w * this.h;
    if (vis.length < this.sides + 1) throw new RangeError(`expected visible cells for sides 1 to ${this.sides}`);
    for (let s = 1; s <= this.sides; s++) {
      if (vis[s].length !== n) throw new RangeError(`side ${s}: expected ${n} cells, got ${vis[s].length}`);
    }
    for (let s = 1; s <= this.sides; s++) {
      const src = vis[s], cur = this.visibleBy[s], ex = this.exploredBy[s];
      for (let i = 0; i < n; i++) {
        if (src[i]) cur[i] = ex[i] = 1;
        else cur[i] = 0;
      }
    }
    this.lastVersion = version;
    return true;
  }

  /** Whether the viewed side sees cell (x, y) now; false outside the raster */
  isVisible(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h && this.visible[y * this.w + x] === 1;
  }

  /** Whether the viewed side has explored cell (x, y); false outside the raster */
  isExplored(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w && y < this.h && this.explored[y * this.w + x] === 1;
  }

  /** Forget everything every side has seen and wait for the next update, whatever its version; the view is kept */
  reset(): void {
    for (let s = 1; s <= this.sides; s++) {
      this.visibleBy[s].fill(0);
      this.exploredBy[s].fill(0);
    }
    this.lastVersion = NaN;
  }

  private check(side: number): number {
    if (!Number.isInteger(side) || side < 0 || side > this.sides) {
      throw new RangeError(`side must be an integer from 0 to ${this.sides}, got ${side}`);
    }
    return side;
  }
}

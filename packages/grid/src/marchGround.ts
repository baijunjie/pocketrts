/**
 * Column march: a ready-made `MarchGround` for a plain grid, where a cell is either open or blocked for everybody
 * of a movement layer. A game with more to its map (levels, gates, terrain speeds that change) writes its own.
 */
import { lineReach, nearestCell } from './cells.js';
import { cornerFree, type FlowField, type FlowFields } from './flowfield.js';
import { LocalPathfinder } from './localpath.js';
import type { MarchGround } from './marchTypes.js';

export interface GridGroundOptions {
  /** Grid size in cells, and world units per cell. */
  w: number;
  h: number;
  cellSize: number;
  /** Non-zero = the cell cannot be entered. The outermost ring must be blocked. */
  block: ArrayLike<number>;
  /** The flow-field cache routes come from, and the layer of it this ground is for. Default layer 0. */
  fields: FlowFields;
  layer?: number;
  /** How fast a cell is walked, as a factor of normal speed. Default 1 for every open cell. */
  speed?: (cell: number) => number;
}

export class GridGround implements MarchGround {
  readonly w: number;
  readonly h: number;
  readonly cellSize: number;
  /** Set by the game before each step: fields count as in use on it, and one left behind would be recomputed over and over. */
  tick = 0;
  /** A factor on every member's speed; the game may change it between steps. */
  speedScale = 1;

  private readonly block: ArrayLike<number>;
  private readonly fields: FlowFields;
  private readonly layer: number;
  private readonly speed?: (cell: number) => number;
  private readonly stuck = (_from: number, to: number): boolean => this.block[to] !== 0;
  private finder?: LocalPathfinder;
  private readonly steps: { block: ArrayLike<number>; canStep: () => boolean; canStepDiag: (a: number, b: number) => boolean };

  constructor(options: GridGroundOptions) {
    this.w = options.w;
    this.h = options.h;
    this.cellSize = options.cellSize;
    this.block = options.block;
    this.fields = options.fields;
    this.layer = options.layer ?? 0;
    this.speed = options.speed;
    this.steps = { block: this.block, canStep: () => true, canStepDiag: (a, b) => cornerFree(this.block, this.w, a, b) };
  }

  cellAt(x: number, y: number): number {
    return ((y / this.cellSize) | 0) * this.w + ((x / this.cellSize) | 0);
  }

  solid(cell: number): boolean {
    return this.block[cell] !== 0;
  }

  blocked(cell: number): boolean {
    return this.block[cell] !== 0;
  }

  /** Between neighbouring cells only: straight steps are free, a diagonal step must not brush a blocked corner. */
  canStep(from: number, to: number): boolean {
    const dx = (to % this.w) - (from % this.w), dy = ((to / this.w) | 0) - ((from / this.w) | 0);
    if (dx < -1 || dx > 1 || dy < -1 || dy > 1) return false;
    return dx === 0 || dy === 0 || cornerFree(this.block, this.w, from, to);
  }

  barred(): boolean {
    return false;
  }

  nearestFree(cell: number, maxR: number): number {
    return nearestCell(this.w, this.h, cell, maxR, c => this.block[c] === 0);
  }

  lineReach(ax: number, ay: number, bx: number, by: number): number {
    return lineReach(ax, ay, bx, by, this.cellSize, this.w, this.stuck, this.cellSize / 2);
  }

  lineBlocked(ax: number, ay: number, bx: number, by: number): boolean {
    return this.lineReach(ax, ay, bx, by) < 1;
  }

  standable(x: number, y: number): boolean {
    return x >= 0 && y >= 0 && x < this.w * this.cellSize && y < this.h * this.cellSize && this.block[this.cellAt(x, y)] === 0;
  }

  /** Fields are cached per layer and goal cell: key = layer × cells + cell. */
  field(cell: number): FlowField {
    return this.fields.get(this.layer * this.w * this.h + cell, this.layer, this.tick, () => Int32Array.of(cell));
  }

  finish(field: FlowField): void {
    this.fields.finishOnDemand(field);
  }

  stale(field: FlowField): boolean {
    return field.version !== this.fields.version;
  }

  /** A local A* over the open cells, expanding at most 2000 of them. */
  detour(from: number, to: number, limit: number, out: Int32Array): number {
    this.finder ??= new LocalPathfinder(2000);
    if (!this.finder.find(this.w, this.h, from, to, limit, this.steps)) return 0;
    const n = Math.min(this.finder.length, out.length);
    for (let k = 0; k < n; k++) out[k] = this.finder.path[k];
    return n;
  }

  speedAt(cell: number): number {
    return this.block[cell] ? 0 : this.speed ? this.speed(cell) : 1;
  }

  headingScale(): number {
    return 1;
  }
}

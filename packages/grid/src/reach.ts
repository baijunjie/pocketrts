/**
 * Who can get where on a movement layer, without computing a flow field: which cells lead to a goal, whether one cell
 * does, and the nearest place a unit can really walk to instead.
 *
 * Steps follow the same rules as `FlowFields` (8-connected, `canStep` / `canStepDiag` asked in the direction the unit
 * moves, so one-way steps count as such). `gridRegions` is the simpler question of which open cells hang together
 * moving only straight, with no step rules.
 *
 * Searches from a goal are bounded: a goal in the open is given up on after `limit` cells, so asking about a place that
 * may be walled in costs the same on any map size. Running into the bound is reported, not guessed at.
 */
import { nearestCell } from './cells.js';
import { DIRX, DIRY } from './dirs.js';
import type { FlowLayer } from './flowfield.js';

/**
 * Something that counts changes of the grid, such as a `FlowFields`: the number is different after every change of a
 * layer's costs or step rules, and never returns to one it had before with other contents.
 */
export interface GridRevision {
  readonly revision: number;
}

/**
 * Remembers results derived from the grid by key, and forgets them all once the grid's revision changes. Nothing is
 * dropped before that, so use it with keys there is only a limited number of (a building and a unit class, say).
 */
export class RevisionMemo<K, V> {
  private readonly entries = new Map<K, V>();
  private revision: number;

  constructor(private readonly grid: GridRevision) {
    this.revision = grid.revision;
  }

  /** The result kept under `key` for the current grid, or that of `make`, which must depend on nothing but the key and the grid. */
  get(key: K, make: () => V): V {
    if (this.revision !== this.grid.revision) {
      this.entries.clear();
      this.revision = this.grid.revision;
    }
    let v = this.entries.get(key);
    if (v === undefined && !this.entries.has(key)) this.entries.set(key, v = make());
    return v as V;
  }
}

/** Every cell from which a unit can walk to one of the goals, the goals included. */
export class ReachArea {
  /** One bit per cell from the first of `cells` to the last. */
  private readonly bits: Uint32Array;
  private readonly first: number;
  private readonly span: number;

  /** @param cells In increasing order. */
  constructor(readonly cells: Int32Array) {
    const n = cells.length, first = n ? cells[0] : 0;
    this.first = first;
    this.span = n ? cells[n - 1] - first + 1 : 0;
    this.bits = new Uint32Array((this.span + 31) >> 5);
    for (let i = 0; i < n; i++) this.bits[(cells[i] - first) >> 5] |= 1 << ((cells[i] - first) & 31);
  }

  has(cell: number): boolean {
    const k = cell - this.first;
    return k >= 0 && k < this.span && ((this.bits[k >> 5] >>> (k & 31)) & 1) === 1;
  }
}

/**
 * Whether a unit can walk from one place to another: `reachable`, `cut-off` (no way there), or `over-limit` (not
 * settled within the limit: more cells than that lead to the goal, so it is not in a small closed-off place).
 */
export type ReachResult = 'reachable' | 'cut-off' | 'over-limit';

/** The cells a unit can walk to from one start, found as far out as they are asked about. */
export interface ReachWalk {
  /** Throws once its `GridReach` has begun another search or the grid has changed. */
  reaches(cell: number): boolean;
}

/**
 * How many closed-off areas a `GridReach` remembers, the latest ones: enough for the places units keep being sent to,
 * while questions about ever new places neither pile up memory nor take longer to look through than to search.
 */
const REMEMBERED = 64;

/** One instance owns its search buffers and reuses them; its searches must not be started from a layer's step rules. */
export class GridReach {
  private readonly queue: Int32Array;
  private readonly stamp: Int32Array;
  private gen = 0;
  private readonly off: Int32Array;
  /** The latest closed-off areas `check` has come across at grid revision `closedAt`, oldest first. */
  private readonly closed: { layer: FlowLayer; area: ReachArea }[] = [];
  private closedAt: number;

  /**
   * @param w Grid width in cells.
   * @param h Grid height in cells.
   * @param grid Tells when remembered answers are out of date: the `FlowFields` holding the layers, or a counter of the game's.
   * @param limit Most cells a search from goals collects: a little more than the largest closed-off place that matters.
   */
  constructor(readonly w: number, readonly h: number, private readonly grid: GridRevision, readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
    this.queue = new Int32Array(w * h);
    this.stamp = new Int32Array(w * h);
    this.off = Int32Array.from(DIRX, (dx, i) => dx + DIRY[i] * w);
    this.closedAt = grid.revision;
  }

  /**
   * The cells from which a unit can walk to one of `goals`, or null when there are more than `limit`. As in a flow
   * field, a goal's own cost is not consulted, so a building's footprint can be a goal. No goals give an empty area.
   */
  area(layer: FlowLayer, goals: ArrayLike<number>): ReachArea | null {
    this.expectLayer(layer);
    for (let i = 0; i < goals.length; i++) this.expect(layer, goals[i]);
    const count = this.spread(layer, goals, -1);
    return count < 0 ? null : new ReachArea(this.queue.slice(0, count).sort());
  }

  /**
   * Whether a unit can walk from `from` to one of `goals`. An impassable start can only be reached as a goal.
   * The search can still exceed its limit before proving it cut off. No goals always means cut off.
   * The latest closed-off areas are remembered until the grid changes, so asking
   * about many starts outside one is cheap; the answer does not depend on what was asked before.
   */
  check(layer: FlowLayer, from: number, goals: ArrayLike<number>): ReachResult {
    this.expect(layer, from);
    for (let i = 0; i < goals.length; i++) this.expect(layer, goals[i]);
    for (let i = 0; i < goals.length; i++) if (goals[i] === from) return 'reachable';
    if (goals.length === 0) return 'cut-off';
    const closed = this.closed;
    if (this.closedAt !== this.grid.revision) {
      closed.length = 0;
      this.closedAt = this.grid.revision;
    }
    // Whoever reaches a cell of an area reaches its goal, and would be in it. All goals in one area also means no more
    // than `limit` cells lead to them, so a fresh search would settle it too
    for (const { layer: l, area } of closed) {
      if (l !== layer || area.has(from)) continue;
      let all = true;
      for (let i = 0; i < goals.length && all; i++) all = area.has(goals[i]);
      if (all) return 'cut-off';
    }
    const count = this.spread(layer, goals, from);
    if (count === FOUND) return 'reachable';
    if (count === OVER) return 'over-limit';
    if (closed.length >= REMEMBERED) closed.shift();
    closed.push({ layer, area: new ReachArea(this.queue.slice(0, count).sort()) });
    return 'cut-off';
  }

  /**
   * Look outwards from `from`. The search goes on only as far as `reaches` needs, up to everything within reach, with no
   * limit. The start's own cost is not consulted: a unit pushed onto an impassable cell can look for a way off it.
   */
  from(layer: FlowLayer, from: number): ReachWalk {
    this.expect(layer, from);
    const { queue, stamp, off } = this, cost = layer.cost;
    const gen = this.begin(), revision = this.grid.revision;
    let head = 0, tail = 1;
    queue[0] = from;
    stamp[from] = gen;
    return {
      reaches: cell => {
        this.expect(layer, cell);
        if (this.gen !== gen || this.grid.revision !== revision) throw new Error('this walk ended when another search began or the grid changed');
        while (stamp[cell] !== gen && head < tail) {
          const c = queue[head++];
          for (let d = 0; d < 8; d++) {
            const nc = c + off[d];
            if (stamp[nc] === gen || !cost[nc]) continue;
            if (d & 1 ? !layer.canStepDiag(c, nc) : !layer.canStep(c, nc)) continue;
            stamp[nc] = gen;
            queue[tail++] = nc;
          }
        }
        return stamp[cell] === gen;
      },
    };
  }

  /**
   * Where a unit at `from` can go instead of `goal`: the nearest cell to `goal` (as `nearestCell` measures and breaks
   * ties), within `maxR` cells of it, that is passable, can be walked to and that `accept` (every cell, if left out)
   * takes. `goal` itself when that qualifies; -1 when no cell does. `maxR` may be `Infinity`: the whole grid.
   */
  nearestReachable(layer: FlowLayer, from: number, goal: number, maxR: number, accept?: (cell: number) => boolean): number {
    if (!(maxR >= 0)) throw new RangeError('maxR must not be negative');
    this.expect(layer, goal);
    const walk = this.from(layer, from);
    let found = false;
    const result = nearestCell(this.w, this.h, goal, maxR, c => {
      if (!layer.cost[c] || (accept && !accept(c)) || !walk.reaches(c)) return false;
      found = true;
      return true;
    });
    return found ? result : -1;
  }

  /**
   * Collect in `queue` the cells that lead to `goals`, and return how many; `FOUND` as soon as `from` is one of them,
   * `OVER` as soon as there are more than `limit`.
   */
  private spread(layer: FlowLayer, goals: ArrayLike<number>, from: number): number {
    const { queue, stamp, off, limit } = this, cost = layer.cost;
    const gen = this.begin();
    let head = 0, tail = 0;
    for (let i = 0; i < goals.length; i++) {
      const c = goals[i];
      if (stamp[c] === gen) continue;
      if (tail >= limit) return OVER;
      stamp[c] = gen;
      queue[tail++] = c;
    }
    while (head < tail) {
      const c = queue[head++];
      for (let d = 0; d < 8; d++) {
        const nc = c + off[d];
        if (stamp[nc] === gen || !cost[nc]) continue;
        // The search spreads out from the goal: this edge is a unit stepping from nc to c
        if (d & 1 ? !layer.canStepDiag(nc, c) : !layer.canStep(nc, c)) continue;
        if (nc === from) return FOUND;
        if (tail >= limit) return OVER;
        stamp[nc] = gen;
        queue[tail++] = nc;
      }
    }
    return tail;
  }

  private begin(): number {
    if (++this.gen === 0x7fffffff) {
      this.stamp.fill(0);
      this.gen = 1;
    }
    return this.gen;
  }

  private expectLayer(layer: FlowLayer): void {
    if (layer.cost.length !== this.stamp.length) throw new RangeError('layer must have one cost per cell of the grid');
  }

  private expect(layer: FlowLayer, cell: number): void {
    this.expectLayer(layer);
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.stamp.length) throw new RangeError('cell must be the index of a cell of the grid');
  }
}

const FOUND = -1, OVER = -2;

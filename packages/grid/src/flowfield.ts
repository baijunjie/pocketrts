/**
 * Flow fields over an 8-connected grid: one field per goal, shared by every unit heading there, so pathfinding cost
 * does not grow with the number of units.
 *
 * A field is a Dijkstra search spreading out from the goal cells, recording for each cell the direction of the next
 * step. Searches are spread over steps with a fixed node budget per `maintain` call, so no single step stalls; a cell
 * not reached yet reads `DIR_NONE`, and units should head straight for the goal until it fills in. The budget is a
 * node count, not a time, so every peer finishes a field on the same step.
 *
 * The game owns the grid itself as layers (typically one per side or per movement class), each a cost array plus its
 * step rules; after changing any layer, call `invalidate()`: fields still in use are recomputed in the background and
 * swapped in whole when done.
 */
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';

/** One movement layer of the grid. */
export interface FlowLayer {
  /**
   * Cost of entering each cell, in tenths (an ordinary cell is 10); 0 = impassable. A diagonal step costs ⌊cost × 1.4142⌋.
   * The outermost ring of cells must be 0: searches do not check the grid bounds.
   */
  readonly cost: Uint16Array;
  /** Whether a unit may step straight from cell `a` to the adjacent cell `b` (both passable). */
  canStep(a: number, b: number): boolean;
  /** Whether a unit may step diagonally from cell `a` to the diagonal cell `b`. See `cornerFree` for the usual rule. */
  canStepDiag(a: number, b: number): boolean;
}

export interface FlowField {
  /** The cache key the field was requested under. */
  readonly key: number;
  /** The layer it was computed on. */
  readonly layer: number;
  /** The first goal cell. */
  readonly cell: number;
  readonly seeds: Int32Array;
  /** Per cell: the direction index (`DIRX` / `DIRY`) of the next step, `DIR_HERE` on a goal, `DIR_NONE` if not reached. */
  dirs: Uint8Array;
  /** The grid version the current `dirs` were computed for. */
  version: number;
  /** The last step it was requested on. */
  lastUse: number;
  /** Evicted from the cache: request a new field instead of keeping this one. */
  dead: boolean;
  /** A search is running: the first one (`dirs` partial), or a refresh after `invalidate` (`dirs` still the previous result). */
  pending: boolean;
}

export interface FlowFieldOptions {
  /** Heap pops per `maintain` call, across all searches (about 1–2 ms at the default). Default 22000. */
  budget: number;
  /** Every this many steps, one outdated field still in use starts recomputing (when at most one search is queued). Default 20. */
  refreshEvery: number;
  /** A field counts as in use when it was requested within this many steps. Default 60. */
  refreshWithin: number;
  /** Fields are evicted only while the cache holds more than this many. Default 48. */
  evictAbove: number;
  /** Every this many steps, fields unused for `evictAfter` steps are evicted. Default 64. */
  evictEvery: number;
  /** Steps without a request after which a field may be evicted. Default 300. */
  evictAfter: number;
}

export const DEFAULT_FLOW_FIELD_OPTIONS: Readonly<FlowFieldOptions> = Object.freeze({
  budget: 22000,
  refreshEvery: 20,
  refreshWithin: 60,
  evictAbove: 48,
  evictEvery: 64,
  evictAfter: 300,
});

/**
 * The usual diagonal rule: a diagonal step from `a` to `b` is allowed only when neither cell nor either of the two
 * corner cells it brushes past is blocked, so units never squeeze through the gap between two diagonal obstacles.
 * Symmetric in `a` and `b`. `w` is the grid width.
 */
export function cornerFree(block: ArrayLike<number>, w: number, a: number, b: number): boolean {
  const dx = (b % w) - (a % w);
  return !(block[a] || block[b] || block[a + dx] || block[b - dx]);
}

interface Job {
  field: FlowField;
  dirs: Uint8Array;
  dist: Uint32Array;
  hd: Uint32Array;
  hc: Int32Array;
  hs: number;
  version: number;
}

/** Same-version simulation state. The game supplies the same layers, costs, step rules and options on restore. */
export interface FlowFieldsSnapshot {
  w: number;
  h: number;
  version: number;
  computed: number;
  fields: FlowField[];
  /** A null direction buffer shares the field's visible directions during its first search. */
  jobs: { key: number; dirs: Uint8Array | null; dist: Uint32Array; hd: Uint32Array; hc: Int32Array; version: number }[];
}

function copyField(f: FlowField): FlowField {
  return { ...f, seeds: f.seeds.slice(), dirs: f.dirs.slice() };
}

function push(job: Job, i: number, cell: number, distance: number, direction: number): void {
  job.dist[cell] = distance;
  job.dirs[cell] = direction;
  const hd = job.hd, hc = job.hc;
  while (i > 0) {
    const p = (i - 1) >> 1, parent = hd[p];
    if (parent <= distance) break;
    hd[i] = parent;
    hc[i] = hc[p];
    i = p;
  }
  hd[i] = distance;
  hc[i] = cell;
}

export class FlowFields {
  /** Number of cells. */
  readonly n: number;
  readonly options: Readonly<FlowFieldOptions>;
  /** Grid version: raised by `invalidate()`. */
  version = 1;
  /**
   * Counts grid changes like `version`, but is raised by `restore()` as well and never goes back: what is derived from
   * the grid and kept outside the snapshot (see `GridReach`) goes by this, since a version comes round again after a
   * restore with different contents.
   */
  revision = 1;
  /** Cached fields by key, in creation order. */
  readonly fields = new Map<number, FlowField>();
  /** Searches started so far (statistics). */
  computed = 0;

  private readonly jobs: Job[] = [];
  private readonly pool: { dist: Uint32Array; hd: Uint32Array; hc: Int32Array }[] = [];
  private readonly off: Int32Array;

  constructor(readonly w: number, readonly h: number, readonly layers: readonly FlowLayer[], options: Partial<FlowFieldOptions> = {}) {
    this.n = w * h;
    this.options = { ...DEFAULT_FLOW_FIELD_OPTIONS, ...options };
    this.off = Int32Array.from(DIRX.map((dx, i) => dx + DIRY[i] * w));
  }

  /** Detached copy including unfinished searches. Only the live heap prefix influences future steps. */
  save(): FlowFieldsSnapshot {
    return {
      w: this.w, h: this.h, version: this.version, computed: this.computed,
      fields: [...this.fields.values()].map(copyField),
      jobs: this.jobs.map(j => ({
        key: j.field.key, dirs: j.dirs === j.field.dirs ? null : j.dirs.slice(), dist: j.dist.slice(),
        hd: j.hd.slice(0, j.hs), hc: j.hc.slice(0, j.hs), version: j.version,
      })),
    };
  }

  /** Replace the cache atomically. Rebind any external field references by key afterwards. */
  restore(snapshot: FlowFieldsSnapshot): void {
    if (snapshot.w !== this.w || snapshot.h !== this.h) throw new RangeError('snapshot must match grid dimensions');
    const fields = new Map<number, FlowField>();
    const pending = new Set<number>();
    for (const f of snapshot.fields) {
      if (fields.has(f.key) || !this.layers[f.layer] || f.dirs.length !== this.n || f.dead) {
        throw new RangeError('snapshot must contain unique live fields for this grid');
      }
      fields.set(f.key, copyField(f));
      if (f.pending) pending.add(f.key);
    }
    const jobs = snapshot.jobs.map(j => {
      const field = fields.get(j.key);
      if (!field || !pending.delete(j.key) || j.hd.length !== j.hc.length || j.dist.length !== this.n
        || (j.dirs !== null && j.dirs.length !== this.n)) throw new RangeError('snapshot must match pending searches');
      const hs = j.hd.length, capacity = Math.max(this.n * 2, hs);
      const hd = new Uint32Array(capacity), hc = new Int32Array(capacity);
      hd.set(j.hd);
      hc.set(j.hc);
      return { field, dirs: j.dirs?.slice() ?? field.dirs, dist: j.dist.slice(), hd, hc, hs, version: j.version };
    });
    if (pending.size) throw new RangeError('snapshot must include all pending searches');
    for (const f of this.fields.values()) f.dead = true;
    this.fields.clear();
    for (const [key, field] of fields) this.fields.set(key, field);
    this.jobs.length = 0;
    for (const job of jobs) this.jobs.push(job);
    this.version = snapshot.version;
    this.revision++;
    this.computed = snapshot.computed;
  }

  /** Call after changing any layer's costs or step rules. */
  invalidate(): void {
    this.version++;
    this.revision++;
  }

  /**
   * The field cached under `key`, or a new one computed on `layer` towards `seeds` (called only when it is not cached).
   * Keys are the caller's: they must tell layers and goals apart, and two layers that always move alike may share keys.
   */
  get(key: number, layer: number, tick: number, seeds: () => Int32Array): FlowField {
    let f = this.fields.get(key);
    if (!f) {
      const s = seeds();
      f = {
        key, layer, cell: s[0], seeds: s, dirs: new Uint8Array(this.n).fill(DIR_NONE), version: this.version, lastUse: tick,
        dead: false, pending: true,
      };
      this.fields.set(key, f);
      this.start(f, f.dirs);
    }
    f.lastUse = tick;
    return f;
  }

  /** Finish a field's pending search at once (tests and the few callers that need a synchronous result). */
  finish(f: FlowField): void {
    const i = this.jobs.findIndex(j => j.field === f);
    if (i < 0) return;
    const job = this.jobs[i];
    this.step(job, Infinity);
    this.done(job);
    this.jobs.splice(i, 1);
  }

  /** Call once per simulation step: advance queued searches, refresh outdated fields, evict unused ones. */
  maintain(tick: number): void {
    const o = this.options;
    let budget = o.budget;
    while (budget > 0 && this.jobs.length) {
      const job = this.jobs[0];
      budget = this.step(job, budget);
      if (job.hs > 0) break;
      this.done(job);
      this.jobs.shift();
    }
    if (tick % o.refreshEvery === 0 && this.jobs.length < 2) {
      for (const f of this.fields.values()) {
        if (f.version !== this.version && !f.pending && f.lastUse >= tick - o.refreshWithin) {
          this.start(f, new Uint8Array(this.n).fill(DIR_NONE));
          break;
        }
      }
    }
    if (this.fields.size > o.evictAbove && tick % o.evictEvery === 0) {
      for (const [k, f] of this.fields) {
        if (f.lastUse < tick - o.evictAfter && !f.pending) {
          f.dead = true;
          this.fields.delete(k);
        }
      }
    }
  }

  private start(f: FlowField, dirs: Uint8Array): void {
    this.computed++;
    const buf = this.pool.pop() ?? { dist: new Uint32Array(this.n), hd: new Uint32Array(this.n * 2), hc: new Int32Array(this.n * 2) };
    const job: Job = { field: f, dirs, dist: buf.dist, hd: buf.hd, hc: buf.hc, hs: 0, version: this.version };
    job.dist.fill(0xffffffff);
    for (let i = 0; i < f.seeds.length; i++) {
      const s = f.seeds[i];
      job.dist[s] = 0;
      dirs[s] = DIR_HERE;
      job.hd[job.hs] = 0;
      job.hc[job.hs++] = s;
    }
    f.pending = true;
    this.jobs.push(job);
  }

  private done(job: Job): void {
    const f = job.field;
    f.dirs = job.dirs;
    f.version = job.version;
    f.pending = false;
    this.pool.push({ dist: job.dist, hd: job.hd, hc: job.hc });
  }

  /** Advance one search by at most `budget` heap pops; returns the budget left. */
  private step(job: Job, budget: number): number {
    const layer = this.layers[job.field.layer], cost = layer.cost;
    const dist = job.dist, off = this.off;
    let hd = job.hd, hc = job.hc, hs = job.hs;
    while (hs > 0 && budget-- > 0) {
      const d = hd[0], c = hc[0];
      hs--;
      if (hs > 0) {
        const ld = hd[hs], lc = hc[hs], half = hs >>> 1;
        let i = 0;
        while (i < half) {
          let child = 2 * i + 1;
          // A missing right child reads the popped tail at hd[hs]. Its distance ld can never move up.
          let best = hd[child];
          const right = hd[child + 1];
          if (right < best) {
            child++;
            best = right;
          }
          if (best >= ld) break;
          hd[i] = best;
          hc[i] = hc[child];
          i = child;
        }
        hd[i] = ld;
        hc[i] = lc;
      }
      if (d > dist[c]) continue;
      // Reserve space for all eight neighbours before pushing any of them.
      if (hs + 8 > hd.length) {
        const capacity = Math.max(hd.length * 2, hs + 8);
        const nhd = new Uint32Array(capacity), nhc = new Int32Array(capacity);
        nhd.set(hd);
        nhc.set(hc);
        hd = job.hd = nhd;
        hc = job.hc = nhc;
      }
      // A goal always costs 10 to enter.
      const cc = d === 0 ? 10 : cost[c];
      const straight = d + cc, diagonal = d + ((cc * 1.4142) | 0);
      // Keep clockwise order within each pair. Ties keep the first direction found.
      for (let dir = 0; dir < 8; dir += 2) {
        const a = c + off[dir];
        if (straight < dist[a] && cost[a] !== 0 && layer.canStep(a, c)) {
          push(job, hs++, a, straight, (dir + 4) & 7);
        }
        const b = c + off[dir + 1];
        if (diagonal < dist[b] && cost[b] !== 0 && layer.canStepDiag(b, c)) {
          push(job, hs++, b, diagonal, (dir + 5) & 7);
        }
      }
    }
    job.hs = hs;
    return budget;
  }
}

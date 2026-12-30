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
  /**
   * Opt in to finishOnDemand and synchronous march queries. Capture the current costs and both step rules.
   * The result must stay unchanged across map edits. Shared by searches on this layer until invalidate or restore.
   * Omit to finish synchronously over the entire layer.
   */
  snapshot?(): FlowLayer;
}

export interface FlowField {
  /** The cache key the field was requested under. */
  readonly key: number;
  /** The layer it was computed on. */
  readonly layer: number;
  /** The first goal cell. */
  readonly cell: number;
  readonly seeds: Int32Array;
  /**
   * Reading the array completes any deferred work. Use flowDirection for individual cells.
   * Per cell: the direction index (`DIRX` / `DIRY`) of the next step, `DIR_HERE` on a goal, `DIR_NONE` if not reached.
   */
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
  /**
   * Maximum on-demand searches retaining distances and heaps. Older searches keep settled directions and
   * restart on a miss. Default 16. Set to 0 to disable on-demand searches.
   */
  maxOnDemand?: number;
}

export const DEFAULT_FLOW_FIELD_OPTIONS: Readonly<Required<FlowFieldOptions>> = Object.freeze({
  budget: 22000,
  refreshEvery: 20,
  refreshWithin: 60,
  evictAbove: 48,
  evictEvery: 64,
  evictAfter: 300,
  maxOnDemand: 16,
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

interface Buffers {
  dist: Uint32Array;
  hd: Uint32Array;
  hc: Int32Array;
}

interface Job extends Buffers {
  field: FlowField;
  dirs: Uint8Array;
  hs: number;
  restartSeeds?: Int32Array;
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

function createJob(f: FlowField, dirs: Uint8Array, seeds: Int32Array, version: number, w: number, pool: Buffers[]): Job {
  // Start with room for a wavefront across the map. Larger frontiers grow on demand.
  const capacity = Math.max(w * 4, seeds.length);
  const buf = pool.pop() ?? { dist: new Uint32Array(dirs.length), hd: new Uint32Array(capacity), hc: new Int32Array(capacity) };
  if (buf.hd.length < seeds.length) {
    buf.hd = new Uint32Array(capacity);
    buf.hc = new Int32Array(capacity);
  }
  const job: Job = { field: f, dirs, dist: buf.dist, hd: buf.hd, hc: buf.hc, hs: 0, version };
  job.dist.fill(0xffffffff);
  for (let i = 0; i < seeds.length; i++) {
    const s = seeds[i];
    job.dist[s] = 0;
    dirs[s] = DIR_HERE;
    job.hd[job.hs] = 0;
    job.hc[job.hs++] = s;
  }
  return job;
}

interface SearchCache {
  pool: Buffers[];
  active: Set<FlowField>;
  limit: number;
}

interface Deferred {
  layer: FlowLayer;
  seeds: Int32Array;
  dirs: Uint8Array;
  w: number;
  off: Int32Array;
  job?: Job;
  cache?: SearchCache;
}

// Keep suspended work out of the enumerable field and its serialized graph, including after eviction.
const deferred = new WeakMap<FlowField, Deferred>();

function recycle(pool: Buffers[], { dist, hd, hc }: Job): void {
  pool.push({ dist, hd, hc });
}

function release(f: FlowField, state: Deferred): void {
  if (state.job && state.cache) {
    state.cache.active.delete(f);
    recycle(state.cache.pool, state.job);
  }
  state.job = undefined;
}

function compact(f: FlowField): void {
  const state = deferred.get(f)!, job = state.job!;
  // Every tentative direction still has a heap entry. Stale entries can also name settled cells.
  // Keep the settled prefix for subsequent walks, and restart only if a later query goes beyond it.
  for (let i = 0; i < job.hs; i++) {
    const c = job.hc[i];
    if (job.dist[c] > job.hd[0]) job.dirs[c] = DIR_NONE;
  }
  release(f, state);
}

function activate(f: FlowField, cache: SearchCache): void {
  if (cache.active.size >= cache.limit) compact(cache.active.values().next().value!);
  cache.active.add(f);
}

function replaceDirs(this: FlowField, dirs: Uint8Array): void {
  const state = deferred.get(this);
  if (state) {
    release(this, state);
    deferred.delete(this);
  }
  Object.defineProperty(this, 'dirs', { value: dirs, writable: true, configurable: true, enumerable: true });
}

function resume(f: FlowField, state: Deferred): Job {
  // Seeds are captured at search start and the layer at synchronous completion. A restart is private work,
  // independent of the logical search count, queue and simulation budget.
  return state.job ??= createJob(f, state.dirs.fill(DIR_NONE), state.seeds, f.version, state.w, state.cache?.pool ?? []);
}

function complete(this: FlowField): Uint8Array {
  const state = deferred.get(this)!;
  step(resume(this, state), Infinity, state.layer, state.off);
  this.dirs = state.dirs;
  return state.dirs;
}

/** Like field.dirs[cell], expanding only as far as needed for a synchronous on-demand result. */
export function flowDirection(field: FlowField, cell: number): number {
  const state = deferred.get(field);
  if (!state) return field.dirs[cell];
  const { dirs, layer, off, cache } = state;
  let job = state.job;
  // No unvisited path can improve a distance at or below the heap minimum. Equal routes keep the first direction.
  if (!layer.cost[cell] || (job ? job.dist[cell] <= job.hd[0] : dirs[cell] !== DIR_NONE)) return dirs[cell];
  if (!job) {
    if (!cache) return field.dirs[cell];
    activate(field, cache);
    job = resume(field, state);
  }
  step(job, Infinity, layer, off, cell);
  if (!job.hs) field.dirs = dirs;
  return dirs[cell];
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

  private readonly snapshots = new Map<number, FlowLayer>();
  private readonly cache: SearchCache;
  private readonly jobs: Job[] = [];
  private readonly off: Int32Array;

  constructor(readonly w: number, readonly h: number, readonly layers: readonly FlowLayer[], options: Partial<FlowFieldOptions> = {}) {
    const limit = options.maxOnDemand;
    if (limit !== undefined && typeof limit !== 'number') throw new TypeError('maxOnDemand must be a number');
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 0)) {
      throw new RangeError('maxOnDemand must be a non-negative integer');
    }
    this.cache = { pool: [], active: new Set(), limit: limit ?? DEFAULT_FLOW_FIELD_OPTIONS.maxOnDemand };
    this.n = w * h;
    this.options = { ...DEFAULT_FLOW_FIELD_OPTIONS, ...options };
    this.off = Int32Array.from(DIRX.map((dx, i) => dx + DIRY[i] * w));
  }

  /** Detached copy including queued searches. Materializes full directions for every on-demand field. */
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
      const hs = j.hd.length, capacity = Math.max(this.w * 4, hs);
      const hd = new Uint32Array(capacity), hc = new Int32Array(capacity);
      hd.set(j.hd);
      hc.set(j.hc);
      const job = { field, dirs: j.dirs?.slice() ?? field.dirs, dist: j.dist.slice(), hd, hc, hs, version: j.version };
      return job;
    });
    if (pending.size) throw new RangeError('snapshot must include all pending searches');
    for (const f of this.fields.values()) this.retire(f);
    this.cache.pool.length = 0;
    this.snapshots.clear();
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
    this.snapshots.clear();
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

  /** Finish the queued search or materialize the entire on-demand result at once. */
  finish(f: FlowField): void {
    const i = this.jobs.findIndex(j => j.field === f);
    if (i < 0) {
      if (deferred.get(f)?.cache === this.cache) complete.call(f);
      return;
    }
    this.finishJob(i);
  }

  private finishJob(i: number): void {
    const job = this.jobs[i];
    step(job, Infinity, this.layers[job.field.layer], this.off);
    this.done(job);
    this.jobs.splice(i, 1);
  }

  /**
   * Make a queued result available immediately through flowDirection. Reading dirs or saving completes the search.
   * Falls back to finish without a layer snapshot, after exposing the first partial array,
   * for restored jobs and for searches spanning a map edit.
   */
  finishOnDemand(f: FlowField): void {
    const i = this.jobs.findIndex(j => j.field === f);
    if (i < 0) return;
    const job = this.jobs[i], layer = this.layers[f.layer];
    // Restored jobs lack the seed order at search start, and a cross-version prefix cannot be replayed.
    if (!layer.snapshot || !job.restartSeeds || job.version !== this.version || !job.hs) {
      this.finishJob(i);
      return;
    }
    let snapshot = this.snapshots.get(f.layer);
    if (!snapshot) {
      snapshot = layer.snapshot();
      this.snapshots.set(f.layer, snapshot);
    }
    // A refresh supersedes the previous result even when nobody ever requested its full directions.
    const previous = deferred.get(f);
    if (previous) release(f, previous);
    activate(f, this.cache);
    this.jobs.splice(i, 1);
    deferred.set(f, { job, layer: snapshot, seeds: job.restartSeeds, dirs: job.dirs, w: this.w, off: this.off, cache: this.cache });
    Object.defineProperty(f, 'dirs', { get: complete, set: replaceDirs });
    f.version = job.version;
    f.pending = false;
  }

  /** Call once per simulation step: advance queued searches, refresh outdated fields, evict unused ones. */
  maintain(tick: number): void {
    const o = this.options;
    let budget = o.budget;
    while (budget > 0 && this.jobs.length) {
      const job = this.jobs[0];
      budget = step(job, budget, this.layers[job.field.layer], this.off);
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
          this.retire(f);
          this.fields.delete(k);
        }
      }
    }
  }

  private retire(f: FlowField): void {
    f.dead = true;
    const state = deferred.get(f);
    if (state) {
      if (state.job) compact(f);
      state.cache = undefined;
    } else if (f.pending) {
      // Detach the first buffer's getter from the abandoned search on restore.
      void f.dirs;
    }
  }

  private trackBuffer(job: Job): void {
    // A caller holding the first search's partial array must see it filled in at synchronous completion.
    Object.defineProperty(job.field, 'dirs', {
      get() {
        job.restartSeeds = undefined;
        job.field.dirs = job.dirs;
        return job.dirs;
      },
      set: replaceDirs,
    });
  }

  private start(f: FlowField, dirs: Uint8Array): void {
    this.computed++;
    const job = createJob(f, dirs, f.seeds, this.version, this.w, this.cache.pool);
    if (this.cache.limit && this.layers[f.layer].snapshot) {
      // The seed array belongs to the caller and may be reused before synchronous completion.
      job.restartSeeds = f.seeds.slice();
      if (f.pending) this.trackBuffer(job);
    }
    f.pending = true;
    this.jobs.push(job);
  }

  private done(job: Job): void {
    const f = job.field;
    f.dirs = job.dirs;
    f.version = job.version;
    f.pending = false;
    recycle(this.cache.pool, job);
  }
}

/** Advance one search by at most `budget` heap pops; returns the budget left. */
function step(job: Job, budget: number, layer: FlowLayer, off: Int32Array, target = -1): number {
  const cost = layer.cost, dist = job.dist;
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
    if (c === target) break;
  }
  job.hs = hs;
  return budget;
}

/**
 * Column march: measuring a narrow place. At a point of the trail, find the shortest cross-section with a large
 * obstacle on both sides, each blocking its whole wing, and give the width across the route on each side and the
 * direction of the cross-section. A place with an obstacle on one side only, or one that leaves the wing tip free
 * (the wings can pass round it), is not a narrow place. A long wall blocks its wing however thin it is, and where no
 * narrow place is found, what stands beside the route is still recorded, side by side, so that ranks keep clear of it.
 * Scattered obstacles (single trees, boulders, pillars) are porous ground that every ray here passes through: only a
 * passage bounded by continuous obstacles narrows the column. Also how far the end of a rank reaches along its own
 * line, and how it stays on the end of a wall it wheels round.
 */
import { dmath, smooth } from '@pocketrts/determinism';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { flowDirection } from './flowfield.js';
import type { March, MarchCrossSection, MarchGround, MarchRules } from './marchTypes.js';

/** The four directions a cross-section is looked for in (east–west, the two diagonals, north–south), two numbers each. */
const AXES = [1, 0, Math.SQRT1_2, Math.SQRT1_2, 0, 1, -Math.SQRT1_2, Math.SQRT1_2];
/** A direction whose cosine with the direction of travel exceeds this is not used: it runs along the route, not across it. */
const AXIS_PAR = 0.8;

/**
 * Result of `chokeAt`: width across the route on each side (R on the right of travel), the cross-section's direction
 * (pointing right of travel), whether a narrow place was found (1 or 0), and whether the ground gave the
 * cross-section itself (1 or 0).
 */
export const CHOKE = { L: 0, R: 0, ax: 0, ay: 0, has: 0, own: 0 };

/** Set `CHOKE` to "no narrow place": both sides as wide as where nothing was measured. */
export function chokeClear(g: March): void {
  CHOKE.L = CHOKE.R = g.open;
  CHOKE.ax = CHOKE.ay = CHOKE.has = CHOKE.own = 0;
}

/** Nobody can stand in cell (cx, cy): solid, or off the map. */
function solidCell(gr: MarchGround, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= gr.w || cy >= gr.h) return true;
  return gr.solid(cy * gr.w + cx);
}

/** Set by `rayHit` when it returns a distance: the solid cell that was hit. */
let HIT_X = 0, HIT_Y = 0;

/** Distance from (x, y) along the unit vector (dx, dy) to the first solid cell; −1 when there is none within `max`. */
function rayHit(gr: MarchGround, x: number, y: number, dx: number, dy: number, max: number): number {
  const T = gr.cellSize;
  let cx = Math.floor(x / T), cy = Math.floor(y / T);
  HIT_X = cx;
  HIT_Y = cy;
  if (solidCell(gr, cx, cy)) return 0;
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
  let tx = dx !== 0 ? ((dx > 0 ? (cx + 1) * T : cx * T) - x) / dx : Infinity;
  let ty = dy !== 0 ? ((dy > 0 ? (cy + 1) * T : cy * T) - y) / dy : Infinity;
  const ddx = dx !== 0 ? T / Math.abs(dx) : Infinity, ddy = dy !== 0 ? T / Math.abs(dy) : Infinity;
  for (;;) {
    let d: number;
    if (Math.abs(tx - ty) < 1e-6) {
      // Exactly through a cell corner: blocked when either cell beside it is solid
      d = tx;
      if (d > max) return -1;
      if (solidCell(gr, cx + sx, cy)) {
        HIT_X = cx + sx;
        HIT_Y = cy;
        return d;
      }
      if (solidCell(gr, cx, cy + sy)) {
        HIT_X = cx;
        HIT_Y = cy + sy;
        return d;
      }
      cx += sx;
      cy += sy;
      tx += ddx;
      ty += ddy;
    } else if (tx < ty) {
      d = tx;
      cx += sx;
      tx += ddx;
    } else {
      d = ty;
      cy += sy;
      ty += ddy;
    }
    if (d > max) return -1;
    if (solidCell(gr, cx, cy)) {
      HIT_X = cx;
      HIT_Y = cy;
      return d;
    }
  }
}

/** Scratch for `porousCell`: a stamp per cell of the window searched, and the cells still to visit. */
let SEEN = new Int32Array(0), STAMP = 0, QUEUE = new Int32Array(0);

/**
 * Whether the solid cell (cx, cy) belongs to porous ground for the column: something it passes on both sides, its
 * members each by the side nearest them, rather than something that bounds its way. The obstacle is the solid cells
 * joined to this one (diagonal neighbours included); it is porous when it is narrower than the column marches wide
 * (`March.width`) both ways and does not join the map's edge or anything longer: a tree, a rock, a pillar, and the
 * piece of wall between two gates. The lane lies over it, and the column keeps its lane: what lies in its way then
 * splits the one way into several, as the trees of a forest do, and gates within the column's width are gone through
 * side by side. Anything as wide as the column or wider bounds the lane, and the column goes round it, or through
 * the one opening on its route, as a whole. A single cell is porous for the narrowest column too.
 */
export function porousCell(gr: MarchGround, g: March, cx: number, cy: number): boolean {
  // The search keeps within a window of the obstacle's largest size either way: reaching the window's edge, or
  // spreading further than that in all, the obstacle is too large
  const n = Math.max(1, Math.ceil(g.width / gr.cellSize - 1e-9) - 1), side = 2 * n + 1, size = side * side;
  if (SEEN.length < size) {
    SEEN = new Int32Array(size);
    QUEUE = new Int32Array(size);
  }
  if (++STAMP === 0x7fffffff) {
    SEEN.fill(0);
    STAMP = 1;
  }
  let x0 = cx, x1 = cx, y0 = cy, y1 = cy, head = 0, id = cy * gr.w + cx;
  SEEN[n * side + n] = STAMP;
  QUEUE[0] = n * side + n;
  PORE_SIDE = side;
  PORE_CELLS = 1;
  while (head < PORE_CELLS) {
    const q = QUEUE[head++], qx = (q % side) - n, qy = ((q / side) | 0) - n;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!(dx || dy)) continue;
        const wx = qx + dx, wy = qy + dy, inside = wx >= -n && wx <= n && wy >= -n && wy <= n;
        if (inside && SEEN[(wy + n) * side + wx + n] === STAMP) continue;
        const x = cx + wx, y = cy + wy;
        if (x < 0 || y < 0 || x >= gr.w || y >= gr.h) return false;
        if (!gr.solid(y * gr.w + x)) continue;
        if (!inside) return false;
        SEEN[(wy + n) * side + wx + n] = STAMP;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        if (x1 - x0 >= n || y1 - y0 >= n) return false;
        if (y * gr.w + x < id) id = y * gr.w + x;
        QUEUE[PORE_CELLS++] = (wy + n) * side + wx + n;
      }
    }
  }
  // (one the column cannot pass on both sides bounds its way like anything larger)
  return PORE_CELLS === 1 || !barred(g, id);
}

/** Per march: the obstacles narrower than the column that it still cannot pass on both sides (`bar`), by their lowest cell, for the goal and the flow field they were found with. */
const BARRED = new WeakMap<March, { cell: number; version: number; ids: Set<number> }>();

/** Whether the obstacle whose lowest cell is `id` was found to bound the march's way (`bar`). */
function barred(g: March, id: number): boolean {
  const b = BARRED.get(g);
  return !!b && b.cell === g.destCell && b.version === (g.field ? g.field.version : -1) && b.ids.has(id);
}

/**
 * The obstacle whose lowest cell is `id` bounds the march's way from now on, small as it is: one of its sides is no
 * way on for the column (`wayBeyond`), so nobody has the shorter way round by that side and the whole column passes
 * on the other, as round a wall end. Holds for the march's goal and flow field as they are.
 */
function bar(g: March, id: number): void {
  const version = g.field ? g.field.version : -1;
  let b = BARRED.get(g);
  if (!b || b.cell !== g.destCell || b.version !== version) BARRED.set(g, b = { cell: g.destCell, version, ids: new Set() });
  if (!b.ids.has(id)) {
    BAR_NEW.add(g);
    if (PORE_G === g) nextPoreStamp();
  }
  b.ids.add(id);
}

/** Whether `bar` has barred an obstacle for march g since this was last asked: what was measured through that obstacle before no longer holds. */
export function barredNew(g: March): boolean {
  return BAR_NEW.delete(g);
}

/** The marches `bar` has barred an obstacle for since `barredNew` was last asked. Kept per march, so that what one march found never reaches another, nor a march of another simulation. */
const BAR_NEW = new WeakSet<March>();

/**
 * Forget what was found for march g (`bar`, `barredNew`, `wayBeyond`): called when a march is set going, which may
 * reuse a march that has ended. Its keys (goal cell, flow field version, obstacle) can recur in the new march, which
 * must find everything afresh, as a new march would, so that the same orders give the same bits however the marches
 * were handed out.
 */
export function forgetMarch(g: March): void {
  BARRED.delete(g);
  BAR_NEW.delete(g);
  BEYOND.delete(g);
}

/** The connected cells in QUEUE (a partial set on early rejection) and the side of their search window. */
let PORE_CELLS = 0, PORE_SIDE = 1;

/** The most obstacles `gapsAt` tells of on one side. */
export const GAPS_MAX = 3;
/**
 * Result of `gapsAt`: how many obstacles, and per obstacle the stretch of the line it covers (`a` to `b`, distances
 * from the point), the middle of the whole obstacle measured along the line (`m`: a member standing nearer the point
 * than that has the shorter way round on this side of it, one further out on the far side), and a number that tells
 * the obstacle from others (`id`), and how wide the free ground beyond it is, up to the next obstacle of any kind or
 * the end of the line (`free`; none where the far side is no way on, see `wayBeyond`). `beside` tells whether the point is level with the
 * obstacle (the obstacle reaches both ahead of the line and behind it), not before or behind it, where the line only
 * runs along its face. `end` is where the line
 * ended: at an obstacle that bounds the way there (`wall`), or where it was followed to.
 */
export const GAPS = { n: 0, end: 0, wall: false, a: new Float64Array(GAPS_MAX), b: new Float64Array(GAPS_MAX), m: new Float64Array(GAPS_MAX), id: new Float64Array(GAPS_MAX), free: new Float64Array(GAPS_MAX), beside: new Uint8Array(GAPS_MAX) };

/**
 * What `wayBeyond` found per march, by goal, flow field and obstacle, at most `BEYOND_MAX` of them. Kept on the march
 * itself: the keys (a goal cell, a flow field's version, an obstacle's lowest cell) are the same on another map or in
 * another simulation, which must not read what this one found, nor have it forgotten sooner.
 */
const BEYOND = new WeakMap<March, Map<string, number>>();
const BEYOND_MAX = 4096;

/** Save alongside the March object. Preserve Infinity in passage widths when serializing. */
export interface MarchMemory {
  barred: { cell: number; version: number; ids: number[] } | null;
  changed: boolean;
  beyond: [string, number][];
}

export function exportMarchMemory(g: March): MarchMemory {
  const b = BARRED.get(g);
  return {
    barred: b ? { cell: b.cell, version: b.version, ids: [...b.ids] } : null,
    changed: BAR_NEW.has(g),
    beyond: [...(BEYOND.get(g) ?? [])],
  };
}

export function restoreMarchMemory(g: March, memory: MarchMemory): void {
  const b = memory.barred;
  forgetMarch(g);
  if (b) BARRED.set(g, { cell: b.cell, version: b.version, ids: new Set(b.ids) });
  if (memory.changed) BAR_NEW.add(g);
  if (memory.beyond.length) BEYOND.set(g, new Map(memory.beyond));
}

/** How wide the passage through the free cell (cx, cy) is, the least over the four directions a line of free cells through it runs in, no more than `cap`. */
export function passageWidth(gr: MarchGround, cx: number, cy: number, cap: number): number {
  const T = gr.cellSize;
  let least = cap;
  for (let a = 0; a < 4; a++) {
    const ax = a === 1 ? 0 : 1, ay = a === 0 ? 0 : a === 3 ? -1 : 1, unit = a < 2 ? T : T * Math.SQRT2, most = Math.ceil(cap / unit);
    let run = 1;
    for (let sg = -1; sg <= 1; sg += 2) for (let k = 1; run < most && !solidCell(gr, cx + sg * k * ax, cy + sg * k * ay); k++) run++;
    if (run * unit < least) least = run * unit;
  }
  return least;
}

/**
 * How wide a way on the far side of an obstacle is for the column, at the most (Infinity: as wide as it looks along
 * the line that met it; 0: none). From the point (px, py) beyond the obstacle the goal's flow field is followed
 * until it is past the obstacle (further along the heading (hx, hy) than `fore`, measured from (x, y)): the far side
 * is a way where that leads on past the obstacle on its far side, not back round its rear end (behind `aft`) to
 * the side the column is on, and it is as wide as the narrowest place on that stretch: a line across the trail does
 * not see a rock further on that leaves only a slit. Found once per obstacle (`id`), side and goal, so that it is
 * the same all along the trail.
 */
function wayBeyond(gr: MarchGround, g: March, x: number, y: number, px: number, py: number, hx: number, hy: number, aft: number, fore: number, cells: number, id: number, side: number): number {
  const f = g.field;
  if (!f || f.pending) return Infinity;
  let mine = BEYOND.get(g);
  if (!mine) BEYOND.set(g, mine = new Map());
  const key = `${g.destCell}:${f.version}:${id}:${side}`, known = mine.get(key);
  if (known !== undefined) return known;
  const T = gr.cellSize;
  let wide = Infinity, cx = Math.floor(px / T), cy = Math.floor(py / T);
  for (let k = 0; ; k++) {
    const along = ((cx + 0.5) * T - x) * hx + ((cy + 0.5) * T - y) * hy;
    if (along > fore + T / 2) break;
    if (k > 3 * cells + 6 || along < aft - T || solidCell(gr, cx, cy)) {
      wide = 0;
      break;
    }
    const d = flowDirection(f, cy * gr.w + cx), w = passageWidth(gr, cx, cy, g.width);
    if (w < wide) wide = w;
    if (d === DIR_HERE) break;
    if (d === DIR_NONE) {
      wide = 0;
      break;
    }
    cx += DIRX[d];
    cy += DIRY[d];
  }
  if (wide >= g.width) wide = Infinity;
  if (mine.size > BEYOND_MAX) mine.clear();
  mine.set(key, wide);
  return wide;
}

/**
 * The obstacles of porous ground (`porousCell`) that the line from (x, y) along the unit vector (dx, dy) crosses
 * within `reach`, short of the first continuous obstacle, into `GAPS`: what the column passes on both sides and its
 * ranks part round. An obstacle of a single cell (a tree) is left out: the members whose places it lies under step
 * round it and the rank stays as it is. A way beyond an obstacle narrower than two cells' worth (twice `chokeMin`,
 * half the column's width at the most) is no way for a block of the column: the obstacle then bounds the column's
 * way from now on (`bar`), and is not among those the line crosses the next time. (hx, hy) is the heading there.
 */
export function gapsAt(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, dx: number, dy: number, hx: number, hy: number, reach: number): void {
  const T = gr.cellSize;
  GAPS.n = 0;
  // (the line is followed a column's width further than obstacles are taken from, to tell how wide the way beyond
  // the outermost of them is)
  const most = reach + g.width;
  GAPS.end = most;
  GAPS.wall = false;
  let s = 0;
  for (let guard = 0; guard < 256 && s < most; guard++) {
    const d = rayHit(gr, x + dx * s, y + dy * s, dx, dy, most - s);
    if (d < 0) break;
    if (s + d > reach && !GAPS.n) {
      GAPS.end = reach;
      break;
    }
    const cx = HIT_X, cy = HIT_Y;
    if (!porousKnown(gr, g, cx, cy, true)) {
      GAPS.end = s + d;
      GAPS.wall = true;
      break;
    }
    const px = x + dx * (s + d), py = y + dy * (s + d);
    const ex = dx > 0 ? ((cx + 1) * T - px) / dx : dx < 0 ? (cx * T - px) / dx : Infinity;
    const ey = dy > 0 ? ((cy + 1) * T - py) / dy : dy < 0 ? (cy * T - py) / dy : Infinity;
    const from = s + d, to = from + (ex < ey ? ex : ey);
    s = to + T * 1e-6;
    if (PORE_CELLS < 2) continue;
    // The whole obstacle along the line: the corners of its cells furthest either way, and its lowest cell
    const n = (PORE_SIDE - 1) / 2;
    let lo = Infinity, hi = -Infinity, id = Infinity, fore = -Infinity, aft = Infinity, x0 = cx, x1 = cx, y0 = cy, y1 = cy;
    for (let k = 0; k < PORE_CELLS; k++) {
      const q = QUEUE[k], qx = cx + (q % PORE_SIDE) - n, qy = cy + ((q / PORE_SIDE) | 0) - n;
      if (qy * gr.w + qx < id) id = qy * gr.w + qx;
      if (qx < x0) x0 = qx;
      if (qx > x1) x1 = qx;
      if (qy < y0) y0 = qy;
      if (qy > y1) y1 = qy;
      const p = (qx * T - x) * dx + (qy * T - y) * dy, ax = dx * T, ay = dy * T;
      const p0 = p + (ax < 0 ? ax : 0) + (ay < 0 ? ay : 0), p1 = p + (ax > 0 ? ax : 0) + (ay > 0 ? ay : 0);
      if (p0 < lo) lo = p0;
      if (p1 > hi) hi = p1;
      // (along the heading: how far the obstacle reaches ahead of the point and behind it)
      const t = (qx * T - x) * hx + (qy * T - y) * hy, bx = hx * T, by = hy * T;
      const t0 = t + (bx < 0 ? bx : 0) + (by < 0 ? by : 0), t1 = t + (bx > 0 ? bx : 0) + (by > 0 ? by : 0);
      if (t0 < aft) aft = t0;
      if (t1 > fore) fore = t1;
    }
    const last = GAPS.n - 1;
    // (the same obstacle again, however far out: its stretch is all of it that the line crosses)
    if (last >= 0 && GAPS.id[last] === id) {
      GAPS.b[last] = to;
      continue;
    }
    // (another one beyond where obstacles are taken from: it bounds the way beyond the last)
    if (from > reach || GAPS.n >= GAPS_MAX) {
      GAPS.end = from;
      GAPS.wall = from > reach;
      break;
    }
    GAPS.a[GAPS.n] = from;
    GAPS.b[GAPS.n] = to;
    GAPS.m[GAPS.n] = (lo + hi) / 2;
    GAP_AFT[GAPS.n] = aft;
    GAP_FORE[GAPS.n] = fore;
    GAP_CELLS[GAPS.n] = (x1 - x0 > y1 - y0 ? x1 - x0 : y1 - y0) + 1;
    GAPS.beside[GAPS.n] = aft < -T / 4 && fore > T / 4 ? 1 : 0;
    GAPS.id[GAPS.n++] = id;
  }
  const least = 2 * M.chokeMin < g.width / 2 ? 2 * M.chokeMin : g.width / 2, side = dx > 0 || (dx === 0 && dy > 0) ? 1 : 0;
  for (let i = 0; i < GAPS.n; i++) {
    const next = i + 1 < GAPS.n ? GAPS.a[i + 1] : GAPS.end;
    let free = next > GAPS.b[i] ? next - GAPS.b[i] : 0;
    if (free > 0) {
      // (from the middle of the way beyond it, within the column's width of the obstacle)
      const at = GAPS.b[i] + (free < g.width ? free : g.width) / 2, wide = wayBeyond(gr, g, x, y, x + dx * at, y + dy * at, hx, hy, GAP_AFT[i], GAP_FORE[i], GAP_CELLS[i], GAPS.id[i], side);
      if (wide < free) free = wide;
    }
    GAPS.free[i] = free < least - T * 1e-3 ? 0 : free;
    if (GAPS.free[i] <= 0 && g.field && !g.field.pending) bar(g, GAPS.id[i]);
  }
}

/** Scratch for `gapsAt`, per obstacle: how far it reaches behind the point and ahead of it along the heading, and how many cells long it is. */
const GAP_AFT = new Float64Array(GAPS_MAX), GAP_FORE = new Float64Array(GAPS_MAX), GAP_CELLS = new Int32Array(GAPS_MAX);

/**
 * Distance from (x, y) along the unit vector (dx, dy) to the first solid cell of a continuous obstacle, passing
 * through porous ground (`porousCell`); −1 when there is none within `max`. `HIT_X`, `HIT_Y` are then that cell.
 */
function wallHit(gr: MarchGround, g: March, x: number, y: number, dx: number, dy: number, max: number): number {
  const T = gr.cellSize;
  let s = 0;
  for (let guard = 0; guard < 256; guard++) {
    const d = rayHit(gr, x + dx * s, y + dy * s, dx, dy, max - s);
    if (d < 0) return -1;
    if (!porousKnown(gr, g, HIT_X, HIT_Y)) return s + d;
    // On through the porous cell: from where the ray enters it to where it leaves it
    const px = x + dx * (s + d), py = y + dy * (s + d);
    const ex = dx > 0 ? ((HIT_X + 1) * T - px) / dx : dx < 0 ? (HIT_X * T - px) / dx : Infinity;
    const ey = dy > 0 ? ((HIT_Y + 1) * T - py) / dy : dy < 0 ? (HIT_Y * T - py) / dy : Infinity;
    s += d + (ex < ey ? ex : ey) + T * 1e-6;
    if (s >= max) return -1;
  }
  return -1;
}

/**
 * What the rays and clearance samples found per cell (wall, single cell or larger porous obstacle) as the probe
 * walks on: valid for one walk of the probe (`porousWalk`).
 */
let PORE_KNOWN = new Int32Array(0), PORE_WAS = new Uint8Array(0), PORE_STAMP = 0;
let PORE_G: March | null = null, PORE_GR: MarchGround | null = null;
let PORE_VERSION = -1;
/** Scratch for `besideWalk`: a stamp per map cell it has looked at in this call. */
let WALK_SEEN = new Int32Array(0), WALK_STAMP = 0;

/** Width, goal and ground stay fixed during one probe walk. A new field version or bar changes which
 * obstacles can be passed on both sides. Measurements outside the walk must read the ground afresh. */
export function porousWalk(gr: MarchGround, g: March): void {
  PORE_G = g;
  PORE_GR = gr;
  PORE_VERSION = g.field?.version ?? -1;
  nextPoreStamp();
}

export function endPorousWalk(): void {
  PORE_G = null;
  PORE_GR = null;
}

function nextPoreStamp(): void {
  if (++PORE_STAMP === 0x7fffffff) {
    PORE_KNOWN.fill(0);
    PORE_STAMP = 1;
  }
}

/** Only a gap measurement needs the actual cells of a multi-cell obstacle in QUEUE. */
function porousKnown(gr: MarchGround, g: March, cx: number, cy: number, cells = false): boolean {
  if (cx < 0 || cy < 0 || cx >= gr.w || cy >= gr.h) return false;
  if (PORE_G !== g || PORE_GR !== gr) return porousCell(gr, g, cx, cy);
  const size = gr.w * gr.h;
  if (PORE_KNOWN.length < size) {
    PORE_KNOWN = new Int32Array(size);
    PORE_WAS = new Uint8Array(size);
  }
  const version = g.field?.version ?? -1;
  if (version !== PORE_VERSION) {
    PORE_VERSION = version;
    nextPoreStamp();
  }
  const c = cy * gr.w + cx;
  if (PORE_KNOWN[c] === PORE_STAMP) {
    const kind = PORE_WAS[c];
    if (!kind) return false;
    if (kind === 1) PORE_CELLS = 1;
    else if (cells) return porousCell(gr, g, cx, cy);
    return true;
  }
  const was = porousCell(gr, g, cx, cy);
  // An early rejection already proves that every solid cell reached belongs to the same wall.
  const n = (PORE_SIDE - 1) / 2, kind = was ? Math.min(2, PORE_CELLS) : 0;
  for (let k = 0; k < PORE_CELLS; k++) {
    const q = QUEUE[k], at = c + (q % PORE_SIDE) - n + (((q / PORE_SIDE) | 0) - n) * gr.w;
    PORE_KNOWN[at] = PORE_STAMP;
    PORE_WAS[at] = kind;
  }
  return was;
}

/** The cell at the trailing edge of a rank projected on one axis. On a grid line take the cell ahead. */
function trailingCell(at: number, half: number, dir: number, size: number): number {
  return dir < 0 ? Math.ceil((at + half) / size) - 1 : Math.floor((at - half) / size);
}

/** Length already checked from the trailing edge along each solid row and column in one walk. */
let ROW_RUN = new Int32Array(0), COL_RUN = new Int32Array(0);

/** Whether the wall continues from the rank's trailing edge to this cell. Check only the part not yet seen. */
function wallAlong(gr: MarchGround, cx: number, cy: number, back: number, column: boolean, index: number): boolean {
  const runs = column ? COL_RUN : ROW_RUN, end = column ? cy : cx, step = end < back ? -1 : 1;
  const length = Math.abs(end - back);
  while (runs[index] < length) {
    const i = back + step * runs[index];
    if (!solidCell(gr, column ? cx : i, column ? i : cy)) return false;
    runs[index]++;
  }
  return true;
}

/** Result of `besideWalk`: how far the walk has to turn to the right, and to the left, to keep clear of what stands beside it (radians, 0: nothing there). */
export const BESIDE = { right: 0, left: 0, both: false };

/**
 * What stands beside the straight walk from (x, y) along the unit vector (dx, dy) for `len` and up to `clear`
 * past its end (the waypoint may lie just short of the corner the route then rounds), nearer than `clear` to
 * its line and ahead of its start: for each side the turn that takes the walk past it at `clear`, into `BESIDE`
 * (an obstacle on the left asks for a turn to the right). Of an obstacle the start is already nearer to than `clear`,
 * the turn is the one that brings the walk no nearer. A wall the walk leaves clear by the waypoint asks for no
 * turn where it runs alongside the whole rank. Only continuous obstacles count: porous ground (`porousCell`)
 * lies under the column's lane. `BESIDE.both` is whether anything solid, porous or not, stands that near on both sides,
 * counting what the start has passed by less than `clear` as well (the jambs of a gate it has just come through).
 * In that case the probe keeps its course and both turns are zero.
 */
export function besideWalk(gr: MarchGround, g: March, x: number, y: number, dx: number, dy: number, len: number, clear: number): void {
  const T = gr.cellSize, half = T / 2, n = Math.ceil(clear / half), mw = gr.w, mh = gr.h;
  // The back edge of the rank projected along each wall. A jamb still alongside part of the rank
  // counts as a corner until the whole rank is past it.
  const backX = trailingCell(x, Math.abs(g.phy) * clear, dx, T);
  const backY = trailingCell(y, Math.abs(g.phx) * clear, dy, T);
  // Only walls we are walking away from need a run. They are all on the same side of each axis and
  // within `clear` of the start, so their distance in cells identifies the row or column.
  const startX = Math.floor(x / T), startY = Math.floor(y / T);
  if (COL_RUN.length <= n) {
    COL_RUN = new Int32Array(n + 1);
    ROW_RUN = new Int32Array(n + 1);
  }
  COL_RUN.fill(0, 0, n + 1);
  ROW_RUN.fill(0, 0, n + 1);
  let right = 0, left = 0, onLeft = false, onRight = false;
  // (the samples are half a cell apart, so most cells are met several times: what a cell adds depends on the cell
  // alone, and it is looked at only the first time)
  if (++WALK_STAMP === 0x7fffffff) {
    WALK_SEEN.fill(0);
    WALK_STAMP = 1;
  }
  if (WALK_SEEN.length < mw * mh) WALK_SEEN = new Int32Array(mw * mh);
  for (let s = -clear; s <= len + clear; s += half) {
    const sx = x + dx * s, sy = y + dy * s;
    for (let k = -n; k <= n; k++) {
      const cx = Math.floor((sx - dy * k * half) / T), cy = Math.floor((sy + dx * k * half) / T);
      if (cx >= 0 && cy >= 0 && cx < mw && cy < mh) {
        const c = cy * mw + cx;
        if (WALK_SEEN[c] === WALK_STAMP) continue;
        WALK_SEEN[c] = WALK_STAMP;
        if (!gr.solid(c)) continue;
      }
      // (the point of the cell nearest the walk's start)
      const qx = (x < cx * T ? cx * T : x > (cx + 1) * T ? (cx + 1) * T : x) - x, qy = (y < cy * T ? cy * T : y > (cy + 1) * T ? (cy + 1) * T : y) - y;
      const along = qx * dx + qy * dy, off = qx * dy - qy * dx, side = off < 0 ? -off : off;
      if (along <= -clear || side >= clear) continue;
      // (off > 0: the point lies to the left of the walk, y pointing down)
      if (off > 0) onLeft = true;
      else onRight = true;
      // Even a porous cell on the second side rules out a turn.
      if (onLeft && onRight) {
        BESIDE.both = true;
        BESIDE.left = BESIDE.right = 0;
        return;
      }
      if (along <= 0 || porousKnown(gr, g, cx, cy)) continue;
      // Coming out of a bend the probe can already be walking away from the wall beside it. If the
      // waypoint gives the whole rank room, let it walk there: steering round each cell of the same face
      // as if it were another corner would turn the column back across its own heading.
      if (qx * dx < 0 && Math.abs(qx - dx * len) >= clear && wallAlong(gr, cx, cy, backY, true, Math.abs(cx - startX))) continue;
      if (qy * dy < 0 && Math.abs(qy - dy * len) >= clear && wallAlong(gr, cx, cy, backX, false, Math.abs(cy - startY))) continue;
      const far = Math.sqrt(along * along + side * side);
      // (the tangent from the start to the circle of `clear` about the point, against the direction to the point)
      const turn = (far > clear ? dmath.atan2(clear, Math.sqrt(far * far - clear * clear)) : Math.PI / 2) - dmath.atan2(side, along);
      if (off > 0) {
        if (turn > right) right = turn;
      } else if (turn > left) left = turn;
    }
  }
  BESIDE.right = right;
  BESIDE.left = left;
  BESIDE.both = false;
}

/**
 * Distance from the trail point (x, y) along (dx, dy) to an obstacle; −1 when the obstacle does not block this whole
 * wing: it must run on from where it was hit out to the wing tip (half the column's width, at least `chokeMin`).
 * It is sampled every half cell, the first sample a quarter cell in, so every cell is looked at twice and a gap one
 * cell wide is not missed. An obstacle thinner than that still counts when it is a wall
 * (`wallRuns`): otherwise a corridor between thin walls is not measured across, only along a diagonal where the
 * walls happen to be thick enough, and passes for as wide as that diagonal is long.
 */
function wallAt(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, dx: number, dy: number): number {
  const T = gr.cellSize;
  const d = wallHit(gr, g, x, y, dx, dy, g.width);
  if (d < 0) return -1;
  const run = Math.max(M.chokeMin, g.width / 2 - d);
  for (let k = T / 4; k <= run; k += T / 2) {
    const px = x + dx * (d + k), py = y + dy * (d + k);
    if (!solidCell(gr, Math.floor(px / T), Math.floor(py / T))) return wallRuns(gr, g, M, x + dx * (d + T / 2), y + dy * (d + T / 2), -dy, dx) ? d : -1;
  }
  return d;
}

/**
 * Whether the obstacle holding (x, y) is a wall: it runs on along (ux, uy) and against it, the two ways together for
 * at least half the column's width (at least `chokeMin`), sampled every half cell. However thin, such a wall blocks
 * its wing as a thick obstacle does: nobody walks round it to keep a place on its far side.
 */
function wallRuns(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, ux: number, uy: number): boolean {
  const T = gr.cellSize;
  if (!solidCell(gr, Math.floor(x / T), Math.floor(y / T))) return false;
  const need = Math.max(M.chokeMin, g.width / 2);
  let len = 0;
  for (let sg = -1; sg <= 1; sg += 2) {
    for (let k = T / 2; len < need; k += T / 2) {
      const px = x + ux * sg * k, py = y + uy * sg * k;
      if (!solidCell(gr, Math.floor(px / T), Math.floor(py / T))) break;
      len += T / 2;
    }
  }
  return len >= need;
}

/**
 * Measure the narrow place at trail point (x, y), travelling in direction (tx, ty); the result goes to `CHOKE`. Among
 * four fixed directions, take the shortest line not parallel to the travel that hits a large obstacle both ways as
 * the cross-section: it follows the opening (parallel to the wall), not the heading of the column. Without such a line,
 * each side still records its own clearance. The widths are less the clearance `chokePad`,
 * and at a narrow place add up to less than `narrow` times the column's width.
 */
export function chokeAt(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, tx: number, ty: number, occupied?: MarchCrossSection): void {
  chokeClear(g);
  const section = gr.crossSection?.(x, y, tx, ty) ?? occupied;
  if (section) {
    CHOKE.own = 1;
    const { axisX, axisY, positive, negative } = section;
    const forward = -ty * axisX + tx * axisY >= 0;
    const r = forward ? positive : negative, l = forward ? negative : positive;
    if (r === Infinity && l === Infinity) return;
    // An unbounded wing has room for a whole rank to shift away from the other edge.
    CHOKE.R = r === Infinity ? g.open : Math.max(0, r - M.chokePad);
    CHOKE.L = l === Infinity ? g.open : Math.max(0, l - M.chokePad);
    if (r + l >= g.width * M.narrow) return;
    CHOKE.ax = forward ? axisX : -axisX;
    CHOKE.ay = forward ? axisY : -axisY;
    CHOKE.has = 1;
    return;
  }
  // A point on a solid cell measures nothing (a ray from it reads 0 both ways, which would pass for a narrow place of
  // no width in whichever direction is tried first). It gets there where the ground's own queries let the probe
  // through part of a cell that is solid on the grid; the points before and after it carry the width
  if (onSolid(gr, x, y)) return;
  let best = g.width * M.narrow;
  for (let a = 0; a < AXES.length; a += 2) {
    const ux = AXES[a], uy = AXES[a + 1];
    const dot = ux * tx + uy * ty;
    if (dot > AXIS_PAR || dot < -AXIS_PAR) continue;
    // The end on the right of travel counts as positive
    const sg = -ux * ty + uy * tx >= 0 ? 1 : -1, dx = ux * sg, dy = uy * sg;
    const dr = wallAt(gr, g, M, x, y, dx, dy);
    if (dr < 0 || dr >= best) continue;
    const dl = wallAt(gr, g, M, x, y, -dx, -dy);
    if (dl < 0 || dl + dr >= best) continue;
    best = dl + dr;
    CHOKE.R = Math.max(0, dr - M.chokePad);
    CHOKE.L = Math.max(0, dl - M.chokePad);
    CHOKE.ax = dx;
    CHOKE.ay = dy;
    CHOKE.has = 1;
  }
  if (CHOKE.has) return;
  // Without a narrow place, whatever stands within the column's width square to the travel
  // still counts on its own side: no direction of a narrow place goes with it, so ranks stay square to their heading
  const dr = wallHit(gr, g, x, y, -ty, tx, g.width), dl = wallHit(gr, g, x, y, ty, -tx, g.width);
  if (dr >= 0) CHOKE.R = Math.max(0, dr - M.chokePad);
  if (dl >= 0) CHOKE.L = Math.max(0, dl - M.chokePad);
}

/**
 * The room a line has that meets its first solid cell at distance d (−1: none within the column's width): that
 * distance less the clearance `chokePad`; as wide as where nothing was measured when nothing stands that way.
 */
function clear(g: March, M: MarchRules, d: number): number {
  return d < 0 ? g.open : Math.max(0, d - M.chokePad);
}

/** Result of `endAt`: the unit vector from the trail point towards the rank's end on that side, and the room along it. */
export const END = { x: 0, y: 0, room: 0 };
/** How far behind a rank's line (radians, seen from the trail point) an obstacle still holds the rank's end. */
const END_BACK = 0.6;
/** `endAt` looks for such an obstacle along lines this many radians apart. */
const END_STEP = 0.12;
/** A line this many radians short of the obstacle tells whether a wall face runs on from it. */
const END_NEAR = 0.02;
/** How many times `endAt` halves the angle when it turns a rank's half onto a wall face. */
const END_HALVE = 6;

// All ranks sample the same angles behind their ends.
const END_SAMPLES = Math.round(END_BACK / END_STEP);
const END_COS: number[] = [], END_SIN: number[] = [];
for (let i = 1; i < END_SAMPLES; i++) {
  const a = END_BACK * i / END_SAMPLES;
  END_COS[i] = dmath.cos(a);
  END_SIN[i] = dmath.sin(a);
}

/**
 * Where the end of a rank on one side reaches from the trail point (x, y), into `END`: along the unit vector (ex, ey)
 * (the cross-section on this side) as far as the first obstacle, except just past the end of a wall. There the line
 * has swept past the wall end, and the room along it jumps from the wall end to everything behind the wall, which is
 * not how a rank of people passes one: its end stays on the wall end while the rank wheels round it, then goes along
 * the wall's far face. So a wall up to `END_BACK` behind the line still holds the end: the further behind it lies,
 * the less. The rank's half on this side reaches no further than the wall's distance divided by that share, and lets
 * go where that reach is as much as what the line itself meets. Until then it turns back towards the wall end, by
 * the angle the wall end lies behind the line, less in proportion to how far the wall end is on its way to letting
 * go, so the half is back on the line by then. Where the wall has a far face, the half turns further, onto that face
 * at its reach, the more so the nearer the wall end still is to the line: the end of the rank is then on the wall.
 * @param sg 1 for the right end (turned back by a positive rotation), −1 for the left end.
 */
export function endAt(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, ex: number, ey: number, sg: number): void {
  const T = gr.cellSize, n = END_SAMPLES;
  END.x = ex;
  END.y = ey;
  // Along the line itself: what anything behind it is weighed against
  const d0 = wallHit(gr, g, x, y, ex, ey, g.width), ref = d0 < 0 ? g.width : d0;
  // The obstacle behind the line that counts: the one whose distance divided by its share is least, and less than
  // the distance along the line. How far behind the line it lies, and its share
  let best = ref, at = 0, hold = 0, d = d0, ox = 0, oy = 0;
  for (let i = 0; i < n; i++) {
    const a = END_BACK * i / n;
    if (i) {
      const c = END_COS[i], s = END_SIN[i] * sg;
      d = wallHit(gr, g, x, y, ex * c - ey * s, ex * s + ey * c, g.width);
    }
    if (d < 0) continue;
    const w = 1 - a / END_BACK;
    if (d < best * w) {
      best = d / w;
      at = a;
      hold = w;
      ox = HIT_X;
      oy = HIT_Y;
    }
    // The point of the cell hit that is nearest the trail point: at a wall end, its very corner
    const px = x < HIT_X * T ? HIT_X * T : x > (HIT_X + 1) * T ? (HIT_X + 1) * T : x;
    const py = y < HIT_Y * T ? HIT_Y * T : y > (HIT_Y + 1) * T ? (HIT_Y + 1) * T : y;
    const vx = px - x, vy = py - y, dist = Math.sqrt(vx * vx + vy * vy);
    if (dist < 1e-9 || dist >= best) continue;
    const b = dmath.atan2((ex * vy - ey * vx) * sg, ex * vx + ey * vy);
    if (b <= 0 || b >= END_BACK) continue;
    const v = 1 - b / END_BACK;
    if (dist < best * v) {
      best = dist / v;
      at = b;
      hold = v;
      ox = HIT_X;
      oy = HIT_Y;
    }
  }
  // An obstacle as near straight behind the trail point as that one is: the trail comes out of solid ground here (a
  // wall put up across it), no rank wheels round that, and holding its ends would pinch the column to nothing
  if (hold > 0 && wallHit(gr, g, x, y, -ey * sg, ex * sg, best * hold) >= 0) hold = 0;
  // Only a wall holds a rank's end. Round anything smaller the rank's wing passes on both sides, as it does where
  // narrow places are measured, and holding its end there would only squeeze the column behind every rock
  if (hold > 0) {
    let wall = false;
    for (let a = 0; a < AXES.length && !wall; a += 2) wall = wallRuns(gr, g, M, (ox + 0.5) * T, (oy + 0.5) * T, AXES[a], AXES[a + 1]);
    if (!wall) hold = 0;
  }
  if (hold <= 0) {
    END.room = clear(g, M, d0);
    return;
  }
  // How far the wall end is on its way from the line to where it lets the end go (where its distance divided by its
  // share reaches what the line itself meets), 0 to 1. The half's direction follows that and not the reach, which
  // grows without bound over the last stretch: it is back on the line when the wall end lets go, without a jump
  const rel = END_BACK * (1 - (best * hold) / ref), u = rel > 1e-9 && at < rel ? at / rel : 1, keep = 1 - smooth(u);
  let turn = at * (1 - u), room = turned(gr, g, M, x, y, ex, ey, sg, turn);
  if ((room < 0 || room > best) && at - END_NEAR > turn) {
    // The half does not meet anything within its reach yet. Where a line just short of the wall end does (the far
    // face of the wall), turn it back towards where it meets that at its reach, all the way while the wall end is
    // still near the line: the end of the rank is then on the wall. Halving the angle between a line that reaches
    // too far and one that does not
    let lo = turn, hi = at - END_NEAR;
    const far = turned(gr, g, M, x, y, ex, ey, sg, hi);
    if (far >= 0 && far <= best) {
      for (let i = 0; i < END_HALVE; i++) {
        const mid = (lo + hi) / 2, r = turned(gr, g, M, x, y, ex, ey, sg, mid);
        if (r >= 0 && r <= best) hi = mid;
        else lo = mid;
      }
      turn += (hi - turn) * keep;
    }
    room = turned(gr, g, M, x, y, ex, ey, sg, turn);
  }
  const r = (room < 0 || room > best ? best : room) - M.chokePad;
  END.room = r < 0 ? 0 : r;
}

/**
 * Turn the half of a rank along (ex, ey) from (x, y) back by `turn` radians, into `END.x`, `END.y`. Returns the
 * distance along it to the first solid cell of a continuous obstacle, −1 when there is none within the column's width.
 */
function turned(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, ex: number, ey: number, sg: number, turn: number): number {
  const c = dmath.cos(turn), s = dmath.sin(turn) * sg;
  END.x = ex * c - ey * s;
  END.y = ex * s + ey * c;
  return wallHit(gr, g, x, y, END.x, END.y, g.width);
}

/** Whether (x, y) is on a solid cell of the grid (or off the map). */
export function onSolid(gr: MarchGround, x: number, y: number): boolean {
  return solidCell(gr, Math.floor(x / gr.cellSize), Math.floor(y / gr.cellSize));
}

/**
 * Column march: the trail. Where the probe has walked is recorded as a point every `trailStep`, in a ring buffer
 * (`head` is the newest point, `rec` away from the probe). The ranks stand along the trail, each at a distance behind
 * the probe measured along it. Each point carries two kinds of width:
 *
 * - The width across the route on each side, as measured there, with the direction of the narrow place. Its envelope
 *   narrows gradually ahead of a narrow place (`narrowIn` per unit of travel) and widens gradually behind it
 *   (`narrowOut`); wherever a narrowing reaches, the direction of the narrow place it comes from goes with it. The
 *   probe goes by these widths, and they set the direction of the cross-section.
 * - The usable width on each side: the room along the cross-section itself, with an envelope of its own at the same
 *   rates. The ranks go by these.
 */
import { dmath, smooth } from '@pocketrts/determinism';
import { CHOKE, END, chokeAt, chokeClear, endAt, onSolid } from './marchChoke.js';
import type { March, MarchGround, MarchRules } from './marchTypes.js';

/**
 * Numbers per trail point: position, heading, width left and right across the route (after the envelope), direction
 * of the narrow place and where it comes from (0 none, 1 measured here, 2 carried over from a narrow place ahead or
 * behind), direction of the cross-section on the right of the trail, the cell the probe stood in and found passable
 * when it recorded the point (−1 none: laid out when forming up, or coasting while winding up), the widths measured
 * at the point itself (for redoing the envelope on a new route), the room left and right along the cross-section, the
 * usable width left and right (that room after its own envelope), whether the ground gave the cross-section there
 * itself, and the direction of the cross-section on the left of the trail (both directions point right of travel, and
 * they differ where one half of a rank stays on the end of a wall).
 */
export const TRAIL = 21;
const T_L = 4, T_R = 5, T_AX = 6, T_AY = 7, T_HAS = 8, T_LX = 9, T_LY = 10, T_CELL = 11, T_RL = 12, T_RR = 13;
const T_QL = 14, T_QR = 15, T_UL = 16, T_UR = 17, T_OWN = 18, T_LLX = 19, T_LLY = 20;
/**
 * A narrow place's direction is followed fully when its cosine with the line square to the heading is at least
 * `AXIS_ON`, and not at all below `AXIS_OFF`.
 */
const AXIS_ON = 0.45, AXIS_OFF = 0.15;
/** The most trail points kept: enough for the whole column at its longest. */
export const TRAIL_MAX = 2048;

/** Index in the buffer of trail point k (0 is the newest). */
function pt(g: March, k: number): number {
  return ((g.head + k) % g.cap) * TRAIL;
}

/**
 * Result of `trailAt`: a point of the trail, its heading, usable width left and right, and the direction of the
 * cross-section on the right of the trail (`lx`, `ly`) and on the left (`llx`, `lly`), both pointing right of travel.
 * A place `d` to the right of the trail (negative: to the left) is at the point plus `d` times the direction of its
 * side.
 */
export const TP = { x: 0, y: 0, hx: 0, hy: 0, L: 0, R: 0, lx: 0, ly: 0, llx: 0, lly: 0 };

/**
 * The point of the trail `b` behind the probe, into `TP`. A negative `b` is ahead of the probe, along its heading;
 * a point further back than the trail is on the line through the oldest point, along its heading.
 */
export function trailAt(g: March, M: MarchRules, b: number): void {
  const t = g.trail;
  if (b < g.rec) {
    const o = g.head * TRAIL;
    if (b <= 0) {
      TP.x = g.px - g.phx * b;
      TP.y = g.py - g.phy * b;
    } else {
      const f = b / g.rec;
      TP.x = g.px + (t[o] - g.px) * f;
      TP.y = g.py + (t[o + 1] - g.py) * f;
    }
    TP.hx = g.phx;
    TP.hy = g.phy;
    TP.L = t[o + T_UL];
    TP.R = t[o + T_UR];
    if (t[o + T_HAS]) {
      TP.lx = t[o + T_LX];
      TP.ly = t[o + T_LY];
      TP.llx = t[o + T_LLX];
      TP.lly = t[o + T_LLY];
    } else {
      // Square to the probe's heading, each half turned from that as the newest point's half is turned from the line
      // square to its own heading: the front rank's ends stay on a wall end too, and do not jump where the trail begins
      const qx = -t[o + 3], qy = t[o + 2], px = -g.phy, py = g.phx;
      let c = qx * t[o + T_LX] + qy * t[o + T_LY], s = qx * t[o + T_LY] - qy * t[o + T_LX];
      TP.lx = px * c - py * s;
      TP.ly = px * s + py * c;
      c = qx * t[o + T_LLX] + qy * t[o + T_LLY];
      s = qx * t[o + T_LLY] - qy * t[o + T_LLX];
      TP.llx = px * c - py * s;
      TP.lly = px * s + py * c;
    }
    return;
  }
  const step = M.trailStep;
  const s = b - g.rec, q = s / step, k = q | 0;
  if (k >= g.cap - 1) {
    const o = pt(g, g.cap - 1), over = s - (g.cap - 1) * step;
    TP.hx = t[o + 2];
    TP.hy = t[o + 3];
    TP.x = t[o] - TP.hx * over;
    TP.y = t[o + 1] - TP.hy * over;
    TP.L = t[o + T_UL];
    TP.R = t[o + T_UR];
    TP.lx = t[o + T_LX];
    TP.ly = t[o + T_LY];
    TP.llx = t[o + T_LLX];
    TP.lly = t[o + T_LLY];
    return;
  }
  const f = q - k;
  const o = pt(g, k), o2 = pt(g, k + 1);
  TP.x = t[o] + (t[o2] - t[o]) * f;
  TP.y = t[o + 1] + (t[o2 + 1] - t[o + 1]) * f;
  TP.hx = t[o + 2] + (t[o2 + 2] - t[o + 2]) * f;
  TP.hy = t[o + 3] + (t[o2 + 3] - t[o + 3]) * f;
  TP.L = t[o + T_UL] + (t[o2 + T_UL] - t[o + T_UL]) * f;
  TP.R = t[o + T_UR] + (t[o2 + T_UR] - t[o + T_UR]) * f;
  TP.lx = t[o + T_LX] + (t[o2 + T_LX] - t[o + T_LX]) * f;
  TP.ly = t[o + T_LY] + (t[o2 + T_LY] - t[o + T_LY]) * f;
  TP.llx = t[o + T_LLX] + (t[o2 + T_LLX] - t[o + T_LLX]) * f;
  TP.lly = t[o + T_LLY] + (t[o2 + T_LLY] - t[o + T_LLY]) * f;
}

/**
 * The usable width (left plus right) of the trail `b` behind the probe, along the cross-section there; with `across`,
 * the width across the route instead (what was measured across it, after the envelope).
 */
export function widthAt(g: March, M: MarchRules, b: number, across = false): number {
  const t = g.trail, L = across ? T_L : T_UL, R = across ? T_R : T_UR;
  if (b < g.rec) {
    const o = g.head * TRAIL;
    return t[o + L] + t[o + R];
  }
  const q = (b - g.rec) / M.trailStep, k = q | 0;
  if (k >= g.cap - 1) {
    const o = pt(g, g.cap - 1);
    return t[o + L] + t[o + R];
  }
  const f = q - k;
  const o = pt(g, k), o2 = pt(g, k + 1);
  const w0 = t[o + L] + t[o + R];
  return w0 + (t[o2 + L] + t[o2 + R] - w0) * f;
}

/** Lay the whole trail out straight behind (x, y) against heading (hx, hy), as wide as where nothing was measured (when forming up; (x, y) is point 0). */
export function layTrail(g: March, M: MarchRules, x: number, y: number, hx: number, hy: number): void {
  const st = M.trailStep, t = g.trail, open = g.open;
  for (let k = 0; k < g.cap; k++) {
    const o = k * TRAIL;
    t[o] = x - hx * st * k;
    t[o + 1] = y - hy * st * k;
    t[o + 2] = hx;
    t[o + 3] = hy;
    t[o + T_L] = t[o + T_R] = t[o + T_RL] = t[o + T_RR] = t[o + T_QL] = t[o + T_QR] = t[o + T_UL] = t[o + T_UR] = open;
    t[o + T_AX] = t[o + T_AY] = t[o + T_HAS] = t[o + T_OWN] = 0;
    t[o + T_LX] = t[o + T_LLX] = -hy;
    t[o + T_LY] = t[o + T_LLY] = hx;
    t[o + T_CELL] = -1;
  }
}

/**
 * Record a new trail point (x, y) ahead of the newest, with the probe's current heading; `cell` is the cell the probe
 * found passable near it (−1 none). With `measure`, the narrow place there is measured and goes into the width
 * envelope; a narrow place found sets its distance from the probe (`g.rec` must be up to date).
 */
export function addPoint(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, cell: number, measure: boolean): void {
  const t = g.trail;
  const prev = g.head * TRAIL;
  g.head = (g.head + g.cap - 1) % g.cap;
  const o = g.head * TRAIL;
  t[o] = x;
  t[o + 1] = y;
  t[o + 2] = g.phx;
  t[o + 3] = g.phy;
  t[o + T_CELL] = cell;
  if (measure) {
    let tx = x - t[prev], ty = y - t[prev + 1];
    const tl = dmath.hypot(tx, ty);
    if (tl > 1e-3) {
      tx /= tl;
      ty /= tl;
    } else {
      tx = g.phx;
      ty = g.phy;
    }
    chokeAt(gr, g, M, x, y, tx, ty);
  } else chokeClear(g);
  if (CHOKE.L + CHOKE.R < g.width * M.narrow) g.narrowB = g.rec;
  envelope(gr, g, M, o, prev);
  usable(g, M);
}

/**
 * The cross-section at trail point o: its direction, and the room each way along it. Square to the heading in the
 * open; it starts turning towards the direction of the narrow place when the width across the route drops below
 * `axisFrom` of the column's width, and follows it fully at `axisFull`, as far as that direction lies across the
 * column there (`AXIS_ON`, `AXIS_OFF`). The room is looked up on the grid along that line, each half of it turned
 * back where it has just passed the end of a wall (`endAt`), which is where the ranks will stand: the widths across
 * the route are measured square to the travel or across a narrow place, which is not where a rank stands while the
 * column turns. Where the grid does not tell (a point not walked by the probe, a point on a solid cell, a point where
 * the ground gave the cross-section itself), the room is the width across the route.
 */
function crossAt(gr: MarchGround, g: March, M: MarchRules, o: number): void {
  const t = g.trail, hlx = -t[o + 3], hly = t[o + 2];
  let lx = hlx, ly = hly;
  if (t[o + T_HAS]) {
    // On the same side as the line square to the heading, so the transition never flips
    const ax = t[o + T_AX], ay = t[o + T_AY], d = ax * hlx + ay * hly, sg = d >= 0 ? 1 : -1;
    const narrow = smooth((M.axisFrom - (t[o + T_L] + t[o + T_R]) / g.width) / (M.axisFrom - M.axisFull));
    // A narrow place's direction may run nearly along this point's heading (carried here from a narrow place further
    // on, measured while the heading lags the travel, or given by the ground): the nearer it is to the heading the
    // less it is followed, and near enough not at all. Otherwise a rank would stand along the route, and end for end
    // from the next rank where the direction passes the heading
    const across = smooth((d * sg - AXIS_OFF) / (AXIS_ON - AXIS_OFF));
    const k = narrow * across;
    const x = hlx + (ax * sg - hlx) * k, y = hly + (ay * sg - hly) * k;
    const l = dmath.hypot(x, y) || 1;
    lx = x / l;
    ly = y / l;
  }
  t[o + T_LX] = t[o + T_LLX] = lx;
  t[o + T_LY] = t[o + T_LLY] = ly;
  if (t[o + T_CELL] < 0 || t[o + T_OWN] || onSolid(gr, t[o], t[o + 1])) {
    t[o + T_QL] = t[o + T_L];
    t[o + T_QR] = t[o + T_R];
    return;
  }
  endAt(gr, g, M, t[o], t[o + 1], -lx, -ly, -1);
  t[o + T_LLX] = -END.x;
  t[o + T_LLY] = -END.y;
  t[o + T_QL] = END.room;
  endAt(gr, g, M, t[o], t[o + 1], lx, ly, 1);
  t[o + T_LX] = END.x;
  t[o + T_LY] = END.y;
  t[o + T_QR] = END.room;
}

/**
 * The usable widths of the whole trail: the room along each cross-section, narrowing gradually ahead of a place with
 * less room (`narrowIn` per unit of travel) and widening gradually behind it (`narrowOut`), so that the ranks' ends
 * do not jump where a cross-section sweeps past the end of a wall. On the inside of a turn the room counts no further
 * than the centre of the turn (the trail's turning radius there), unless the width across the route is more: a rank
 * end beyond the centre would walk backwards while the column wheels.
 */
function usable(g: March, M: MarchRules): void {
  const t = g.trail, cap = g.cap, si = M.narrowIn * M.trailStep, so = M.narrowOut * M.trailStep;
  for (let n = 0; n < cap; n++) {
    const o = pt(g, n), a = pt(g, n < cap - 1 ? n + 1 : n), b = pt(g, n > 0 ? n - 1 : n);
    let ql = t[o + T_QL], qr = t[o + T_QR];
    // Turning: positive towards the right. The sine stands in for the angle between the two headings, and a turn of
    // a right angle or more between them counts as one
    const c = t[a + 2] * t[b + 3] - t[a + 3] * t[b + 2];
    const sin = t[a + 2] * t[b + 2] + t[a + 3] * t[b + 3] > 0 ? Math.abs(c) : 1;
    if (sin > 1e-6) {
      const r = ((n > 0 && n < cap - 1 ? 2 : 1) * M.trailStep) / sin;
      if (c > 0) qr = Math.min(qr, Math.max(r, t[o + T_R]));
      else ql = Math.min(ql, Math.max(r, t[o + T_L]));
    }
    t[o + T_UL] = ql;
    t[o + T_UR] = qr;
  }
  for (let n = 1; n < cap; n++) lower(t, pt(g, n), pt(g, n - 1), si, T_UL, T_UR);
  for (let k = cap - 2; k >= 0; k--) lower(t, pt(g, k), pt(g, k + 1), so, T_UL, T_UR);
}

/** Keep the two widths at offsets `iL` and `iR` of trail point o within those of its neighbour `src` plus `slope`. Returns whether either was lowered. */
function lower(t: Float64Array, o: number, src: number, slope: number, iL: number, iR: number): boolean {
  let hit = false;
  if (t[src + iL] + slope < t[o + iL]) {
    t[o + iL] = t[src + iL] + slope;
    hit = true;
  }
  if (t[src + iR] + slope < t[o + iR]) {
    t[o + iR] = t[src + iR] + slope;
    hit = true;
  }
  return hit;
}

/**
 * Keep the widths of trail point o within those of its neighbour `src` plus `slope`. Where that lowers one and o has
 * no narrow-place direction of its own, it takes over `src`'s. Returns whether anything was lowered.
 */
function pull(t: Float64Array, o: number, src: number, slope: number): boolean {
  const hit = lower(t, o, src, slope, T_L, T_R);
  if (hit && t[src + T_HAS] && !t[o + T_HAS]) {
    t[o + T_AX] = t[src + T_AX];
    t[o + T_AY] = t[src + T_AY];
    t[o + T_HAS] = 2;
  }
  return hit;
}

/**
 * Take the trail point o just recorded (`CHOKE` holds what was measured there) into the width envelope: the new point
 * is first limited by the point behind it (`prev`) at the widening rate, then its narrowing is passed back along the
 * trail until nothing gets narrower.
 */
function envelope(gr: MarchGround, g: March, M: MarchRules, o: number, prev: number): void {
  const t = g.trail, st = M.trailStep;
  t[o + T_RL] = t[o + T_L] = CHOKE.L;
  t[o + T_RR] = t[o + T_R] = CHOKE.R;
  t[o + T_HAS] = CHOKE.has;
  t[o + T_OWN] = CHOKE.own;
  if (CHOKE.has) {
    t[o + T_AX] = CHOKE.ax;
    t[o + T_AY] = CHOKE.ay;
  }
  pull(t, o, prev, M.narrowOut * st);
  crossAt(gr, g, M, o);
  const si = M.narrowIn * st;
  for (let n = 1, j = o; n < g.cap; n++) {
    const k = pt(g, n);
    if (!pull(t, k, j, si)) break;
    crossAt(gr, g, M, k);
    j = k;
  }
}

/**
 * On a new route, cut the trail ahead of the front rank: the probe returns to the front rank's position and heading.
 * The points dropped move to the old end of the ring buffer, laid out straight behind the oldest point along its
 * heading. The points kept get their envelope redone from the widths measured at each (the narrowing first passed
 * backwards, then limited forwards at the widening rate), narrow-place directions carried along as before.
 */
export function cutAhead(gr: MarchGround, g: March, M: MarchRules): void {
  const st = M.trailStep, t = g.trail, cap = g.cap;
  const k0 = g.lead <= g.rec ? 0 : Math.min(cap - 1, Math.ceil((g.lead - g.rec) / st - 1e-9));
  const oldTail = pt(g, cap - 1);
  const tx = t[oldTail], ty = t[oldTail + 1], thx = t[oldTail + 2], thy = t[oldTail + 3];
  // The points dropped (the k0 before the new head) become the oldest: laid out behind what was the oldest point
  for (let j = 0; j < k0; j++) {
    const o = pt(g, j), back = (j + 1) * st;
    t[o] = tx - thx * back;
    t[o + 1] = ty - thy * back;
    t[o + 2] = thx;
    t[o + 3] = thy;
    t[o + T_RL] = t[o + T_RR] = g.open;
    t[o + T_HAS] = 0;
    t[o + T_CELL] = -1;
  }
  g.rec = g.rec + k0 * st - g.lead;
  g.head = (g.head + k0) % cap;
  const hl = dmath.hypot(g.hx, g.hy) || 1;
  Object.assign(g, { px: g.x, py: g.y, phx: g.hx / hl, phy: g.hy / hl, lead: 0, pDone: false, pBarred: false, blocked: false, endB: Infinity, narrowB: Infinity });
  // Back to the widths measured at each point, keeping only the narrow-place directions measured on the spot
  for (let k = 0; k < cap; k++) {
    const o = pt(g, k);
    t[o + T_L] = t[o + T_RL];
    t[o + T_R] = t[o + T_RR];
    if (t[o + T_HAS] !== 1) t[o + T_HAS] = 0;
    if (g.narrowB === Infinity && t[o + T_RL] + t[o + T_RR] < g.width * M.narrow) g.narrowB = g.rec + k * st;
  }
  const si = M.narrowIn * st, so = M.narrowOut * st;
  for (let n = 1; n < cap; n++) pull(t, pt(g, n), pt(g, n - 1), si);
  for (let k = cap - 2; k >= 0; k--) pull(t, pt(g, k), pt(g, k + 1), so);
  for (let k = 0; k < cap; k++) crossAt(gr, g, M, pt(g, k));
  usable(g, M);
}

/** The cell the probe walked through, as recorded at the trail point nearest the front rank; `fallback` when there is none. */
export function nearCell(g: March, M: MarchRules, fallback: number): number {
  if (g.lead < g.rec) return fallback;
  let k = Math.round((g.lead - g.rec) / M.trailStep);
  if (k > g.cap - 1) k = g.cap - 1;
  const c = g.trail[pt(g, k) + T_CELL];
  return c >= 0 ? c : fallback;
}

/** Whether the cell recorded at the trail point just ahead of the front rank has become solid: the route the probe found has been closed since. */
export function routeCut(gr: MarchGround, g: March, M: MarchRules): boolean {
  if (g.lead < g.rec) return false;
  const k = ((g.lead - g.rec) / M.trailStep) | 0;
  if (k >= g.cap) return false;
  const o = pt(g, k), c = g.trail[o + T_CELL];
  if (c < 0) return false;
  const x = g.trail[o], y = g.trail[o + 1];
  return gr.probeBlocked?.(x, y, x, y) ?? gr.solid(c);
}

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
import { CHOKE, END, GAPS, GAPS_MAX, barredNew, chokeAt, chokeClear, endAt, gapsAt, onSolid } from './marchChoke.js';
import { DIRX, DIRY } from './dirs.js';
import { flowDirection } from './flowfield.js';
import type { March, MarchCrossSection, MarchGround, MarchRules } from './marchTypes.js';

/**
 * The span of both wings outside the part that turns together. A formation as deep as it is wide can
 * follow the files ahead. Inside the final turning range even a shallow formation can wheel as one.
 * Beyond both, a little change of bearing or a single file merging can swing a whole rank about.
 */
export function wings(g: March, M: MarchRules): number {
  return Math.max(0, g.width - Math.max(g.depth, approachRange(M, g.width)));
}

/**
 * How much of a rank can still follow its original files. Each edge folds in by half the lost
 * frontage. Once it has moved a whole member radius, the marching files set the alignment.
 */
export function fileAlignment(g: March): number {
  const fold = (g.wide - g.width) / 2, radius = g.open - g.wide;
  return fold <= 0 ? 1 : fold >= radius ? 0 : 1 - fold / radius;
}

/**
 * Span that can advance in parallel and needs a steady bearing. Even a deep formation has files
 * abreast across its full front until the frontage limit folds them into the ranks behind.
 */
export function parallelSpan(g: March, M: MarchRules): number {
  return Math.max(wings(g, M), g.width * fileAlignment(g));
}

/** Range for the final turn. Even with no minimum look-ahead, leave room for the probe to turn back. */
export function approachRange(M: MarchRules, width: number): number {
  return Math.min(width, Math.max(M.lookMin, 2 * M.turnR));
}

/**
 * Numbers per trail point: position, heading, width left and right across the route (after the envelope), direction
 * of the narrow place and where it comes from (0 none, 1 measured here, 2 carried over from a narrow place ahead or
 * behind), direction of the cross-section on the right of the trail, the cell the probe stood in and found passable
 * when it recorded the point (−1 none: laid out when forming up, or coasting while winding up), the widths measured
 * at the point itself (for redoing the envelope on a new route), the room left and right along the cross-section, the
 * usable width left and right (that room after its own envelope), whether the ground gave the cross-section there
 * itself, the direction of the cross-section on the left of the trail (both directions point right of travel, and
 * they differ where one half of a rank stays on the end of a wall), how far the probe had walked since the column
 * formed up when it recorded the point (−Infinity: laid out where the column keeps its formation's width, Infinity:
 * laid out where it marches), and the width left and right the rows keep their files by (the usable width without
 * what stands a little way into it for a short stretch on one side, see `usable`).
 */
export const TRAIL = 24;
const T_L = 4, T_R = 5, T_AX = 6, T_AY = 7, T_HAS = 8, T_LX = 9, T_LY = 10, T_CELL = 11, T_RL = 12, T_RR = 13;
const T_QL = 14, T_QR = 15, T_UL = 16, T_UR = 17, T_OWN = 18, T_LLX = 19, T_LLY = 20, T_ODO = 21, T_EL = 22, T_ER = 23;
/**
 * A narrow place's direction is followed fully when its cosine with the line square to the heading is at least
 * `AXIS_ON`, and not at all below `AXIS_OFF`.
 */
const AXIS_ON = 0.45, AXIS_OFF = 0.15;
/** The most trail points kept: enough for the whole column at its longest. */
export const TRAIL_MAX = 2048;

/**
 * Numbers per trail point in `March.holes`: the obstacles of porous ground the cross-section there crosses
 * (`gapsAt`), a count and ten numbers each: the stretch of the cross-section the obstacle covers (from, to: offsets
 * from the trail, positive to the right), the middle of the whole obstacle across the trail, the number that tells
 * it from others, how far the room reaches on the obstacle's side where it was measured (the offset of the edge
 * of the way there), how wide the ways on its left and on its right are, whether the point is level with the
 * obstacle, how wide the ways the cross-section crosses are together, and the offset that parts the column there
 * as this cross-section alone has it (`parted`). First as measured at the point (up to twice `GAPS_MAX`), then as the ranks go by them
 * (`parted`, up to `PART_MAX`). In the latter the sixth number holds the distance to the obstacle along the trail.
 */
const RAW_MAX = 2 * GAPS_MAX, PART_MAX = 6, H_E = 10, H_PART = 1 + H_E * RAW_MAX;
const H_WIDE = H_PART + 1 + H_E * PART_MAX;
export const HOLES = H_WIDE + 1;

/** Index in `March.holes` of trail point k (0 is the newest). */
function hp(g: March, k: number): number {
  return ((g.head + k) % g.cap) * HOLES;
}

/** Both endpoints of every interpolated section must be clear throughout the interval. */
export function unparted(g: March, M: MarchRules, from: number, to: number): boolean {
  const first = Math.max(0, Math.floor((from - g.rec) / M.trailStep));
  const end = Math.max(0, Math.floor((to - g.rec) / M.trailStep));
  // Beyond the ring leave the index conversion and extrapolation to partsAt.
  if (end >= g.cap - 1) return false;
  const last = end + 1;
  for (let k = first; k <= last; k++) if (g.holes[hp(g, k) + H_PART]) return false;
  return true;
}

/**
 * Result of `partsAt`: the obstacles the ranks part round at a point of the trail, from the left: how many, and per
 * obstacle the stretch across the trail nobody's middle may stand in less its own radius (`a` to `b`, offsets from
 * the trail, positive to the right), the offset that parts those who pass it on the left from those who pass it
 * on the right (`m`: the middle of the whole obstacle across the trail), and the offset of the edge of the way
 * beyond it (`far`). `ahead` is the approach still left before the nearest cross-section that
 * meets it, zero alongside and after it.
 */
export const PARTS = {
  n: 0, wide: 0,
  a: new Float64Array(2 * PART_MAX), b: new Float64Array(2 * PART_MAX), m: new Float64Array(2 * PART_MAX),
  ahead: new Float64Array(2 * PART_MAX), far: new Float64Array(2 * PART_MAX),
};

/**
 * The obstacles the ranks part round at the point of the trail `b` behind the probe, into `PARTS`: between two trail
 * points each obstacle runs straight from what it is at the one to what it is at the other, and one that only one
 * of them has closes to nothing at its parting offset towards the other. In that last interval
 * its remaining approach is estimated from the one point that still sees it.
 */
export function partsAt(g: March, M: MarchRules, b: number): void {
  PARTS.n = 0;
  PARTS.wide = 0;
  const h = g.holes, q = b < g.rec ? 0 : (b - g.rec) / M.trailStep, k = q | 0;
  if (k >= g.cap - 1) return;
  const o = hp(g, k) + H_PART, o2 = hp(g, k + 1) + H_PART, n = h[o], n2 = h[o2];
  if (!n && !n2) return;
  const f = q - k, w1 = h[o + (H_WIDE - H_PART)], w2 = h[o2 + (H_WIDE - H_PART)];
  PARTS.wide = w1 + (w2 - w1) * f;
  // A match closes the search in both directions. Mark every matching entry
  // on the next section, including repeated IDs, even for a vanishing gap.
  let c = 0, matched = 0;
  for (let i = 0; i < n; i++) {
    const e = o + 1 + H_E * i;
    let a = h[e], to = h[e + 1], m = h[e + 2], ahead = h[e + 5];
    let e2 = 0;
    for (let j = 0; j < n2; j++) {
      const next = o2 + 1 + H_E * j;
      if (h[next + 3] !== h[e + 3]) continue;
      if (!e2) e2 = next;
      matched |= 1 << j;
    }
    if (e2) {
      a += (h[e2] - a) * f;
      to += (h[e2 + 1] - to) * f;
      m += (h[e2 + 2] - m) * f;
      ahead += (h[e2 + 5] - ahead) * f;
    } else {
      a += (m - a) * f;
      to += (m - to) * f;
    }
    if (to - a <= 1e-9) continue;
    PARTS.a[c] = a;
    PARTS.b[c] = to;
    PARTS.m[c] = m;
    PARTS.ahead[c] = ahead;
    PARTS.far[c++] = h[e + 4];
  }
  for (let j = 0; j < n2; j++) {
    if (matched & (1 << j)) continue;
    const e2 = o2 + 1 + H_E * j;
    const m = h[e2 + 2], a = m + (h[e2] - m) * f, to = m + (h[e2 + 1] - m) * f;
    if (to - a <= 1e-9) continue;
    PARTS.a[c] = a;
    PARTS.b[c] = to;
    PARTS.m[c] = m;
    PARTS.ahead[c] = h[e2 + 5];
    PARTS.far[c++] = h[e2 + 4];
  }
  // From the left
  for (let i = 1; i < c; i++) {
    if (PARTS.a[i - 1] <= PARTS.a[i]) continue;
    const a = PARTS.a[i], to = PARTS.b[i], m = PARTS.m[i], far = PARTS.far[i], ahead = PARTS.ahead[i];
    let j = i - 1;
    for (; j >= 0 && PARTS.a[j] > a; j--) {
      PARTS.a[j + 1] = PARTS.a[j];
      PARTS.b[j + 1] = PARTS.b[j];
      PARTS.m[j + 1] = PARTS.m[j];
      PARTS.far[j + 1] = PARTS.far[j];
      PARTS.ahead[j + 1] = PARTS.ahead[j];
    }
    PARTS.a[j + 1] = a;
    PARTS.b[j + 1] = to;
    PARTS.m[j + 1] = m;
    PARTS.far[j + 1] = far;
    PARTS.ahead[j + 1] = ahead;
  }
  PARTS.n = c;
}

/** Index in the buffer of trail point k (0 is the newest). */
function pt(g: March, k: number): number {
  return ((g.head + k) % g.cap) * TRAIL;
}

/**
 * How far to close the gap in a single passage. Look half a frontage each way
 * so the files stay close through both mouths. A sustained constriction counts
 * in full after two wall thicknesses. A rank that can pass in two
 * half-rows keeps the usual stagger, as it does at a split or a short gap.
 */
export function passage(g: March, M: MarchRules, b: number, clear: { first: number; last: number }): number {
  const q = (b - g.rec) / M.trailStep, n = g.width / (2 * M.trailStep);
  const wall = Math.max(1, M.chokeMin / M.trailStep);
  const limit = g.width * Math.min(0.5, M.narrow);
  // Successive places usually look at overlapping stretches. Remember only
  // sections proven clear in this layout. Weights in a passage depend on q.
  const first = Math.max(0, Math.ceil(q - n)), last = Math.min(g.cap - 1, Math.floor(q + n));
  let run = 0, longest = 0, start = first;
  for (let k = first; k <= last; k++) {
    if (k >= clear.first && k <= clear.last) {
      k = clear.last;
      run = 0;
      continue;
    }
    const o = pt(g, k);
    if (g.trail[o + T_RL] + g.trail[o + T_RR] < limit && !g.holes[hp(g, k) + H_PART]) {
      start = k + 1;
      run += Math.min(1, n - Math.abs(k - q));
      if (run >= 2 * wall) return 1;
      if (run > longest) longest = run;
    } else run = 0;
  }
  clear.first = start;
  clear.last = last;
  return Math.max(0, longest / wall - 1);
}

/**
 * Result of `trailAt`: a point of the trail, its heading, usable width left and right, and the direction of the
 * cross-section on the right of the trail (`lx`, `ly`) and on the left (`llx`, `lly`), both pointing right of travel.
 * A place `d` to the right of the trail (negative: to the left) is at the point plus `d` times the direction of its
 * side.
 */
export const TP = { x: 0, y: 0, hx: 0, hy: 0, L: 0, R: 0, lx: 0, ly: 0, llx: 0, lly: 0, EL: 0, ER: 0 };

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
    TP.EL = t[o + T_EL];
    TP.ER = t[o + T_ER];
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
    TP.EL = t[o + T_EL];
    TP.ER = t[o + T_ER];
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
  TP.EL = t[o + T_EL] + (t[o2 + T_EL] - t[o + T_EL]) * f;
  TP.ER = t[o + T_ER] + (t[o2 + T_ER] - t[o + T_ER]) * f;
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

/**
 * Lay the whole trail out straight behind (x, y) against heading (hx, hy), as wide as where nothing was measured (when
 * forming up; (x, y) is point 0). With `wide`, the column keeps its formation's width there.
 */
export function layTrail(g: March, M: MarchRules, x: number, y: number, hx: number, hy: number, wide: boolean): void {
  const st = M.trailStep, t = g.trail, open = g.open;
  for (let k = 0; k < g.cap; k++) {
    const o = k * TRAIL;
    t[o] = x - hx * st * k;
    t[o + 1] = y - hy * st * k;
    t[o + 2] = hx;
    t[o + 3] = hy;
    t[o + T_L] = t[o + T_R] = t[o + T_RL] = t[o + T_RR] = t[o + T_QL] = t[o + T_QR] = t[o + T_UL] = t[o + T_UR] = t[o + T_EL] = t[o + T_ER] = open;
    t[o + T_AX] = t[o + T_AY] = t[o + T_HAS] = t[o + T_OWN] = 0;
    t[o + T_LX] = t[o + T_LLX] = -hy;
    t[o + T_LY] = t[o + T_LLY] = hx;
    t[o + T_CELL] = -1;
    t[o + T_ODO] = wide ? -Infinity : Infinity;
  }
  g.holes.fill(0);
}

/**
 * Record a new trail point (x, y) ahead of the newest, with the probe's current heading; `cell` is the cell the probe
 * found passable near it (−1 none). With `measure`, the narrow place there is measured and goes into the width
 * envelope; a narrow place found sets its distance from the probe (`g.rec` must be up to date). The usable widths
 * are left to `usable`, which the caller runs once it has added its points.
 */
export function addPoint(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, cell: number, measure: boolean, section?: MarchCrossSection): void {
  const t = g.trail;
  const prev = g.head * TRAIL;
  g.head = (g.head + g.cap - 1) % g.cap;
  const o = g.head * TRAIL;
  t[o] = x;
  t[o + 1] = y;
  t[o + 2] = g.phx;
  t[o + 3] = g.phy;
  t[o + T_CELL] = cell;
  t[o + T_ODO] = g.odo - g.rec;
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
    chokeAt(gr, g, M, x, y, tx, ty, section);
  } else chokeClear(g);
  if (CHOKE.L + CHOKE.R < g.width * M.narrow) g.narrowB = g.rec;
  if (measure) scout(gr, g, M, x, y);
  envelope(gr, g, M, o, prev);
  if (waysNarrow(g, M, o)) g.narrowB = g.rec;
  // An obstacle found to bound the way only now (a rock with no way on its far side: the cross-section level with
  // it tells): the points the probe walked beside it were measured through it, and are measured again
  for (let again = 0; again < 4 && barredNew(g); again++) {
    const t = g.trail, back = Math.ceil((2 * g.width) / M.trailStep);
    for (let k = 0; k < back && k < g.cap - 1; k++) {
      const q = pt(g, k), p = pt(g, k + 1);
      if (t[q + T_CELL] < 0 || t[p + T_CELL] < 0) break;
      let tx = t[q] - t[p], ty = t[q + 1] - t[p + 1];
      const tl = dmath.hypot(tx, ty);
      if (tl > 1e-3) {
        tx /= tl;
        ty /= tl;
      } else {
        tx = t[q + 2];
        ty = t[q + 3];
      }
      chokeAt(gr, g, M, t[q], t[q + 1], tx, ty);
      t[q + T_RL] = CHOKE.L;
      t[q + T_RR] = CHOKE.R;
      t[q + T_HAS] = CHOKE.has;
      t[q + T_OWN] = CHOKE.own;
      if (CHOKE.has) {
        t[q + T_AX] = CHOKE.ax;
        t[q + T_AY] = CHOKE.ay;
      }
    }
    remeasure(gr, g, M, false);
  }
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
    const narrow = smooth((M.axisFrom - (t[o + T_L] + t[o + T_R]) / (g.turnWidth ?? g.width)) / (M.axisFrom - M.axisFull));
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
  const h = g.holes, ho = (o / TRAIL) * HOLES;
  h[ho] = 0;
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
  // What the two halves of the cross-section cross short of the edge of the way
  const W = g.turnWidth ?? g.width;
  // From the left: the obstacles, and the ways between them and beyond them (one more than the obstacles), each no
  // wider than the column needs
  let c = 0;
  for (let sg = -1; sg <= 1; sg += 2) {
    // (along the cross-section itself, not as a half of it is turned back on the end of a wall: turned, it would
    // cross the wall it has just passed)
    const ex = sg * lx, ey = sg * ly;
    const q = t[o + (sg < 0 ? T_QL : T_QR)], room = q + M.chokePad;
    gapsAt(gr, g, M, t[o], t[o + 1], ex, ey, t[o + 2], t[o + 3], Math.min(room, W));
    const n = GAPS.n, inner = n ? GAPS.a[0] : GAPS.wall ? GAPS.end : W;
    if (sg < 0) WAYS[RAW_MAX] = inner;
    else WAYS[c] += inner;
    for (let i = 0; i < n; i++) {
      const k = sg < 0 ? n - 1 - i : c + i, e = ho + 1 + H_E * k;
      h[e] = sg < 0 ? -GAPS.b[i] : GAPS.a[i];
      h[e + 1] = sg < 0 ? -GAPS.a[i] : GAPS.b[i];
      h[e + 2] = sg * GAPS.m[i];
      h[e + 3] = GAPS.id[i];
      h[e + 4] = sg * (GAPS.wall ? GAPS.end - M.chokePad : q);
      h[e + 7] = GAPS.beside[i];
      // (the way beyond it: open ground beyond the outermost one where nothing bounds this side)
      const beyond = GAPS.free[i] > 0 && i === n - 1 && !GAPS.wall ? W : GAPS.free[i];
      WAYS[sg < 0 ? n - 1 - i : c + i + 1] = beyond;
    }
    if (sg < 0) WAYS[n] = WAYS[RAW_MAX];
    c += n;
  }
  let all = 0;
  for (let k = 0; k <= c; k++) {
    if (WAYS[k] > W) WAYS[k] = W;
    all += WAYS[k];
  }
  for (let k = 0; k < c; k++) {
    const e = ho + 1 + H_E * k;
    h[e + 5] = WAYS[k];
    h[e + 6] = WAYS[k + 1];
    h[e + 8] = all;
  }
  h[ho] = c;
}

/** How many column widths ahead of the probe along its route the obstacles are looked at (see `scout`). */
const SCOUT = 1.5;

/**
 * Look at the obstacles across the route `SCOUT` column widths ahead of the probe at (x, y), along the goal's flow
 * field, for the ones that bound the column's way though they are narrower than it (`gapsAt` bars them): known that
 * early, the trail beside them is measured right the first time, and the column narrows for the gap in good time
 * and not all at once when the probe comes level with the rock.
 */
function scout(gr: MarchGround, g: March, M: MarchRules, x: number, y: number): void {
  const f = g.field, T = gr.cellSize;
  if (!f || f.pending) return;
  let cx = Math.floor(x / T), cy = Math.floor(y / T), hx = g.phx, hy = g.phy;
  for (let k = Math.ceil((SCOUT * g.width) / T); k > 0; k--) {
    if (cx < 0 || cy < 0 || cx >= gr.w || cy >= gr.h) return;
    const d = flowDirection(f, cy * gr.w + cx);
    if (d >= 8) break;
    const l = d & 1 ? Math.SQRT1_2 : 1;
    hx = DIRX[d] * l;
    hy = DIRY[d] * l;
    cx += DIRX[d];
    cy += DIRY[d];
  }
  const px = (cx + 0.5) * T, py = (cy + 0.5) * T;
  if (onSolid(gr, px, py)) return;
  gapsAt(gr, g, M, px, py, -hy, hx, hx, hy, g.width);
  gapsAt(gr, g, M, px, py, hy, -hx, hx, hy, g.width);
}

/**
 * Whether trail point o is a narrow place by what its cross-section crosses: the ways between and beyond the
 * obstacles there are together narrower than the column needs (`narrow` of its width), as between a rock the column
 * could pass on both sides, were its far side a way, and a wall.
 */
function waysNarrow(g: March, M: MarchRules, o: number): boolean {
  const h = g.holes, ho = (o / TRAIL) * HOLES;
  return h[ho] > 0 && h[ho + 1 + 8] < g.width * M.narrow;
}

/**
 * The obstacles the ranks part round, at every trail point (see `partsAt`), from those measured on the
 * cross-sections. Along the trail an obstacle opens from nothing at its parting offset, `narrowIn` to each side per
 * unit of travel ahead of where a cross-section meets it, and closes again behind it at `narrowOut`: the two parts
 * of a rank draw apart and come together as gradually as a column narrows and widens.
 */
function parted(g: March, M: MarchRules): void {
  const h = g.holes, cap = g.cap, st = M.trailStep;
  let any = false;
  for (let n = 0; n < cap; n++) {
    const o = hp(g, n);
    h[o + H_PART] = 0;
    if (h[o]) any = true;
  }
  if (!any) return;
  // A cross-section that meets an obstacle askew measures the ways beside it too wide (it runs out past the end of
  // what bounds them), and one before or behind it, running along its face, measures the room before the face and
  // not a way: each obstacle goes by the narrowest that the cross-sections level with it found on each side of it
  // (that any found, where none is level with it), and by the nearest edge of the way beyond it
  let ids = 0;
  for (let n = 0; n < cap; n++) {
    const o = hp(g, n);
    for (let i = 0; i < h[o]; i++) {
      const e = o + 1 + H_E * i;
      let j = 0;
      while (j < ids && KNOWN[K_E * j] !== h[e + 3]) j++;
      if (j === ids) {
        if (ids >= KNOWN.length / K_E) continue;
        KNOWN[K_E * j] = h[e + 3];
        KNOWN[K_E * j + 1] = h[e + 5];
        KNOWN[K_E * j + 2] = h[e + 6];
        KNOWN[K_E * j + 3] = h[e + 4];
        KNOWN[K_E * j + 4] = h[e + 7];
        KNOWN[K_E * j + 5] = -1;
        ids++;
        continue;
      }
      if (h[e + 7] > KNOWN[K_E * j + 4]) {
        KNOWN[K_E * j + 1] = h[e + 5];
        KNOWN[K_E * j + 2] = h[e + 6];
        KNOWN[K_E * j + 4] = h[e + 7];
      } else if (h[e + 7] === KNOWN[K_E * j + 4]) {
        if (h[e + 5] < KNOWN[K_E * j + 1]) KNOWN[K_E * j + 1] = h[e + 5];
        if (h[e + 6] < KNOWN[K_E * j + 2]) KNOWN[K_E * j + 2] = h[e + 6];
      }
      if (Math.abs(h[e + 4]) < Math.abs(KNOWN[K_E * j + 3])) KNOWN[K_E * j + 3] = h[e + 4];
    }
  }
  const W = g.width, hw = W / 2, wing = hw + (g.open - g.wide), foldedIn = (g.wide - W) / 2;
  // How the column is shared out over the ways, per cross-section: every file to the way nearest it (the obstacles'
  // middles part them), but no way more of the column's width than it is wide, or than its share of all the ways
  // where they cannot take everybody. First the way the trail runs through keeps no more than that, about its own
  // middle; then, away from it on either side, each way in turn; what a way cannot take goes on to the next. So the
  // parts file through as closely as each other, and a side that is no way on takes nobody. An obstacle that
  // stands in a row with others (a wall with gates) goes by the cross-section that tells most: the one that crosses
  // most of them, level with it before any other; one by itself by each cross-section's own
  for (let n = 0; n < cap; n++) {
    const o = hp(g, n), c = h[o];
    if (!c) continue;
    let all = 0;
    for (let k = 0; k <= c; k++) {
      let w = Infinity;
      for (let side = 0; side < 2; side++) {
        const i = k - 1 + side;
        if (i < 0 || i >= c) continue;
        let j = 0;
        while (j < ids && KNOWN[K_E * j] !== h[o + 1 + H_E * i + 3]) j++;
        const known = j < ids ? KNOWN[K_E * j + 2 - side] : h[o + 1 + H_E * i + 6 - side];
        if (known < w) w = known;
      }
      WAYS[k] = w;
      all += w;
    }
    const most = (k: number): number => (all > 0 && (WAYS[k] / all) * W > WAYS[k] ? (WAYS[k] / all) * W : WAYS[k]);
    SHARE_AT[0] = -hw;
    SHARE_AT[c + 1] = hw;
    for (let k = 0; k < c; k++) {
      const m = h[o + 1 + H_E * k + 2], lim = m < -hw ? -hw : m > hw ? hw : m;
      SHARE_AT[k + 1] = lim < SHARE_AT[k] ? SHARE_AT[k] : lim;
    }
    for (let k = 0; k <= c + 1; k++) NEAREST[k] = SHARE_AT[k];
    let j = 0;
    while (j < c && SHARE_AT[j + 1] <= 0) j++;
    if (SHARE_AT[j + 1] - SHARE_AT[j] > most(j)) {
      // (the way's own middle: between the obstacles either side of it, or the trail where it is open to a side)
      const near = j > 0 ? h[o + 1 + H_E * (j - 1) + 1] : -Infinity, far = j < c ? h[o + 1 + H_E * j] : Infinity;
      let from = (near > -Infinity && far < Infinity ? (near + far) / 2 : 0) - most(j) / 2;
      if (from < SHARE_AT[j]) from = SHARE_AT[j];
      if (from > SHARE_AT[j + 1] - most(j) || j === c) from = SHARE_AT[j + 1] - most(j);
      if (j > 0) SHARE_AT[j] = from;
      if (j < c) SHARE_AT[j + 1] = (j > 0 ? from : SHARE_AT[j]) + most(j);
    }
    for (let k = j - 1; k >= 1; k--) if (SHARE_AT[k + 1] - SHARE_AT[k] > most(k)) SHARE_AT[k] = SHARE_AT[k + 1] - most(k);
    for (let k = j + 1; k < c; k++) if (SHARE_AT[k + 1] - SHARE_AT[k] > most(k)) SHARE_AT[k + 1] = SHARE_AT[k] + most(k);
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < c; k++) if (SHARE_AT[k + 1] - SHARE_AT[k] > most(k)) SHARE_AT[k + 1] = SHARE_AT[k] + most(k);
      for (let k = c; k >= 1; k--) if (SHARE_AT[k + 1] - SHARE_AT[k] > most(k)) SHARE_AT[k] = SHARE_AT[k + 1] - most(k);
    }
    // (a way left with less of the column than a block needs, two cells' worth, and less than `THIN` of what it could
    // take, is given none of what the ways nearer the trail could not take: it keeps the files that are nearest it,
    // the others stay where they are nearest, that way closing up for them, and no string of them goes round alone.
    // A narrow gate that its files fill is a way like any other)
    const least = 2 * M.chokeMin < W / 4 ? 2 * M.chokeMin : W / 4;
    const thin = (k: number): boolean => SHARE_AT[k + 1] - SHARE_AT[k] < least && SHARE_AT[k + 1] - SHARE_AT[k] < THIN * WAYS[k];
    for (let k = 0; k < j; k++) if (thin(k) && NEAREST[k + 1] < SHARE_AT[k + 1]) SHARE_AT[k + 1] = NEAREST[k + 1] > SHARE_AT[k] ? NEAREST[k + 1] : SHARE_AT[k];
    for (let k = c; k > j; k--) if (thin(k) && NEAREST[k] > SHARE_AT[k]) SHARE_AT[k] = NEAREST[k] < SHARE_AT[k + 1] ? NEAREST[k] : SHARE_AT[k + 1];
    for (let k = 0; k < c; k++) {
      const e = o + 1 + H_E * k, tells = c + (h[e + 7] ? 100 : 0);
      // Balance the load only among files facing the obstacle. Sending a file already facing an open way across
      // the obstacle to another way pulls whole wings out of formation long before they reach the wall. A wing
      // folded in by a frontage limit can reach back out by the distance it folded.
      let split = SHARE_AT[k + 1];
      if (WAYS[k] > 0 && WAYS[k + 1] > 0) split = Math.max(h[e] - foldedIn, Math.min(split, h[e + 1] + foldedIn));
      // A file can still be outside the column after passing another obstacle. Opening a split at the column
      // edge would sweep it out across open ground. Where the outer way has no share, leave the file room to
      // return, up to the near face and only by the room the inner way has to spare after fitting a whole wing
      // (including the largest member's radius).
      if (split === -hw) split -= Math.max(0, Math.min(-h[e + 1], WAYS[k + 1]) - wing);
      else if (split === hw) split += Math.max(0, Math.min(h[e], WAYS[k]) - wing);
      h[e + 9] = split;
      let q = 0;
      while (q < ids && KNOWN[K_E * q] !== h[e + 3]) q++;
      if (q < ids && tells > KNOWN[K_E * q + 5]) {
        KNOWN[K_E * q + 5] = tells;
        KNOWN[K_E * q + 6] = split;
      }
    }
  }
  // The nearest cross-sections first: a point takes the stretch of the nearest one that meets the obstacle
  for (let far = 0, more = true; more; far++) {
    more = false;
    for (let n = 0; n < cap; n++) {
      const o = hp(g, n);
      for (let i = 0; i < h[o]; i++) {
        const e = o + 1 + H_E * i, id = h[e + 3];
        let j = 0;
        while (j < ids && KNOWN[K_E * j] !== id) j++;
        const edge = j < ids ? KNOWN[K_E * j + 3] : h[e + 4], m = j < ids && KNOWN[K_E * j + 5] % 100 >= 2 ? KNOWN[K_E * j + 6] : h[e + 9];
        for (let sg = far ? -1 : 1; sg <= 1; sg += 2) {
          const k = n + sg * far, grow = (sg > 0 ? M.narrowIn : M.narrowOut) * far * st;
          // (towards the parting offset from either edge, also where that lies beyond the obstacle: the files that
          // stand before the obstacle's far end but pass it on the near side are led over as gradually)
          let a = h[e], to = h[e + 1];
          if (m < a) {
            to = to - grow > m ? to - grow : m;
            a = a - grow > m ? a - grow : m;
          } else if (m > to) {
            a = a + grow < m ? a + grow : m;
            to = to + grow < m ? to + grow : m;
          } else {
            a = a + grow < m ? a + grow : m;
            to = to - grow > m ? to - grow : m;
          }
          if (to - a <= 1e-9) continue;
          more = true;
          if (k < 0 || k >= cap) continue;
          const p = hp(g, k) + H_PART, cnt = h[p];
          let j = 0;
          while (j < cnt && h[p + 1 + H_E * j + 3] !== id) j++;
          const q = p + 1 + H_E * j;
          if (j < cnt) {
            if (a < h[q]) h[q] = a;
            if (to > h[q + 1]) h[q + 1] = to;
          } else if (cnt < PART_MAX) {
            h[q] = a;
            h[q + 1] = to;
            h[q + 2] = m;
            h[q + 3] = id;
            h[q + 4] = edge;
            h[q + 5] = Math.max(0, sg * far * st);
            h[p] = cnt + 1;
          }
        }
      }
    }
  }
}

/**
 * How far a rank can reach on either side through a bend. Read the trail both ways: in marching order (towards
 * point zero) to let the last files clear the bend before opening out, and back from the bend so the approaching
 * ranks draw in early. Each pass carries only its own bend limit, never a wall's width or the other pass's limit.
 */
function bendWidths(g: March, M: MarchRules, dir: 1 | -1, deploy: number): void {
  const t = g.trail, cap = g.cap, big = g.open - g.wide, span = g.turnWidth ?? g.width, half = span / 2 + big;
  const rate = (dir === 1 ? M.narrowIn : M.narrowOut) * M.trailStep;
  const behind = Math.round(2 * span / M.trailStep), ahead = Math.round(span / M.trailStep);
  let bend = Infinity;
  for (let n = dir === 1 ? 0 : cap - 1; n >= 0 && n < cap; n += dir) {
    const o = pt(g, n);
    if (n > deploy) {
      const a = pt(g, n < cap - 1 ? n + 1 : n), b = pt(g, n > 0 ? n - 1 : n);
      // The sine stands in for the turn between neighbouring headings, up to a right angle.
      const c = t[a + 2] * t[b + 3] - t[a + 3] * t[b + 2];
      const sin = t[a + 2] * t[b + 2] + t[a + 3] * t[b + 3] > 0 ? Math.abs(c) : 1;
      const steps = n > 0 && n < cap - 1 ? 2 : 1;
      if (bend < half) {
        // Look two widths back towards the restriction and one further along this pass. As the net turn grows
        // from a quarter to a half turn, spend more of the lateral step on the distance the outer file sweeps.
        const from = pt(g, dir === 1 ? Math.max(0, n - behind) : Math.min(cap - 1, n + behind));
        const to = pt(g, dir === 1 ? Math.min(cap - 1, n + ahead) : Math.max(0, n - ahead));
        const dot = t[from + 2] * t[to + 2] + t[from + 3] * t[to + 3];
        // Count the sweep here or the mean over the next width, whichever is greater. The latter bridges a
        // short straight between arcs: the end of a half-width spoke moves a chord of one width times sin(θ/2).
        const future = t[o + 2] * t[to + 2] + t[o + 3] * t[to + 3];
        const sweep = Math.max((sin * span) / (2 * steps), M.trailStep * Math.sqrt(Math.max(0, (1 - future) / 2)));
        // On approach the probe may still be rounding the bend. Compare the heading chord per recorded
        // step with the same thresholds over the whole window. Its squared length is 2 * (1 - dot).
        const fraction = dir === 1 && n < behind ? (n + ahead) / (behind + ahead) : 1;
        const turn = fraction < 1 ? (1 - dot) / (fraction * fraction) - 1 : -dot;
        bend += Math.max(0, rate - sweep * smooth(turn));
      }
      if (bend >= half) bend = Infinity;
      // Leave room for at least two of the largest members on either side even on a very tight turn.
      if (sin > 1e-6) bend = Math.min(bend, Math.max(4 * big, (M.bendShare * steps * M.trailStep) / sin));
    } else bend = Infinity;
    if (dir === 1 || bend < BEND[n]) BEND[n] = bend;
  }
}

/**
 * The usable widths of the whole trail: the room along each cross-section, within what the bends and the marching
 * width allow, narrowing gradually ahead of a place with less (`narrowIn` per unit of travel) and widening gradually
 * behind it (`narrowOut`), so that the ranks' ends do not jump where a cross-section sweeps past the end of a wall
 * and the column narrows ahead of a bend, not in it.
 * - On a bend each side counts no further than `bendShare` of the trail's turning radius there, so neither end of a
 *   rank walks backwards and the outer end walks at most (1 + `bendShare`) times as far as the rank's middle. Not
 *   within one marching width of the goal: the ranks need room to deploy, including through the final turn.
 * - The two sides together count no more than the marching width (and the largest member radius on each side), except
 *   where the column keeps its formation's width: where it formed up, and within `deploy` of the goal.
 *
 * They depend only on what the trail's points hold, and nothing reads them while the probe walks, so the probe has
 * them worked out once after its walk rather than after every point it adds.
 */
export function usable(g: March, M: MarchRules): void {
  parted(g, M);
  const t = g.trail, cap = g.cap, si = M.narrowIn * M.trailStep, so = M.narrowOut * M.trailStep;
  const big = g.open - g.wide;
  // The marching width and the formation's (each with the largest member radius on both sides), and the stretches
  // over which the column narrows from the formation to the marching width and widens back, at `narrowIn` and
  // `narrowOut`
  const wc = g.width + 2 * big, ww = g.wide + 2 * big, rin = (ww - wc) / 2 / M.narrowIn;
  if (ROOM.length < 2 * cap) {
    BEND = new Float64Array(cap);
    ROOM = new Float64Array(2 * cap);
    HALF = new Float64Array(2 * cap);
    SHORT = new Float64Array(2 * cap);
    EASE = new Float64Array(2 * cap);
  }
  // A bend can pass close to the destination on the other side of a
  // wall. Count the distance along the trail before making room to deploy.
  const remaining = dmath.hypot(g.px - g.destX, g.py - g.destY);
  // A wide formation may span another turn. Keep that turn narrow
  // even when the goal is less than one deployed frontage away.
  const deploy = ((g.turnWidth ?? g.width) - remaining - g.rec) / M.trailStep;
  bendWidths(g, M, 1, deploy);
  bendWidths(g, M, -1, deploy);
  for (let n = cap - 1; n >= 0; n--) {
    const o = pt(g, n);
    let ql = t[o + T_QL], qr = t[o + T_QR];
    // The width allowed: the formation's where the column formed up and near the goal, the marching width elsewhere,
    // and between them the narrowing and the widening. It is kept to the side with less room where the other has
    // more than its half
    const odo = t[o + T_ODO] - g.odoWide;
    const ks = odo <= 0 ? 1 : odo >= rin ? 0 : 1 - odo / rin;
    // (and as much more on each side as the part of a rank on that side stands over round what the ranks part round
    // there, where the ground is open that far)
    const w0 = wc + (ww - wc) * ks, h0 = w0 / 2;
    let wl = h0, wr = h0;
    for (let p = hp(g, n) + H_PART, i = g.holes[p] - 1; i >= 0; i--) {
      const e = p + 1 + H_E * i, a = g.holes[e], to = g.holes[e + 1], m = g.holes[e + 2];
      // (the part on a side of it stands over by what of the obstacle lies on its side of the parting offset, and
      // none where no file of the column goes by that side)
      if (m > -h0 && (m < h0 ? m : h0) > a) wl += (m < h0 ? m : h0) - a;
      if (m < h0 && to > (m > -h0 ? m : -h0)) wr += to - (m > -h0 ? m : -h0);
    }
    // Only the inside files can cross the centre of curvature. On a
    // return bend let the outside use the aisle and walk the longer arc.
    // Measure the turn over an aisle, including the straight at its tip.
    let left = BEND[n], right = left;
    if (g.turnWidth && left < g.turnWidth / 2) {
      const span = Math.ceil(g.turnWidth / (2 * M.trailStep));
      const a = pt(g, Math.min(cap - 1, n + span)), b = pt(g, Math.max(0, n - span));
      const turn = t[a + 2] * t[b + 3] - t[a + 3] * t[b + 2];
      // A file at offset d has to walk (1 + d / radius) times
      // the centre arc. Give the outside twice the inner allowance,
      // bounded by the aisle, so it cannot fan out before the exit.
      const outer = Math.min(g.turnWidth / 2, 2 * left);
      if (turn > 0) left = outer;
      else if (turn < 0) right = outer;
    }
    const hl = Math.min(wl, left), hr = Math.min(wr, right);
    if (ql > left) ql = left;
    if (qr > right) qr = right;
    // (what the way would be without them, for a rank that is not laid out in parts: see `partsAt`)
    let plain = ql + qr;
    if (plain > w0) plain = ql >= h0 && qr >= h0 ? w0 : ql < qr ? (w0 - ql < qr ? w0 : ql + qr) : w0 - qr < ql ? w0 : ql + qr;
    if (ql >= g.open - 1e-9 && ql < wl) ql = wl;
    if (qr >= g.open - 1e-9 && qr < wr) qr = wr;
    ROOM[2 * n] = ql;
    ROOM[2 * n + 1] = qr;
    HALF[2 * n] = wl;
    HALF[2 * n + 1] = wr;
    // (how far each side is short of its half there; only on the march, where the rows keep their files)
    SHORT[2 * n] = ks <= 0 && n > deploy && ql < hl ? hl - ql : 0;
    SHORT[2 * n + 1] = ks <= 0 && n > deploy && qr < hr ? hr - qr : 0;
    g.holes[hp(g, n) + H_WIDE] = plain;
  }
  eased(g, M);
  for (let n = 0; n < cap; n++) {
    const o = pt(g, n), wl = HALF[2 * n], wr = HALF[2 * n + 1], w = wl + wr;
    for (let e = 0; e < 2; e++) {
      let ql = ROOM[2 * n] + (e ? EASE[2 * n] : 0), qr = ROOM[2 * n + 1] + (e ? EASE[2 * n + 1] : 0);
      if (ql + qr > w) {
        if (ql >= wl && qr >= wr) {
          ql = wl;
          qr = wr;
        } else if (ql < wl) qr = w - ql;
        else ql = w - qr;
      }
      t[o + (e ? T_EL : T_UL)] = ql;
      t[o + (e ? T_ER : T_UR)] = qr;
    }
    const h = hp(g, n) + H_WIDE, plain = g.holes[h], all = t[o + T_UL] + t[o + T_UR];
    g.holes[h] = all > plain ? all - plain : 0;
  }
  // A rank's members are discs: where the room changes along the trail (the face of a wall with a gate in it), a
  // member just before or after the narrower point would reach into the wall with its front or its back. Each point
  // takes the least room within the largest member radius either way along the trail
  const j = Math.ceil(big / M.trailStep);
  for (let e = 0; e < 2; e++) {
    const iL = e ? T_EL : T_UL, iR = e ? T_ER : T_UR;
    if (j > 0) {
      for (let n = 0; n < cap; n++) {
        const o = pt(g, n);
        ROOM[2 * n] = t[o + iL];
        ROOM[2 * n + 1] = t[o + iR];
      }
      for (let n = 0; n < cap; n++) {
        let ql = ROOM[2 * n], qr = ROOM[2 * n + 1];
        for (let k = n > j ? n - j : 0, e = n + j < cap ? n + j : cap - 1; k <= e; k++) {
          if (ROOM[2 * k] < ql) ql = ROOM[2 * k];
          if (ROOM[2 * k + 1] < qr) qr = ROOM[2 * k + 1];
        }
        const o = pt(g, n);
        t[o + iL] = ql;
        t[o + iR] = qr;
      }
    }
    for (let n = 1; n < cap; n++) lower(t, pt(g, n), pt(g, n - 1), si, iL, iR);
    for (let k = cap - 2; k >= 0; k--) lower(t, pt(g, k), pt(g, k + 1), so, iL, iR);
  }
}

/**
 * What stands a little way into the column's way on one side for a short stretch (the end of a wall the probe could
 * not keep clear of, a stub of wall in a corridor) does not take room from the whole row: only the members it
 * stands before give way, closing up on their neighbours, and the rest of the row keeps its files (`lay`). A row
 * keeps its files by the usable width without such stretches; into `EASE`, per trail point and side, how much wider
 * than the usable width that is, from `SHORT`, how far each side is short of its half.
 *
 * A stretch short of room on one side counts in full where it is no longer than `PRESS_SHORT` of the marching width
 * along the trail, and not at all from `PRESS_LONG` on: beside a wall that goes on, the row moves over as a whole,
 * as it does without this. It counts only once the probe has walked past its end (`PRESS_SEEN`), which is well
 * before the front rank comes to it. Nor does it count where the way is short of more room than members closing up can make
 * good: where, within one marching width along the trail either way, the two sides are together short of more than
 * `PRESS_MOST` of the marching width (in full up to `PRESS_ALL`). That is a narrow place, which the column funnels
 * into in fewer files at the spacing it has in the open. Both shares change gradually, and so do the widths along
 * the trail, so that no row changes its shape at once.
 */
function eased(g: March, M: MarchRules): void {
  const cap = g.cap, st = M.trailStep, w = g.width;
  const all = PRESS_ALL * w, most = PRESS_MOST * w, reach = Math.ceil(w / st);
  // (the most the two sides are short of together within reach of each point: a sliding maximum)
  let any = false;
  for (let n = 0; n < cap; n++) {
    EASE[2 * n] = EASE[2 * n + 1] = 0;
    if (SHORT[2 * n] > 0 || SHORT[2 * n + 1] > 0) any = true;
  }
  if (!any) return;
  for (let side = 0; side < 2; side++) {
    for (let n = 0; n < cap; n++) {
      if (SHORT[2 * n + side] <= 0) continue;
      // (the stretch short of room on this side that begins here)
      let end = n;
      while (end + 1 < cap && SHORT[2 * (end + 1) + side] > 0) end++;
      const len = (end - n + 1) * st, seen = n * st;
      // (only once the probe is past it: a stretch it is still walking beside may yet be a long one, and the rows that
      // closed up for it would then move over after all. It comes in over the next stretch the probe walks)
      const k = (len <= PRESS_SHORT * w ? 1 : len >= PRESS_LONG * w ? 0 : 1 - smooth((len - PRESS_SHORT * w) / ((PRESS_LONG - PRESS_SHORT) * w)))
        * (seen >= PRESS_SEEN * w ? 1 : smooth(seen / (PRESS_SEEN * w)));
      if (k > 0) {
        for (let q = n; q <= end; q++) {
          let worst = 0;
          for (let j = q > reach ? q - reach : 0, e = q + reach < cap ? q + reach : cap - 1; j <= e && worst < most; j++) {
            const both = SHORT[2 * j] + SHORT[2 * j + 1];
            if (both > worst) worst = both;
          }
          const fit = worst <= all ? 1 : worst >= most ? 0 : 1 - smooth((worst - all) / (most - all));
          EASE[2 * q + side] = SHORT[2 * q + side] * k * fit;
        }
      }
      n = end;
    }
  }
}

/** A stretch of the way short of room on one side is one only its own members give way to where it is no longer than `PRESS_SHORT` marching widths, and not at all from `PRESS_LONG` on (see `eased`). */
const PRESS_SHORT = 0.75, PRESS_LONG = 1.25;
/** It counts in full once the probe is this many marching widths past it. */
const PRESS_SEEN = 0.25;
/** And where the way is short of no more than `PRESS_ALL` of the marching width within reach, not at all from `PRESS_MOST` on. */
export const PRESS_ALL = 0.28, PRESS_MOST = 0.36;

/** A way given less of the column than two cells' worth takes only the files nearest it where that is also less than this share of the way's own width (see `parted`). */
const THIN = 0.75;

/** Scratch for `parted`, per obstacle on the trail: its number, how wide the ways on its left and on its right are, the nearest edge of the way beyond it, whether a cross-section level with it gave the ways, how much the cross-section tells that its parting offset is taken from, and that offset. */
const K_E = 7, KNOWN = new Float64Array(K_E * 64);

/** Scratch for `parted`: the offsets across the trail that part the column between one way and the next, from the left, and the same by the nearest way alone. */
const SHARE_AT = new Float64Array(RAW_MAX + 3), NEAREST = new Float64Array(RAW_MAX + 3);

/** Scratch for `crossAt`: how wide the ways between and beyond the obstacles of a cross-section are, from the left. */
const WAYS = new Float64Array(RAW_MAX + 2);

/** Scratch for `bendWidths`: the reach on each side after both passes, per trail point. */
let BEND = new Float64Array(0);

/** Scratch for `usable`, left and right of every trail point: the room before it is spread along the trail, the half of the width allowed, how far the room is short of it within what the bend allows, and how much of that the rows do not go by (`eased`). */
let ROOM = new Float64Array(0), HALF = new Float64Array(0), SHORT = new Float64Array(0), EASE = new Float64Array(0);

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
    t[o + T_ODO] = t[oldTail + T_ODO];
    g.holes[(o / TRAIL) * HOLES] = 0;
  }
  // Return to the same distance as the retained trail. Counting the discarded look-ahead again
  // on every order would let the front march farther past the goal without taking a step.
  g.odo -= g.lead;
  g.rec = g.rec + k0 * st - g.lead;
  g.head = (g.head + k0) % cap;
  const hl = dmath.hypot(g.hx, g.hy) || 1;
  Object.assign(g, { px: g.x, py: g.y, phx: g.hx / hl, phy: g.hy / hl, lead: 0, pDone: false, pBarred: false, blocked: false, endB: Infinity, narrowB: Infinity, past: 0 });
  remeasure(gr, g, M);
}

/**
 * The envelope of the whole trail redone from the widths measured at each point (the narrowing first passed
 * backwards, then limited forwards at the widening rate), keeping only the narrow-place directions measured on the
 * spot, with the cross-sections and, unless `withUsable` is false (the probe is walking, see `usable`), the
 * usable widths; a narrow place nearer the probe than `g.narrowB` sets it.
 */
function remeasure(gr: MarchGround, g: March, M: MarchRules, withUsable = true): void {
  const st = M.trailStep, t = g.trail, cap = g.cap;
  // Back to the widths measured at each point, keeping only the narrow-place directions measured on the spot
  for (let k = 0; k < cap; k++) {
    const o = pt(g, k);
    t[o + T_L] = t[o + T_RL];
    t[o + T_R] = t[o + T_RR];
    if (t[o + T_HAS] !== 1) t[o + T_HAS] = 0;
    if (g.rec + k * st < g.narrowB && (t[o + T_RL] + t[o + T_RR] < g.width * M.narrow || waysNarrow(g, M, o))) g.narrowB = g.rec + k * st;
  }
  const si = M.narrowIn * st, so = M.narrowOut * st;
  for (let n = 1; n < cap; n++) pull(t, pt(g, n), pt(g, n - 1), si);
  for (let k = cap - 2; k >= 0; k--) pull(t, pt(g, k), pt(g, k + 1), so);
  for (let k = 0; k < cap; k++) crossAt(gr, g, M, pt(g, k));
  if (withUsable) usable(g, M);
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

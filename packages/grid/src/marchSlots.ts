/**
 * Column march: ranks and members. Which stretch of the trail each rank stands on right now (a rank wider than the
 * way folds into several short ranks and takes a longer stretch), each member's place in the column, the point a
 * member heads for this step, and whether a member should leave the column while it winds up.
 */
import { smooth } from '@pocketrts/determinism';
import type { March, MarchGround, MarchRules } from './marchTypes.js';
import { TP, trailAt, widthAt } from './marchTrail.js';

/** Length of each piece when working out how long a stretch a rank takes, in units of `MarchRules.scale`. */
const ROW_STEP = 4;

/**
 * How much further the outermost place of rank r moves than the rank's point on the trail, with the rank `b` behind
 * the probe: 1 where the cross-section keeps its direction; where it turns (on a bend, or towards the direction of a
 * narrow place), 1 plus its turn per unit of trail times the distance of the rank's furthest place from the trail.
 * The half width and the shift follow `marchSlot`'s, though not necessarily to the last bit: this only estimates a
 * pace.
 */
function wheelAt(g: March, M: MarchRules, r: number, b: number): number {
  const d = M.trailStep;
  trailAt(g, M, b - d);
  const ax = TP.lx, ay = TP.ly;
  trailAt(g, M, b + d);
  let turn = ax * TP.ly - ay * TP.lx;
  if (turn < 0) turn = -turn;
  trailAt(g, M, b);
  // The rank's half width and how far it has moved over, as `marchSlot` places it
  const rad = g.rowRad[r], L = TP.L > rad ? TP.L - rad : 0, R = TP.R > rad ? TP.R - rad : 0;
  const rw = g.rowW[r], half = (L + R < rw ? L + R : rw) / 2;
  const lo = half - L, hi = R - half, sh = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
  return 1 + turn / (2 * d) * ((sh < 0 ? -sh : sh) + half);
}

/** Set by `rowLength`: the rank's wheel factor (`wheelAt`), averaged over the stretch it takes; exactly 1 where no piece of it has a factor above 1, and without `MarchRules.wheel`. */
let WHEEL = 1;

/**
 * How long a stretch of trail rank r takes back from its leading edge `edge` (distance behind the probe). Each piece
 * counts for "usable width ÷ rank width" of its length (at most 1, at least 1 / `stretchMax`) towards one rank depth.
 * Where the way is wide enough a piece counts whole, so in the open the stretch is exactly one rank depth; where the
 * way is a fraction of the rank's width the stretch is that many times longer, up to `stretchMax`. The length of a
 * long folded rank changes smoothly across a change of width, without a jump. With `MarchRules.wheel` a piece on a
 * bend counts for more, by as much as the rank's outermost place moves further than its point on the trail: the
 * stretch is shorter there, and ranks pass a bend closed up along the trail.
 */
function rowLength(g: March, M: MarchRules, r: number, edge: number): number {
  const d = g.rowD[r], rw = g.rowW[r], pad = g.rowRad[r] * 2;
  const lo = 1 / M.stretchMax, piece = ROW_STEP * M.scale;
  let acc = 0, len = 0, squeezed = false;
  // For `wheel`: the wheel factor of each piece times its length, summed, and whether any piece had one above 1
  let turned = 0, w = 1, bent = false;
  WHEEL = 1;
  for (;;) {
    const q = (d - acc) * (squeezed ? 1 / lo : 1);
    if (q < 1e-6) {
      if (bent && len > 0) WHEEL = turned / len;
      return len;
    }
    const step = q < piece ? q : piece;
    let f = (widthAt(g, M, edge + len + step / 2) - pad) / rw;
    if (f >= 1) f = 1;
    else {
      squeezed = true;
      if (f < lo) f = lo;
    }
    if (M.wheel) {
      // On a bend the ranks keep their distance along the outside of it: along the trail they close up
      w = wheelAt(g, M, r, edge + len + step / 2);
      if (w > 1) {
        f *= w;
        squeezed = bent = true;
      } else w = 1;
    }
    if (acc + f * step >= d) {
      // Wide enough all the way: exactly one rank depth, with no accumulated rounding, so in the open the column is
      // bit for bit the formation it was made from
      const all = squeezed ? len + (d - acc) / f : d;
      if (bent && all > 0) WHEEL = (turned + w * (all - len)) / all;
      return all;
    }
    acc += f * step;
    len += step;
    turned += w * step;
  }
}

/**
 * Where each rank stands with the front rank `b` behind the probe: from the front rank back, one after another, each
 * taking the stretch `rowLength` gives. Results go to `rb` (distance of the rank's middle behind the probe), `rl`
 * (length of its stretch), `re` (how much further back it is than unfolded) and, when given, `wh` (how much further
 * the rank's outermost place moves than its point on the trail, averaged over its stretch: 1 without
 * `MarchRules.wheel`).
 */
export function rowsAt(g: March, M: MarchRules, b: number, rb: Float64Array, rl: Float64Array, re: Float64Array, wh?: Float64Array): void {
  let extra = 0;
  for (let r = 0; r < g.rows; r++) {
    const d = g.rowD[r];
    // The rank's middle when unfolded
    const c = b - g.rowA[r] + extra;
    const len = rowLength(g, M, r, c - d / 2);
    const e = extra + (len - d) / 2;
    rb[r] = b - g.rowA[r] + e;
    rl[r] = len;
    re[r] = e;
    if (wh) wh[r] = WHEEL;
    extra += len - d;
  }
}

/**
 * Result of `marchSlot`: the place and the direction of travel there, the point of the rank's middle line (same short
 * rank, lateral offset 0), the place's distance behind the probe along the trail, its lateral offset from the middle
 * line and the half width there (both after folding and narrowing), and the rank's current speed.
 */
export const SLOT = { x: 0, y: 0, hx: 0, hy: 0, cx: 0, cy: 0, b: 0, l: 0, half: 1, v: 0 };

/**
 * The place right now of the member in rank r, place c of the rank, lateral offset l (positive to the right of the
 * facing); the result goes to `SLOT`. The rank's stretch of trail comes from `rowsAt` (kept in the march). Folding
 * into short ranks: squeezed to half its width, every other member drops back half a stretch and then closes up
 * behind its neighbour; at a quarter, it folds again, and so on. Each fold first staggers members front to back and
 * only then closes them up sideways, so no two collide on the way. Sideways the rank closes up in proportion to the
 * usable width there; a rank narrower than the way keeps the trail as its middle line and only gives way beside an
 * obstacle. The cross-section follows the direction of the narrow place, not the column's heading. In the open the
 * place is the rank's point on the trail moved sideways by l.
 */
export function marchSlot(g: March, M: MarchRules, r: number, c: number, l: number): void {
  const rw = g.rowW[r], sp = g.rowSp[r], len = g.rowLen[r];
  // How many short ranks the rank folds into. With `wheel` the stretch is also shorter on a bend, so the folding is
  // taken from the usable width at the rank's middle instead
  let m = len / g.rowD[r];
  if (M.wheel) {
    const fw = (widthAt(g, M, g.rowB[r]) - g.rowRad[r] * 2) / rw;
    m = fw >= 1 ? 1 : fw * M.stretchMax < 1 ? M.stretchMax : 1 / fw;
  }
  const E = M.foldEase;
  let ph = 0, dc = 0;
  for (let k = 0, p2 = 1; k < 7 && p2 < m; k++, p2 *= 2) {
    const bit = (c >> k) & 1;
    ph += (bit - 0.5) * smooth((m / p2 - 1) / E) / (2 * p2);
    dc += (0.5 - bit) * p2 * smooth((m / p2 - 1 - E) / E);
  }
  const b = g.rowB[r] + ph * len;
  trailAt(g, M, b);
  // The rank also keeps its own largest radius clear of obstacles on each side
  const rad = g.rowRad[r], L = TP.L > rad ? TP.L - rad : 0, R = TP.R > rad ? TP.R - rad : 0;
  const k = Math.min(1, (L + R) / rw), half = rw * k / 2;
  const lo = half - L, hi = R - half;
  const sh = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
  const ll = (l + dc * sp) * k, lat = sh + ll;
  SLOT.x = TP.x + TP.lx * lat;
  SLOT.y = TP.y + TP.ly * lat;
  SLOT.hx = TP.ly;
  SLOT.hy = -TP.lx;
  SLOT.cx = TP.x + TP.lx * sh;
  SLOT.cy = TP.y + TP.ly * sh;
  SLOT.b = b;
  SLOT.l = ll;
  // Half width there: half the column's width in the open, half the usable width where that is less
  const room = L + R < g.width ? L + R : g.width;
  SLOT.half = Math.max(room / 2, sp / 2);
  SLOT.v = g.v * g.rowK[r];
}

/** Result of `marchFollow`: the point to head for this step. */
export const FOLLOW = { x: 0, y: 0 };
/** What `marchFollow` returns: head for the place; close in towards the middle line and go along with the rank; neither the place nor the rank is in reach (find your own way). */
export const FOLLOW_SLOT = 0, FOLLOW_SQUEEZE = 1, FOLLOW_APART = 2;

/**
 * Which point the member standing at (ux, uy) heads for this step, into `FOLLOW`. Its place must be in `SLOT` (from
 * `marchSlot`).
 * - The place can be stood on and walked to in a straight line: head for it.
 * - The place is out of reach but the point on the rank's middle line is in sight: an obstacle has cut this side
 *   narrower, so the member closes in towards the middle line and goes along with its rank. From the middle point
 *   towards the place, the line runs up to the obstacle: that is the width left on this side, and the member stands at
 *   the same share of it as its offset is of the half width there (`SLOT.l` ÷ `SLOT.half`). The outermost member is at
 *   the obstacle and the others spread inwards, instead of all crowding at its edge. When the place itself can be
 *   stood on and reached from the middle point (only a small obstacle is in this member's way), this side is no
 *   narrower and the place stands. With the chosen point out of sight for a moment (round a corner), the member heads
 *   for the middle point first.
 * - Not even the middle point is in sight (a wall, a building, a river in between): returns `FOLLOW_APART` and leaves
 *   `FOLLOW` alone; the member finds its own way along its route.
 */
export function marchFollow(gr: MarchGround, ux: number, uy: number): number {
  const px = SLOT.x, py = SLOT.y, cx = SLOT.cx, cy = SLOT.cy, l = SLOT.l;
  if (gr.standable(px, py) && !gr.lineBlocked(ux, uy, px, py)) {
    FOLLOW.x = px;
    FOLLOW.y = py;
    return FOLLOW_SLOT;
  }
  if (gr.lineBlocked(ux, uy, cx, cy)) return FOLLOW_APART;
  const reach = gr.lineReach(cx, cy, px, py);
  let k = reach < 1 || !gr.standable(px, py) ? reach * (l < 0 ? -l : l) / SLOT.half : 1;
  if (k > 1) k = 1;
  const qx = cx + (px - cx) * k, qy = cy + (py - cy) * k;
  if (gr.lineBlocked(ux, uy, qx, qy)) {
    FOLLOW.x = cx;
    FOLLOW.y = cy;
  } else {
    FOLLOW.x = qx;
    FOLLOW.y = qy;
  }
  return FOLLOW_SQUEEZE;
}

/**
 * While the column winds up (`g.tail`), whether the member standing at (ux, uy), with its spot at the goal at
 * (dx, dy), should leave for the spot: its rank has passed the goal, or no narrow place lies ahead of its place and
 * the spot is in plain sight. Its place must be in `SLOT` (from `marchSlot`).
 */
export function marchRelease(gr: MarchGround, g: March, ux: number, uy: number, dx: number, dy: number): boolean {
  return SLOT.b <= g.endB || (SLOT.b < g.narrowB && !gr.lineBlocked(ux, uy, dx, dy));
}

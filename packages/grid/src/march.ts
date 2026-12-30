/**
 * Column march: setting a group marching, forming up again, turning onto a new route, how the probe walks, how fast
 * and how far the front rank moves each step, and the tally of the members.
 *
 * The probe takes the route a single unit would take; it does not pick a wider way because the column is wide.
 * Charging for ground near obstacles would bend the route and make the whole block turn with it, so the column goes
 * straight and closes up where the way is narrow. Only where that route runs close round an obstacle with open
 * ground on its other side does the probe walk beside it at the column's half width (`keepClear`).
 *
 * Results are deterministic: the same calls with the same inputs give the same bits.
 */
import { dmath } from '@pocketrts/determinism';
import { nearestCell } from './cells.js';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { occupiedSection, type Passage } from './motionPassage.js';
import { flowDirection, type FlowField } from './flowfield.js';
import type { Formation } from './formation.js';
import { flowOrder, marchDepth, rankBehind, runBehind, slowRun } from './marchFlow.js';
import { layout } from './marchLayout.js';
import { BESIDE, besideWalk, endPorousWalk, forgetMarch, passageWidth, porousWalk } from './marchChoke.js';
import { HOLES, TP, TRAIL, TRAIL_MAX, addPoint, approachRange, cutAhead, fileAlignment, layTrail, nearCell, parallelSpan, routeCut, trailAt, usable, widthAt, wings } from './marchTrail.js';
import {
  MEMBER_ENGAGED, MEMBER_FREE, MEMBER_OPPOSED, MEMBER_OUT, type March, type MarchGround, type MarchMembers, type MarchRules,
} from './marchTypes.js';

/** The furthest the probe walks in one go, in units of `MarchRules.scale`; further is split into steps, each turning and checking its cell on its own. */
const PROBE_SUB = 2;
/** Seconds over which the front rank's top speed eases towards what the column's shape allows (see `paceTop`). */
const PACE_EASE = 0.5;
/** A column whose fastest place moves slower than this, in world units per second, stands. */
const STAND = 0.05;
/** The members are tallied every this many steps (a power of two). */
const TALLY = 8;

/** What `createMarch` needs to know about the order. */
export interface MarchOrder {
  /** The movement layer the group marches on; the ground passed along must be that layer's. */
  layer: number;
  /** The centre of the group: the column forms up round it, the front rank at its front (see `lead`). */
  x: number;
  y: number;
  /**
   * (x, y) is where the members of the front rank stand instead, and the column forms up behind it: the front rank
   * leads from where it is, and every other rank falls in behind it, whichever side of it its members stand on now.
   * Default false.
   */
  lead?: boolean;
  /** The goal, and the cell it is in. */
  destX: number;
  destY: number;
  destCell: number;
  /** Whether the front rank halts while enough members are engaged. */
  hold: boolean;
  /** The facing at the goal. */
  fx: number;
  fy: number;
  /**
   * The members' ranks, from `lineFormation` (member speeds in world units per second): the arrival layout, and the
   * order the column is laid out in on the way. Each member keeps its rank, place and lateral offset. The march pace
   * is the slowest rank's full speed (`Formation.rowRun`).
   */
  formation: Formation;
  /**
   * Where each member stands now, in the order of `formation`'s members. With it, members that stand scattered
   * (`MarchRules.spread`) gather first: the column is laid out along the route where every member can be on its
   * place soonest, each walking at its own full speed (the slow ones a short way, the fast ones further, back from
   * ahead where they stand ahead), whatever `x`, `y` and `lead` say, and it stands there (`March.gather`) until it
   * is told that they are. Members that stand together set off at once, as without it.
   */
  at?: readonly { x: number; y: number }[];
}

/**
 * Set a group marching. The march is appended to `marches`, or reuses the first one in it that is no longer alive
 * (so its `id` is its index there). Whether a group is compact enough to march together is the game's call, before
 * it asks.
 *
 * A reused march keeps its arrays but nothing of what they held: whatever is read before it is written again (the
 * members' spots, what holds a place back, what was found about the obstacles on its way) is reset here, so a march
 * set going in a reused one moves bit for bit as a new one would.
 */
export function createMarch(marches: March[], gr: MarchGround, M: MarchRules, order: MarchOrder): March {
  const { layer, x, y, destX, destY, destCell, hold, fx, fy, formation: f, lead = false } = order;
  const n = f.row.length;
  let g = marches.find(m => !m.alive);
  if (!g) {
    const e = new Float64Array(0), z = new Int32Array(0);
    g = {
      id: marches.length, trail: e, holes: e, rowA: new Float32Array(0), rowW: e, rowD: e, rowSp: e, rowN: e, rowRad: e, rowRun: e, rowStart: z, rowClass: z, runAt: z, runN: z, runRun: e, blockRun: z, blockK: z, blockAt: z, order: z, flowAt: z, flowFile: z,
      mLat: e, mKind: z, mRank: z, mRun: z, mB: e, mT: e, mX: e, mY: e, mHx: e, mHy: e, mCx: e, mCy: e, mHalf: e, mLag: e, mNear: e, mHome: new Uint8Array(0), mSpotX: e, mSpotY: e, mVx: e, mVy: e, mSlow: e, mWait: e, mStood: z, mBlock: new Uint8Array(0), mMember: new Uint8Array(0), mEmpty: z,
    } as March;
    marches.push(g);
  }
  const wide = f.width, width = Math.min(wide, M.widthMax), depth = f.depth, rows = f.rowW.length;
  // The probe leads the front rank by as far as the column takes to narrow from the formation's width (as it stands
  // when it sets out, and on the way to its goal) to nothing, so that a narrow place is known before the front rank
  // has to start narrowing for it
  const ahead = wide / 2 / M.narrowIn + M.probePad;
  // The trail must hold the column in single file, and as much again for places that stand off their closest (round
  // a bend, where files run together), plus the probe's lead
  let single = 0;
  for (let r = 0; r < rows; r++) single += f.rowD[r] * f.rowN[r];
  const cap = Math.min(TRAIL_MAX, Math.ceil((2 * single + ahead) / M.trailStep) + 8);
  if (g.trail.length < cap * TRAIL) g.trail = new Float64Array(cap * TRAIL);
  if (g.holes.length < cap * HOLES) g.holes = new Float64Array(cap * HOLES);
  if (g.rowA.length < rows) {
    g.rowA = new Float32Array(rows);
    g.rowW = new Float64Array(rows);
    g.rowD = new Float64Array(rows);
    g.rowSp = new Float64Array(rows);
    g.rowN = new Float64Array(rows);
    g.rowRad = new Float64Array(rows);
    g.rowRun = new Float64Array(rows);
    g.rowStart = new Int32Array(rows + 1);
    g.rowClass = new Int32Array(rows);
  }
  if (g.mB.length < n) {
    g.runAt = new Int32Array(n);
    g.runN = new Int32Array(n);
    g.runRun = new Float64Array(n);
    g.blockRun = new Int32Array(n + 1);
    g.blockK = new Int32Array(n);
    g.blockAt = new Int32Array(n + 1);
    g.mKind = new Int32Array(n);
    g.mRank = new Int32Array(n);
    g.mRun = new Int32Array(n);
    g.order = new Int32Array(n);
    g.flowAt = new Int32Array(n);
    g.flowFile = new Int32Array(n);
    g.mLat = new Float64Array(n);
    g.mB = new Float64Array(n);
    g.mT = new Float64Array(n);
    g.mX = new Float64Array(n);
    g.mY = new Float64Array(n);
    g.mHx = new Float64Array(n);
    g.mHy = new Float64Array(n);
    g.mCx = new Float64Array(n);
    g.mCy = new Float64Array(n);
    g.mHalf = new Float64Array(n);
    g.mLag = new Float64Array(n);
    g.mNear = new Float64Array(n);
    g.mHome = new Uint8Array(n);
    g.mSpotX = new Float64Array(n).fill(NaN);
    g.mSpotY = new Float64Array(n).fill(NaN);
    g.mVx = new Float64Array(n);
    g.mVy = new Float64Array(n);
    g.mSlow = new Float64Array(n);
    g.mWait = new Float64Array(n);
    g.mStood = new Int32Array(n);
    g.mBlock = new Uint8Array(n);
    g.mMember = new Uint8Array(n);
    g.mEmpty = new Int32Array(n);
  }
  forgetPlaces(g, n);
  forgetMarch(g);
  // Rounded to single precision first, like offsets a game keeps per member in a Float32Array: in the open each rank
  // then stands bit for bit where its members' own offsets put them
  const front = Math.fround(f.rowFa[0]);
  let big = 0, at = 0, speed = Infinity;
  for (let r = 0; r < rows; r++) {
    if (f.rowRun[r] < speed) speed = f.rowRun[r];
    g.rowA[r] = Math.fround(f.rowFa[r]) - front;
    g.rowW[r] = f.rowW[r];
    g.rowD[r] = f.rowD[r];
    g.rowSp[r] = f.rowW[r] / f.rowN[r];
    g.rowN[r] = f.rowN[r];
    g.rowRad[r] = f.rowRad[r];
    g.rowRun[r] = f.rowRun[r];
    if (f.rowRad[r] > big) big = f.rowRad[r];
    g.rowClass[r] = f.rowClass[r];
    g.rowStart[r] = at;
    g.mRank.fill(r, at, at + f.rowN[r]);
    at += f.rowN[r];
  }
  g.rowStart[rows] = at;
  for (let m = 0; m < n; m++) {
    const i = g.rowStart[f.row[m]] + f.col[m];
    g.mLat[i] = f.fl[m];
    g.mKind[i] = f.kind[m];
  }
  Object.assign(g, {
    alive: true, layer, destX, destY, destCell,
    speed, hold, engaged: 0, free: 0, cEngaged: 0, cFree: 0, cOpposed: 0, fx, fy, arrived: false, blocked: false, loose: false, opposedT: 0, n,
    cnt: 0, sx: 0, sy: 0, cap, width, turnWidth: undefined, departure: undefined, wide, depth, open: wide + big, ahead, rows, runs: 0, blocks: 0, tail: false, gather: false,
    // The column stands in its formation over the last stretch before the goal, as deep as the formation
    deploy: depth + M.trailStep,
    laid: false, rear: 0, vMax: 0, squeeze: 1, flow: speed, flowAlong: speed, probeIn: 0, pace: 0, drawn: 0, ease: Infinity, cEase: Infinity, split: false, splitLag: undefined,
  });
  flowOrder(g);
  // (each run as fast as its slowest member: the unit classes of a rank may differ)
  g.runRun.fill(Infinity, 0, g.runs);
  for (let m = 0; m < n; m++) {
    const u = g.mRun[g.rowStart[f.row[m]] + f.col[m]];
    if (f.speed[m] < g.runRun[u]) g.runRun[u] = f.speed[m];
  }
  if (order.at && gatherAt(gr, g, M, f, order.at)) return g;
  if (lead) {
    const u = slowRun(g), deep = marchDepth(g), folded = foldsUp(g, deep, wayLength(gr, g, x, y, dmath.hypot(destX - x, destY - y), deep + g.deploy));
    anchor(gr, g, M, x, y, false, 0, headOn(g, u, runBehind(g, u, false), runBehind(g, u, folded)));
  } else anchor(gr, g, M, x, y, false);
  return g;
}

/**
 * Forget what the first n places held for their members: the spot each goes over to, what holds it back for its
 * member, and whether its way to the spot is blocked. Their members write them again on the next step, after the
 * layout has read them once.
 */
function forgetPlaces(g: March, n: number): void {
  g.mSpotX.fill(NaN, 0, n);
  g.mSpotY.fill(NaN, 0, n);
  g.mWait.fill(0, 0, n);
  g.mBlock.fill(0, 0, n);
}

/** How many times the search for where a scattered column gathers narrows its range, each way. */
const GATHER_STEPS = 28;

/**
 * Lay out a column whose members stand scattered (`MarchRules.spread`) where they gather, and have it stand there
 * (`March.gather`); returns false, with nothing done, for members that stand together.
 *
 * The column is first laid out along the route with its middle at the middle of its members. Moved as it is laid
 * out, it then goes where the last member to reach its place does so soonest, each member walking straight at its
 * own full speed: the least, over where the column could be, of the longest walk ÷ speed of any member. That time
 * falls and rises again along any line (it is the longest of distances, each divided by a speed), so the place is
 * found by narrowing a range along x, and for each x along y. Slow members thus walk a short way and fast ones
 * further; where the fast stand ahead of the slow on the way, they come back to meet them.
 * @param at Where each member of formation `f` stands.
 */
function gatherAt(gr: MarchGround, g: March, M: MarchRules, f: Formation, at: readonly { x: number; y: number }[]): boolean {
  const n = at.length;
  let cx = 0, cy = 0;
  for (let m = 0; m < n; m++) {
    cx += at[m].x;
    cy += at[m].y;
  }
  cx /= n;
  cy /= n;
  let reach = 0;
  for (let m = 0; m < n; m++) reach = Math.max(reach, dmath.hypot(at[m].x - cx, at[m].y - cy));
  const body = Math.max(marchDepth(g), dmath.hypot(g.wide, g.depth)) / 2;
  if (reach <= M.spread * body) return false;
  anchor(gr, g, M, cx, cy, false, -1, 0, true);
  // Per member, how far it stands from its place, as a vector: moving the column by (dx, dy) leaves it that less
  const qx = new Float64Array(n), qy = new Float64Array(n);
  for (let m = 0; m < n; m++) {
    const i = g.rowStart[f.row[m]] + f.col[m];
    qx[m] = at[m].x - g.mX[i];
    qy[m] = at[m].y - g.mY[i];
  }
  const [dx, dy] = gatherOffset(qx, qy, f.speed);
  anchor(gr, g, M, cx + dx, cy + dy, false, -1, 0, true);
  g.gather = true;
  return true;
}

/** Translate the assigned places to minimize the last arrival time.
 * The slowest members constrain the shift most strongly. */
export function gatherOffset(qx: Float64Array, qy: Float64Array, speed: ArrayLike<number>): [number, number] {
  const n = qx.length;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let m = 0; m < n; m++) {
    if (qx[m] < x0) x0 = qx[m];
    if (qx[m] > x1) x1 = qx[m];
    if (qy[m] < y0) y0 = qy[m];
    if (qy[m] > y1) y1 = qy[m];
  }
  // The longest any member takes to its place with the column moved by (dx, dy), squared
  const time = (dx: number, dy: number): number => {
    let t = 0;
    for (let m = 0; m < n; m++) {
      const ex = qx[m] - dx, ey = qy[m] - dy, s = speed[m], q = (ex * ex + ey * ey) / (s * s);
      if (q > t) t = q;
    }
    return t;
  };
  let bestY = 0;
  const down = (dx: number): number => {
    let a = y0, b = y1;
    for (let k = 0; k < GATHER_STEPS; k++) {
      const p = a + (b - a) / 3, q = b - (b - a) / 3;
      if (time(dx, p) < time(dx, q)) b = q;
      else a = p;
    }
    bestY = (a + b) / 2;
    return time(dx, bestY);
  };
  let a = x0, b = x1;
  for (let k = 0; k < GATHER_STEPS; k++) {
    const p = a + (b - a) / 3, q = b - (b - a) / 3;
    if (down(p) < down(q)) b = q;
    else a = p;
  }
  const dx = (a + b) / 2;
  down(dx);
  return [dx, bestY];
}

/**
 * Whether a column with `dl` to go in a straight line forms up already folded to the marching width (`deep` long,
 * see `marchDepth`): its formation is wider than that, and the way is longer than the folded column and the stretch
 * where it deploys. A shorter way it walks in its formation.
 */
function foldsUp(g: March, deep: number, dl: number): boolean {
  return deep > g.depth && dl > deep + g.deploy;
}

/**
 * A broad rank cannot steer across both legs of a hairpin. Walk two points along the field,
 * two approach lengths apart. If the route doubles back across a wall into a confined leg,
 * use just the local approach for steering and fold the files by the room along the trail.
 * Only checked when choosing a route, never by each rank or on each step.
 */
function returnSpan(gr: MarchGround, g: March, M: MarchRules, f: FlowField, start: number): number | undefined {
  const span = approachRange(M, g.width), T = gr.cellSize;
  if (span <= 0 || span >= g.width || g.width < g.wide) return;
  let rear = start, front = start, length = 0;
  for (let i = 0; i < gr.w * gr.h; i++) {
    const dir = flowDirection(f, front);
    if (dir >= DIR_HERE) break;
    front += DIRX[dir] + DIRY[dir] * gr.w;
    length += dir & 1 ? Math.SQRT2 * T : T;
    if (length < 2 * span) continue;
    while (rear !== front) {
      const back = flowDirection(f, rear), step = back & 1 ? Math.SQRT2 * T : T;
      if (length - step < 2 * span) break;
      rear += DIRX[back] + DIRY[back] * gr.w;
      length -= step;
    }
    const x = front % gr.w, y = Math.floor(front / gr.w);
    const rx = rear % gr.w, ry = Math.floor(rear / gr.w);
    // On a semicircle the chord is 2/pi of the walk. Allow for the cell corners.
    if (dmath.hypot(x - rx, y - ry) * T <= length * 2 / Math.PI + T
      && gr.lineBlocked((rx + 0.5) * T, (ry + 0.5) * T, (x + 0.5) * T, (y + 0.5) * T)
      && passageWidth(gr, x, y, g.width) <= span) return span;
  }
}

/**
 * How long the way from (x, y) to the goal is, as far as `foldsUp` asks: the straight line (`dl`) where nothing
 * stands in it, else the route's length, followed no further than `enough`.
 */
function wayLength(gr: MarchGround, g: March, x: number, y: number, dl: number, enough: number): number {
  if (dl > enough || !gr.lineBlocked(x, y, g.destX, g.destY)) return dl;
  const f = gr.field(g.destCell);
  // (a route still being searched is finished on the spot, as for a new route)
  if (f.pending) gr.finish(f);
  return Math.max(dl, fieldLength(gr, f, gr.cellAt(x, y), enough));
}

function fieldLength(gr: MarchGround, f: FlowField, c: number, enough: number): number {
  const T = gr.cellSize;
  let len = 0;
  for (let i = 0; i < gr.w * gr.h && len <= enough; i++) {
    const dir = flowDirection(f, c);
    if (dir === DIR_NONE || dir === DIR_HERE) break;
    len += DIRX[dir] !== 0 && DIRY[dir] !== 0 ? T * Math.SQRT2 : T;
    c += DIRX[dir] + DIRY[dir] * gr.w;
  }
  return len;
}

/** A column straddling a hairpin faces both ways. A return order shortens
 * the walk from the rear by most of the occupied length, even when the
 * goal lies ahead of the front in screen coordinates. */
export function returnTrail(gr: MarchGround, g: March, M: MarchRules, cell: number) {
  if (!g.turnWidth || g.rear - g.lead < g.turnWidth) return;
  trailAt(g, M, g.rear);
  if (!gr.standable(TP.x, TP.y) || !gr.lineBlocked(g.x, g.y, TP.x, TP.y)) return;
  const rear = gr.cellAt(TP.x, TP.y), front = gr.cellAt(g.x, g.y);
  const field = gr.field(cell);
  if (field.pending) gr.finish(field);
  if (flowDirection(field, rear) === DIR_NONE || flowDirection(field, front) === DIR_NONE) return;
  const ahead = fieldLength(gr, field, front, Infinity);
  const behind = fieldLength(gr, field, rear, ahead);
  if (ahead - behind <= (g.rear - g.lead) / 2) return;
  // Record both legs before the caller recycles the march. The last
  // ranks may still need the bend after the new front is in place.
  const points = occupiedTrail(gr, g, M);
  if (points.length < 2 || points.length * M.trailStep < g.rear - g.lead) return;
  for (const p of points) {
    p.hx = -p.hx;
    p.hy = -p.hy;
  }
  return { points: points.reverse(), width: g.turnWidth };
}

/**
 * How far on along the route from where its members stand the front rank's place is put when a column is laid out
 * behind its front rank with the other ranks standing ahead of it. The places move at the march pace from the first
 * step, and every member makes for its own at its own full speed: a front rank faster than the pace comes up with a
 * place ahead of it, while the slowest rank walks back to meet its own. Both are on their places at the same moment
 * when the front rank's place starts this far on, and the column is formed in the shortest time. A front rank no
 * faster than the pace gets its place where it stands.
 * @param u The slowest run (see `March.runs`).
 * @param ahead How far ahead of the front rank that run stands now.
 * @param behind How far behind the front rank its place will be.
 */
function headOn(g: March, u: number, ahead: number, behind: number): number {
  const f = g.rowRun[0], s = g.runRun[u];
  return f > s && ahead + behind > 0 ? ((ahead + behind) * (f - s)) / (f + s) : 0;
}

/**
 * Lay the column along the route, beginning at the rear when forming around a centre. The probe walks out
 * one column depth plus its lead so the front rank starts one depth along the walkable route.
 * @param x, y The centre of the group (`front` false: the column forms up round it, the front rank at its front), or
 *   the front rank's position (`front` true).
 * @param at With `front` false, the rank whose middle (x, y) is instead of the column's (−1: the column's).
 * @param on The front rank's place is put this much further on along the route (see `headOn`).
 * @param mid With `front` false, (x, y) is the column's middle whatever its ranks' speeds (see `gatherAt`).
 */
export function anchor(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, front: boolean, at = -1, on = 0, mid = false): void {
  g.departure = undefined;
  // The front rank must not start where nobody can stand
  const c0 = gr.cellAt(x, y);
  if (gr.probeBlocked?.(x, y, x, y) ?? gr.solid(c0)) {
    const c = gr.nearestFree(c0, 20);
    x = (c % gr.w + 0.5) * gr.cellSize;
    y = (((c / gr.w) | 0) + 0.5) * gr.cellSize;
  }
  const dx = g.destX - x, dy = g.destY - y, dl = dmath.hypot(dx, dy) || 1;
  if (!front) g.turnWidth = undefined;
  // At the destination the order's facing is the only remaining direction.
  let hx = dx || dy ? dx / dl : g.fx, hy = dx || dy ? dy / dl : g.fy;
  if (gr.lineBlocked(x, y, g.destX, g.destY)) {
    // The route does not set off straight for the goal: face the furthest point in sight along it. A route still
    // being searched is finished on the spot, as for a new route
    const f = gr.field(g.destCell);
    if (f.pending) gr.finish(f);
    g.turnWidth ??= returnSpan(gr, g, M, f, gr.cellAt(x, y));
    if (lookAhead(gr, g, M, f, gr.cellAt(x, y), x, y, false)) {
      const ax = AIM.x - x, ay = AIM.y - y, al = dmath.hypot(ax, ay);
      if (al > 1e-6) {
        const ha = dmath.atan2(ay, ax), a = ha + faceAhead(gr, g, M, f, gr.cellAt(x, y), x, y, ha, 0, AIM.n, al);
        hx = dmath.cos(a);
        hy = dmath.sin(a);
      }
    }
  }
  let along = 0, folded = false, deep = 0;
  if (!front) {
    // The column forms up along the route: its rear as far behind the centre as there is room for (at most half its
    // depth), and from there its depth on along the way the probe walks. Laid out straight round the centre instead,
    // the ranks of a column that forms up in a cramped place, or whose route sets off round a corner, would have their
    // places in or behind a wall. Going further than its depth folded to the marching width and the stretch
    // where it deploys, it forms up already folded (that depth): narrowing as it set off, the ranks behind, still
    // standing, would be overrun by the ranks ahead growing longer. A shorter way it walks in its formation
    deep = marchDepth(g);
    folded = foldsUp(g, deep, wayLength(gr, g, x, y, dl, deep + g.deploy));
    const fold = folded ? deep : g.depth;
    // Folded, the column is some times as long as its formation is deep, and its places are not where its members
    // stand: round the centre the ranks ahead of it have their places ahead of them and come up with them at their own
    // full speed, the ranks behind it have theirs behind them and wait for them. The slowest rank cannot come up with
    // a place that sets off ahead of it at its own full speed, so the column is laid out no further on than has that
    // rank's place where it stands
    let half = fold / 2;
    if (at >= 0) half = Math.max(0, fold - rankBehind(g, at, folded));
    else if (folded && !mid) {
      const slow = slowRun(g), on = runBehind(g, slow, true) - runBehind(g, slow, false) + g.depth / 2;
      if (on < fold / 2) half = fold - (on > 0 ? on : 0);
    }
    const reach = gr.lineReach(x, y, x - hx * half, y - hy * half);
    const back = reach >= 1 ? half : Math.max(0, half * reach - gr.cellSize / 2);
    const bx = x - hx * back, by = y - hy * back;
    if (back > 0 && !(gr.probeBlocked?.(x, y, bx, by) ?? gr.blocked(gr.cellAt(bx, by)))) {
      x = bx;
      y = by;
    }
    along = fold;
  }
  // Straight to a goal so near that the column could not narrow to the marching width and widen again before it
  // arrives, it keeps the formation's width all the way
  const turn = (g.wide - g.width) / 2, wide = !front && !folded && deep > g.depth && !gr.lineBlocked(x, y, g.destX, g.destY)
    && dl < along + g.deploy + turn / M.narrowIn + turn / M.narrowOut;
  layTrail(g, M, x, y, hx, hy, !front);
  // Formed up round a centre in its formation, the column keeps the formation's width on the trail up to where the
  // front rank stands, one depth on, and narrows from there; formed up folded it keeps the marching width throughout
  Object.assign(g, {
    odo: 0, odoWide: front || folded ? -Infinity : wide ? Infinity : along + on, laidOdo: 0,
    x, y, hx, hy, px: x, py: y, phx: hx, phy: hy, head: 0, rec: 0, v: 0,
    lead: 0, pDone: false, pBarred: false, narrowB: Infinity, endB: Infinity, tail: false, past: 0, windUp: 0,
    field: gr.lineBlocked(x, y, g.destX, g.destY) ? gr.field(g.destCell) : null,
  });
  along += on;
  probeMove(gr, g, M, g.ahead + along);
  // The front rank one column depth on from where the probe set out; no further than the probe got
  if (along) g.lead = g.lead > along ? g.lead - along : 0;
  placeFront(g, M);
  g.laid = false;
  layout(g, M, 0);
  // The front rank sets off from rest, gathering speed no faster than its members do
  g.pace = 0;
}

/**
 * A bend can put the centre of the laid-out ranks well away from the pivot.
 * Correct the origin by that error, retaining the closest walkable layout
 * if a wall or the end of the route prevents a centred turn.
 */
export function centreRanks(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, cx: number, cy: number) {
  let best = Infinity, bx = x, by = y;
  const n = g.rowStart[g.rows];
  for (let pass = 0; pass < 4; pass++) {
    let sx = 0, sy = 0;
    for (let j = 0; j < n; j++) {
      sx += g.mX[j];
      sy += g.mY[j];
    }
    const dx = cx - sx / n, dy = cy - sy / n, error = dx * dx + dy * dy;
    if (error >= best) {
      anchor(gr, g, M, bx, by, false);
      return { x: bx, y: by };
    }
    if (error < M.scale * M.scale || pass === 3 || gr.lineBlocked(x, y, x + dx, y + dy)) break;
    best = error;
    bx = x;
    by = y;
    x += dx;
    y += dy;
    anchor(gr, g, M, x, y, false);
  }
  return { x, y };
}

/**
 * Turn a marching group onto a new route (the same members ordered elsewhere). For a march still on its way: one
 * that has arrived or is winding up is not asked.
 *
 * - Where the new route sets off ahead (the cosine between the front rank's heading and the direction to where the
 *   route sets off, from the front rank or else from the middle of the column, is at least `pivotCos`), the column
 *   and its trail stay and the front rank wheels onto the new route: the stretch of trail the probe had walked ahead
 *   of the front rank is dropped, the probe returns to the front rank and walks out its lead along the new route,
 *   turning no faster than it ever does. The points kept get their envelope redone from the widths measured at each:
 *   narrowing passed back from the dropped stretch is gone, narrow places behind still count.
 * - Otherwise the column forms up again along the new route round the middle of where its places are, with the ranks
 *   and places it has: its front rank is at the front of the new column, and every member walks straight to its
 *   place. Its rear would otherwise follow its front rank the whole way round.
 *
 * Returns whether the column turned round for a route that sets off behind it (the cosine is below `reverseCos`):
 * it is laid out afresh behind its front rank, whose place leads on at once, and the places of each rank are
 * mirrored, which the game applies to its members. The ranks walk through each other to fall in.
 */
export function rerouteMarch(gr: MarchGround, g: March, M: MarchRules, destX: number, destY: number, destCell: number,
  hold: boolean, fx: number, fy: number): boolean {
  const cos = newBearing(gr, g, M, destX, destY, destCell, hold, fx, fy);
  if (cos < M.reverseCos) {
    // Ordered behind it: the front rank turns round and leads on at once (its place a stretch ahead of it, see
    // `headOn`), and the column is laid out behind it afresh, on the far side of it from the goal. Every other rank stands between the front rank and the
    // goal now: its members walk back to their places behind the front rank, or are passed by it and fall in, and
    // nobody goes ahead of it. Each member keeps the side it marches on, so the places of a rank are mirrored
    for (let r = 0; r < g.rows; r++) {
      for (let a = g.rowStart[r], b = g.rowStart[r + 1] - 1; a <= b; a++, b--) {
        const la = g.mLat[a], ka = g.mKind[a];
        g.mLat[a] = -g.mLat[b];
        g.mLat[b] = -la;
        g.mKind[a] = g.mKind[b];
        g.mKind[b] = ka;
      }
    }
    // (the unit classes of a rank have changed sides with their places: the same runs, each where its members are;
    // what a place held for its member now belongs to another)
    flowOrder(g);
    forgetPlaces(g, g.rowStart[g.rows]);
    // The column was moving: its front rank keeps the speed it has instead of setting off from rest
    const pace = g.pace, slow = slowRun(g), ahead = g.mB[g.runAt[slow]] - g.mB[0];
    anchor(gr, g, M, g.x, g.y, true, -1, headOn(g, slow, ahead, runBehind(g, slow, true)));
    g.pace = pace;
    return true;
  }
  if (cos < M.pivotCos) {
    let x = 0, y = 0;
    const n = g.rowStart[g.rows];
    for (let i = 0; i < n; i++) {
      x += g.mX[i];
      y += g.mY[i];
    }
    const pace = g.pace;
    anchor(gr, g, M, x / n, y / n, false);
    g.pace = pace;
    return false;
  }
  steerOntoRoute(gr, g, M);
  return false;
}

/** The occupied centre line, front first. Copy geometry only. The new
 * ranks need their own measurements of available width and file spacing. */
export function occupiedTrail(gr: MarchGround, g: March, M: MarchRules) {
  const points = [];
  for (let b = g.lead; b <= g.rear + M.trailStep; b += M.trailStep) {
    trailAt(g, M, b);
    const prev = points[points.length - 1];
    if (!gr.standable(TP.x, TP.y) || (prev && gr.lineBlocked(prev.x, prev.y, TP.x, TP.y))) break;
    points.push({ x: TP.x, y: TP.y, hx: TP.hx, hy: TP.hy });
  }
  return points;
}

/** Lay new ranks on the ground already occupied. Shorter ranks close
 * up from behind. A longer formation extends ahead, sparing the
 * last files a walk back through the entrance they have just cleared. */
export function reformOnTrail(gr: MarchGround, g: March, M: MarchRules, points: ReturnType<typeof occupiedTrail>, passages: Passage[],
  returnWidth?: number): void {
  // The new route starts beyond the bend, but the ranks are still in it.
  g.turnWidth ??= returnWidth;
  const last = points[points.length - 1];
  layTrail(g, M, last.x, last.y, last.hx, last.hy, g.odoWide !== -Infinity);
  Object.assign(g, {
    odo: 0, laidOdo: 0, px: last.x, py: last.y, head: 0, rec: 0,
    lead: 0, pDone: false, pBarred: false, narrowB: Infinity, endB: Infinity, laid: false,
    field: gr.lineBlocked(points[0].x, points[0].y, g.destX, g.destY) ? gr.field(g.destCell) : null,
  });
  for (let j = points.length - 2; j >= 0; j--) {
    const p = points[j];
    g.phx = p.hx;
    g.phy = p.hy;
    advance(gr, g, M, p.x, p.y, true, passages);
  }
  const extra = Math.max(0, g.depth - g.lead);
  g.lead = 0;
  usable(g, M);
  probeMove(gr, g, M, g.ahead + extra);
  g.lead = Math.max(0, g.lead - extra);
  placeFront(g, M);
  layout(g, M, 0);
  // The actual file depth includes the queue at each narrowing.
  // Share the extra length between the front and the rear. Extending
  // by the full amount can put the lead rank at the destination.
  // When exchanging ends, centre the new ranks on the half of the
  // occupied trail nearest the slow rear. Keep the entire measured
  // trail behind them so the queue cannot extend straight through a wall.
  const back = returnWidth ? (points.length - 1) * M.trailStep / 2 : 0;
  const extension = (g.rear - g.odo + back) / 2;
  if (extension > M.trailStep) {
    if (!g.pDone) probeMove(gr, g, M, extension);
    g.lead = Math.max(0, g.lead - extension);
    placeFront(g, M);
    g.laid = false;
    layout(g, M, 0);
  }
}

/** Keep the occupied trail only for an onward order. The caller replaces
 * the march around the members themselves when the ranks need to reform. */
export function continueMarch(gr: MarchGround, g: March, M: MarchRules, destX: number, destY: number, destCell: number,
  hold: boolean, fx: number, fy: number, crossing = false): boolean {
  if (newBearing(gr, g, M, destX, destY, destCell, hold, fx, fy) < M.pivotCos && !crossing) return false;
  steerOntoRoute(gr, g, M);
  return true;
}

function steerOntoRoute(gr: MarchGround, g: March, M: MarchRules): void {
  cutAhead(gr, g, M);
  probeMove(gr, g, M, g.ahead, g.turnWidth ?? parallelSpan(g, M));
  placeFront(g, M);
  if (!g.laid || g.tail) return layout(g, M, 0);
  const n = g.rowStart[g.rows], shift = g.odo - g.laidOdo;
  forgetPlaces(g, n);
  // A partly deployed rank can be well across its files. It sets out
  // from where it stands, with no more travel than the new lead allows.
  // Another order may shorten this transition but cannot prolong it.
  const prior = g.departure;
  if (prior?.places || g.mNear.subarray(0, n).some(v => v > 0)) {
    const start = g.odo - g.lead;
    const remaining = prior?.places ? prior.length - (start - prior.start) : g.width;
    const length = Math.min(remaining, g.lead);
    g.departure = undefined;
    if (length > 0) {
      // Only the share of the front that fits along the occupied trail
      // can carry on abreast. The rest closes on the new files sooner.
      let room = g.width;
      for (let b = g.rec; b <= g.rear + shift; b += M.trailStep) room = Math.min(room, widthAt(g, M, b));
      g.departure = {
        x: g.x, y: g.y, hx: g.hx, hy: g.hy, scale: room / g.width, start, length,
        places: { x: g.mX.slice(0, n), y: g.mY.slice(0, n) },
      };
      return layout(g, M, 0);
    }
  }
  // Replacing the lead moves the probe without advancing time. Keep the
  // occupied places at the same distances along the trail so the next
  // step can ease them into the new spacing at their usual speed limits.
  for (let i = 0; i < n; i++) g.mB[i] += shift;
  g.rear += shift;
  g.laidOdo = g.odo;
  g.mNear.fill(0, 0, n);
  g.mHome.fill(0, 0, n);
}

/** A click beyond a corner can still lead forward out of the current
 * street. Test the first leg without changing the standing order. */
export function continuesAhead(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, cell: number): boolean {
  if (g.destX === x && g.destY === y) return true;
  return newBearing(gr, { ...g }, M, x, y, cell, g.hold, g.fx, g.fy) >= M.pivotCos;
}

/** Install the destination and measure the first visible leg relative to this column. */
function newBearing(gr: MarchGround, g: March, M: MarchRules, destX: number, destY: number, destCell: number,
  hold: boolean, fx: number, fy: number): number {
  const field = gr.lineBlocked(g.x, g.y, destX, destY) ? gr.field(destCell) : null;
  // A route still being searched is finished on the spot: judging by the straight line alone would take a route that
  // leads back round an obstacle for one that needs no turning back
  if (field?.pending) gr.finish(field);
  Object.assign(g, { destX, destY, destCell, field, hold, fx, fy });
  // A new goal need not be round the bend any more while the rear is still in it.
  const span = field ? returnSpan(gr, g, M, field, gr.cellAt(g.x, g.y)) : undefined;
  if (g.turnWidth && !span) {
    trailAt(g, M, g.rear);
    if (!gr.lineBlocked(TP.x, TP.y, g.x, g.y)) g.turnWidth = undefined;
  } else g.turnWidth = span;
  let ax = destX, ay = destY;
  if (field && lookAhead(gr, g, M, field, gr.cellAt(g.x, g.y), g.x, g.y)) {
    ax = AIM.x;
    ay = AIM.y;
  }
  const hl = dmath.hypot(g.hx, g.hy) || 1, wx = ax - g.x, wy = ay - g.y, wl = dmath.hypot(wx, wy);
  // A route that leads on from the front rank is wheeled onto whatever the column behind is like (it may stand round
  // a bend, its middle well off the front rank's heading). Otherwise it is judged from the middle of the column: a
  // long column ordered to its side has as far to wheel from either end, and judged from its front rank alone it
  // would count as ordered behind it for a goal square to its middle
  let cos = 1;
  if (wl > 1e-6 && (wx * g.hx + wy * g.hy) / (wl * hl) < M.pivotCos) {
    // The front can already see down the next leg while it still faces across
    // the bend. Compare the new way with the turn it was about to take.
    if (field && g.turnWidth && g.lead > M.trailStep) {
      trailAt(g, M, Math.max(0, g.lead - Math.min(g.turnWidth, wl)));
      const dx = TP.x - g.x, dy = TP.y - g.y, along = dmath.hypot(dx, dy);
      if (along > 0 && wx * dx + wy * dy >= M.pivotCos * wl * along) return 1;
    }
    // A waypoint behind the front can still be ahead of the middle.
    // Read the route again from the middle of the occupied trail.
    trailAt(g, M, (g.lead + g.rear) / 2);
    const mx = TP.x, my = TP.y;
    const via = field && gr.lineBlocked(mx, my, destX, destY)
      && lookAhead(gr, g, M, field, gr.cellAt(mx, my), mx, my);
    ax = (via ? AIM.x : destX) - mx;
    ay = (via ? AIM.y : destY) - my;
    const al = dmath.hypot(ax, ay);
    if (al > 1e-6) cos = (ax * g.hx + ay * g.hy) / (al * hl);
  }
  return cos;
}

/** The front rank's position and heading: the point of the trail `lead` behind the probe. */
function placeFront(g: March, M: MarchRules): void {
  trailAt(g, M, g.lead);
  g.x = TP.x;
  g.y = TP.y;
  g.hx = TP.hx;
  g.hy = TP.hy;
}

/** How far along the route the probe looks. */
function lookDist(g: March, M: MarchRules): number {
  return Math.max(M.lookMin, (g.turnWidth ?? g.width) * M.lookK);
}

/** The most cells of the flow field a look of `look` walks: a route that winds is longer than it reaches. */
function lookCells(look: number, T: number): number {
  return Math.ceil(look / T) * 2 + 2;
}

/** Result of `lookAhead`: the point to walk for, and how many cells along the flow field it lies (infinite for the goal itself). */
const AIM = { x: 0, y: 0, n: 0 };

/** The width of the way at the probe as far as it is known: the width across the route at the newest trail point where that is less than the column's. The probe keeps to what was measured across its route; the ranks behind use the room along their own lines. */
function wayAt(g: March, M: MarchRules): number {
  return Math.min(g.turnWidth ?? g.width, widthAt(g, M, 0, true));
}

// Visible waypoints in route order. Side clearance matters only at a passage exit or when choosing the final aim.
const LOOK_X: number[] = [], LOOK_Y: number[] = [], LOOK_PASSAGE: boolean[] = [];

/**
 * Test the newest visible waypoints first. A wide one supersedes every earlier choice. Without one,
 * keep a previous wide choice or take the furthest waypoint. A point too close to define a sideways
 * offset always takes precedence over earlier points, but does not erase a previous width preference.
 */
function chooseAim(gr: MarchGround, x: number, y: number, side: number, start: number, count: number, wide: boolean): boolean {
  let pick = -1;
  if (side > 0) {
    for (let i = count - 1; i >= start; i--) {
      const px = LOOK_X[i], py = LOOK_Y[i], l = dmath.hypot(px - x, py - y);
      if (l > 1e-6) {
        const sx = -(py - y) / l * side, sy = (px - x) / l * side;
        if (gr.lineBlocked(x + sx, y + sy, px + sx, py + sy) || gr.lineBlocked(x - sx, y - sy, px - sx, py - sy)) continue;
        wide = true;
      }
      if (pick < 0) pick = i;
      if (wide) break;
    }
  }
  if (pick < 0 && wide) return true;
  if (!wide) pick = count - 1;
  AIM.x = LOOK_X[pick];
  AIM.y = LOOK_Y[pick];
  AIM.n = pick + 1;
  return wide;
}

/**
 * Count cells along the flow field from under the probe and take the furthest one a straight walk reaches (no
 * further than the look-ahead distance), into `AIM`. A flow field has eight directions; walked as it is, the route
 * is a polyline, and a rank following it would wheel at every kink. The furthest cell with a straight walk clear for
 * a quarter of the width across the route to each side is taken when there is one, so the straightened route keeps
 * its distance from the corners it goes round.
 * @param laid False while forming up, before the trail is laid out: no width across the route is known yet.
 */
function lookAhead(gr: MarchGround, g: March, M: MarchRules, f: FlowField, cell: number, x = g.px, y = g.py, laid = true): boolean {
  const mw = gr.w, T = gr.cellSize;
  const look = lookDist(g, M);
  const max = lookCells(look, T);
  const side = (laid ? wayAt(g, M) : g.turnWidth ?? g.width) / 4;
  let c = cell, ok = false, count = 0;
  // A real passage can overlap a blocked cell with no flow direction. Rejoin the field through a visible
  // neighbour; its centre remains the aim if the following bend hides every point further down the route.
  if (flowDirection(f, c) === DIR_NONE && gr.probeBlocked && gr.blocked(c) && gr.probeBlocked(x, y, x, y) === false) {
    c = nearestCell(mw, gr.h, cell, 1, candidate => flowDirection(f, candidate) !== DIR_NONE && !gr.blocked(candidate)
      && !gr.lineBlocked(x, y, (candidate % mw + 0.5) * T, (((candidate / mw) | 0) + 0.5) * T));
    if (c !== cell) {
      AIM.x = (c % mw + 0.5) * T;
      AIM.y = (((c / mw) | 0) + 0.5) * T;
      AIM.n = 0;
      ok = true;
    }
  }
  let passage = false, wide = false, checked = 0;
  for (let k = 0; k < max; k++) {
    const dir = flowDirection(f, c);
    if (dir > 7) {
      if (dir === DIR_HERE && !gr.lineBlocked(x, y, g.destX, g.destY)) {
        AIM.x = g.destX;
        AIM.y = g.destY;
        AIM.n = Infinity;
        return true;
      }
      break;
    }
    c += DIRX[dir] + DIRY[dir] * mw;
    let px = (c % mw + 0.5) * T, py = (((c / mw) | 0) + 0.5) * T;
    let centered = false;
    // A coarse route can alternate between the two edges of a straight passage. Aim down its measured middle
    // wherever that shortcut is walkable. At junctions the ground can leave the waypoint to the field.
    if (gr.crossSection) {
      const d = dir & 1 ? Math.SQRT1_2 : 1;
      const section = gr.crossSection(px, py, DIRX[dir] * d, DIRY[dir] * d);
      if (section && section.negative + section.positive < (g.turnWidth ?? g.width) * M.narrow) {
        const offset = (section.positive - section.negative) / 2;
        const mx = px + section.axisX * offset, my = py + section.axisY * offset;
        if (!gr.lineBlocked(x, y, mx, my)) {
          px = mx;
          py = my;
          centered = true;
        }
      } else if (passage) {
        // Keep the exit as the waypoint until it is within one cell. Looking past it draws a straight
        // corridor towards whichever corner happens to reveal the next cell outside.
        wide = chooseAim(gr, x, y, side, checked, count, wide);
        checked = count;
        if (LOOK_PASSAGE[AIM.n - 1]) return true;
        passage = false;
      }
    }
    if ((px - x) ** 2 + (py - y) ** 2 > look * look) break;
    if (!centered && gr.lineBlocked(x, y, px, py)) break;
    LOOK_X[k] = px;
    LOOK_Y[k] = py;
    LOOK_PASSAGE[k] = centered && (px - x) ** 2 + (py - y) ** 2 > T * T;
    if (LOOK_PASSAGE[k]) passage = true;
    count++;
  }
  if (!count) return ok;
  if (checked < count) chooseAim(gr, x, y, side, checked, count, wide);
  return true;
}

/** The route may stray this share of the column's width from the straight line the ranks face along. */
const FACE_TOL = 0.25;

/**
 * The direction the ranks face, as an angle from the heading `ha`, for a probe at (x, y) that walks at `wa` from the
 * heading for the point in sight. The route a single unit takes winds round every small obstacle, and among them
 * the point in sight is only a few cells away: ranks facing it would swing the whole column from side to side. So
 * where the route keeps within `FACE_TOL` of the column's width of a straight line for
 * further than the point in sight (as far as the look-ahead distance, in sight or not), the ranks face along that
 * line instead and sidestep the rest: no further off the walk than they sidestep (`slide`), and only where that
 * turns the heading less than facing the point in sight would. A rank still in its files can also keep its bearing within
 * the directions left open by the route, even when the last point of the route is already in sight.
 * @param near How many cells along the flow field the point in sight lies (`AIM.n`; 0 when there is none).
 * @param aimDist While forming up, the distance to the point in sight: no heading is set yet, and the line counts
 *   for the first choice of bearing only when that point is nearer than the route may stray. Negative on the march.
 */
function faceAhead(gr: MarchGround, g: March, M: MarchRules, f: FlowField, cell: number, x: number, y: number, ha: number, wa: number, near: number, aimDist = -1): number {
  const mw = gr.w, T = gr.cellSize;
  const look = lookDist(g, M);
  const max = lookCells(look, T);
  // Never under a cell: the flow field's own staircase is not a bend
  const span = g.turnWidth ?? g.width, tol = Math.max(T, span * FACE_TOL);
  // The directions still open, as angles from `ref` (the direction of the first cell further off than `tol`): every
  // cell passed leaves only those that pass within `tol` of it
  let c = cell, ref = 0, face = 0, n = 0, has = false, lo = -Math.PI, hi = Math.PI;
  for (let k = 0; k < max; k++) {
    const dir = flowDirection(f, c);
    let px = g.destX, py = g.destY;
    if (dir !== DIR_HERE) {
      if (dir > 7) break;
      c += DIRX[dir] + DIRY[dir] * mw;
      px = (c % mw + 0.5) * T;
      py = (((c / mw) | 0) + 0.5) * T;
    }
    const dx = px - x, dy = py - y, d2 = dx * dx + dy * dy;
    if (d2 > look * look) break;
    if (d2 > tol * tol) {
      let a = dmath.atan2(dy, dx);
      if (!has) ref = a;
      a = turnTo(a - ref);
      if (a < lo || a > hi) break;
      const w = dmath.atan2(tol, Math.sqrt(d2 - tol * tol));
      if (a - w > lo) lo = a - w;
      if (a + w < hi) hi = a + w;
      face = a;
      has = true;
      n = k + 1;
    }
    if (dir === DIR_HERE) break;
  }
  if (!has) return wa;
  let da = wa;
  const fa = turnTo(ref + face - ha);
  if (n > near && aimDist <= tol && (aimDist >= 0 || Math.abs(fa) < Math.abs(wa))) {
    da = wa + Math.max(-M.slide, Math.min(M.slide, fa - wa));
  }
  // Keep the bearing nearest the current heading inside the cone of visible cells. At departure,
  // aim within half a cell of the goal. Wide wings and long files magnify small turns, but a
  // compact body can wheel towards a visible opening within its own width. Only count the
  // depth beyond that width, up to the frontage still marching abreast.
  const reach = Math.min(span * fileAlignment(g), g.depth - span);
  const wing = Math.max(wings(g, M), reach) / 2;
  if (wing <= 0) return da;
  let hold = ha;
  if (aimDist >= 0) {
    const goal = dmath.atan2(g.destY - y, g.destX - x);
    const error = dmath.atan2(T / 2, dmath.hypot(g.destY - y, g.destX - x));
    hold = goal + Math.max(-error, Math.min(error, turnTo(ha - goal)));
  }
  const offset = turnTo(hold - ref);
  const keep = turnTo(hold - ha) + Math.min(hi, Math.max(lo, offset)) - offset;
  const swing = dmath.atan2(wing, look);
  const want = da + Math.max(-swing, Math.min(swing, turnTo(keep - da)));
  return Math.max(wa - M.slide, Math.min(wa + M.slide, want));
}

/** The most the probe's walk is turned to keep clear of what it rounds (see `keepClear`), radians. */
const VEER = 1;

/**
 * How far the probe turns its walk for the point (tx, ty), in the direction `aim`, to keep the column clear of what
 * it rounds. The route is a single unit's and runs close round the end of a wall; a column following it there has its
 * inner end in the wall, and its ranks step out and back as they pass. So where a continuous obstacle stands beside
 * the walk on one side, nearer than half the column (with its largest member, `chokePad` and half a cell for the
 * grid), the walk is turned to pass it at that distance, at most `VEER`. With anything solid that near on both sides
 * it is not turned: that is a narrow place, measured and passed as one. Not near the goal, where the column goes exactly where it was ordered: the
 * distance kept tapers to nothing between two column widths and one from it (`dd` is how far the goal is). A turn
 * that would take the walk into an obstacle is not made.
 */
function keepClear(gr: MarchGround, g: March, M: MarchRules, aim: number, tx: number, ty: number, dd: number): number {
  const span = g.turnWidth ?? g.width;
  const k = dd >= 2 * span ? 1 : dd <= span ? 0 : dd / span - 1;
  const clear = (span / 2 + g.open - g.wide + M.chokePad + gr.cellSize / 2) * k;
  if (clear <= 0) return 0;
  const dx = tx - g.px, dy = ty - g.py, len = Math.sqrt(dx * dx + dy * dy);
  if (len < 1e-6) return 0;
  besideWalk(gr, g, g.px, g.py, dx / len, dy / len, len, clear);
  if (BESIDE.both) return 0;
  let turn = BESIDE.right - BESIDE.left;
  if (turn === 0) return 0;
  turn = turn > VEER ? VEER : turn < -VEER ? -VEER : turn;
  return gr.lineBlocked(g.px, g.py, g.px + dmath.cos(aim + turn) * len, g.py + dmath.sin(aim + turn) * len) ? 0 : turn;
}

/** The angle `a` (within a turn either way of a full one) as a turn of at most half a turn. */
function turnTo(a: number): number {
  return a > Math.PI ? a - Math.PI * 2 : a < -Math.PI ? a + Math.PI * 2 : a;
}

function probeStepBlocked(gr: MarchGround, g: March, cell: number, nc: number, nx: number, ny: number): boolean {
  return gr.probeBlocked?.(g.px, g.py, nx, ny) ?? (nc !== cell && (gr.blocked(nc) || !gr.canStep(cell, nc)));
}

/**
 * The probe walks `dist` along the route (in steps of at most `PROBE_SUB`), recording the trail as it goes. It looks
 * a stretch along the route and heads for the furthest point in sight (straightening the flow field's polyline). Its
 * heading (the direction the ranks face) turns no faster than the column's width allows: the turning radius is at
 * least half the width, or the inner places would fold back and the outer ones run a wide arc. It may walk a little
 * off its heading (at most `slide`), so the ranks sidestep onto the route. It stops while the route is still being
 * searched, and in front of a barred cell.
 */
function probeMove(gr: MarchGround, g: March, M: MarchRules, dist: number, wheelSpan = 0): void {
  ADDED = false;
  porousWalk(gr, g);
  try {
    probeWalk(gr, g, M, dist, wheelSpan);
  } finally {
    endPorousWalk();
  }
  if (ADDED) usable(g, M);
}

/** Set by `advance` when it added a trail point. */
let ADDED = false;

/** The most a turn taken wider than the way's own radius may swing the column out, as a share of half the width across the route (see `probeWalk`). */
const GENTLE = 0.15;

/** The walk of `probeMove`, which then works out the usable widths of the trail once for the points it added. */
function probeWalk(gr: MarchGround, g: March, M: MarchRules, dist: number, wheelSpan: number): void {
  const mw = gr.w, T = gr.cellSize;
  const sub = PROBE_SUB * M.scale, approach = approachRange(M, g.width);
  while (dist > 1e-9) {
    const step = dist > sub ? sub : dist;
    dist -= step;
    const cell = ((g.py / T) | 0) * mw + ((g.px / T) | 0);
    const ddx = g.destX - g.px, ddy = g.destY - g.py;
    const dd = Math.sqrt(ddx * ddx + ddy * ddy);
    if (dd <= step + M.scale && !gr.probeBlocked?.(g.px, g.py, g.destX, g.destY)) {
      advance(gr, g, M, g.destX, g.destY, true);
      g.pDone = true;
      g.pBarred = false;
      g.endB = 0;
      return;
    }
    // Where to: the furthest point in sight along the route; straight for the goal when it is near
    let tx = g.destX, ty = g.destY;
    let f = g.field;
    let fdx = 0, fdy = 0, near = 0;
    if (f) {
      if (f.dead) f = g.field = gr.field(g.destCell);
      f.lastUse = gr.tick;
      const dir = flowDirection(f, cell);
      if (dir < 8) {
        const kk = dir & 1 ? 0.7071 : 1;
        fdx = DIRX[dir] * kk;
        fdy = DIRY[dir] * kk;
        if (lookAhead(gr, g, M, f, cell)) {
          tx = AIM.x;
          ty = AIM.y;
          near = AIM.n;
        } else {
          tx = g.px + fdx * T;
          ty = g.py + fdy * T;
        }
      } else if (dir === DIR_NONE && gr.probeBlocked && lookAhead(gr, g, M, f, cell)) {
        tx = AIM.x;
        ty = AIM.y;
        near = AIM.n;
      } else if (dir !== DIR_HERE && f.pending) return; // The route is not known here yet: wait
    }
    const ha = dmath.atan2(g.phy, g.phx);
    // The walk is for the point aimed at, turned clear of what it rounds on the way there
    const aim = dmath.atan2(ty - g.py, tx - g.px), veer = keepClear(gr, g, M, aim, tx, ty, dd);
    const wa = turnTo(aim + veer - ha);
    // Keep looking round bends until the final approach. A broad formation can span several bends or gates:
    // using its whole width here turns even a small correction at a distant gate into a tight turn.
    const approaching = dd < approach;
    const da = f && !approaching && veer === 0 ? faceAhead(gr, g, M, f, cell, g.px, g.py, ha, wa, near) : wa;
    // Where there is room, as wide as the column needs to keep its width on the bend (half its width within
    // `bendShare` of the radius); where the way across the route is narrower, as tightly as it allows, and the column
    // narrows ahead of the bend
    const fit = (g.turnWidth ?? g.width) / 2 / M.bendShare, room = widthAt(g, M, 0, true) / 2;
    // A slight turn is taken wider than that, up to as wide as the column needs: it swings the column out by a
    // fraction of the room only (`GENTLE` of it at most), and taken tight it would narrow the column for nothing,
    // where its lane lies to one side of the trail (beside a gate with another within its width) most of all
    const swing = 1 - dmath.cos(da), slight = swing > 1e-9 ? (GENTLE * room) / swing : Infinity;
    const wide = fit < room ? fit : room, radius = approaching ? M.turnR / 2 : Math.max(M.turnR, wide, slight < fit ? slight : fit);
    // A new bearing starts at an occupied rank. Taking the whole turn at the
    // radius limit can fold files there before the rear has room to slow down.
    // Ease the heading across the files still moving abreast. Files already
    // folded into a column can follow the bend at the usual radius.
    let turn = step / radius;
    if (wheelSpan > 0 && !approaching) {
      const span = Math.min(wheelSpan, room);
      if (span > step) turn = Math.min(turn, Math.abs(da) * step / span);
    }
    const na = ha + (da > turn ? turn : da < -turn ? -turn : da);
    g.phx = dmath.cos(na);
    g.phy = dmath.sin(na);
    // The direction walked: while the heading still turns, a little off it, so the ranks sidestep onto the route
    let ma = na;
    const rest = wa - (na - ha);
    if (rest > M.slide) ma += M.slide;
    else if (rest < -M.slide) ma -= M.slide;
    else ma += rest;
    let nx = g.px + dmath.cos(ma) * step, ny = g.py + dmath.sin(ma) * step;
    let nc = ((ny / T) | 0) * mw + ((nx / T) | 0);
    let blocked = probeStepBlocked(gr, g, cell, nc, nx, ny);
    if (blocked && (fdx || fdy)) {
      // The shortcut ran into an obstacle: follow the flow field as it is
      nx = g.px + fdx * step;
      ny = g.py + fdy * step;
      nc = ((ny / T) | 0) * mw + ((nx / T) | 0);
      blocked = probeStepBlocked(gr, g, cell, nc, nx, ny);
    }
    if (blocked) {
      // No straight way: take the flow field from now on; where its route is barred, stop and wait
      if (!g.field) g.field = gr.field(g.destCell);
      else if (gr.barred(nc)) g.pBarred = true;
      return;
    }
    g.pBarred = false;
    advance(gr, g, M, nx, ny, true);
  }
}

/** Move the probe to (nx, ny): the front rank falls that much further behind, and the stretch walked gets a trail point every `trailStep`, each with its narrow place measured when `measure` is set. */
function advance(gr: MarchGround, g: March, M: MarchRules, nx: number, ny: number, measure: boolean, passages?: Passage[]): void {
  const st = M.trailStep, T = gr.cellSize;
  const ox = g.px, oy = g.py;
  const moved = dmath.hypot(nx - ox, ny - oy);
  g.px = nx;
  g.py = ny;
  if (moved <= 0) return;
  g.lead += moved;
  g.odo += moved;
  g.narrowB += moved;
  g.endB += moved;
  g.rec += moved;
  while (g.rec >= st) {
    // A point on the stretch just walked, exactly one step from the previous trail point
    const back = (g.rec - st) / moved;
    const x = nx - (nx - ox) * back, y = ny - (ny - oy) * back;
    // The cell recorded is the one the probe stood in at the nearer end of the stretch (it found that one passable),
    // used later to see whether the route was cut. The point's own cell is not worked out afresh: an interpolated
    // point on a cell border may fall into the neighbouring cell
    const ex = back < 0.5 ? nx : ox, ey = back < 0.5 ? ny : oy;
    g.rec -= st;
    addPoint(gr, g, M, x, y, measure ? ((ey / T) | 0) * gr.w + ((ex / T) | 0) : -1, measure, passages && occupiedSection(passages, x, y));
    ADDED = true;
  }
}

/**
 * The top speed the column's shape allows the front rank (before ground and weather): the march pace, the slowest
 * member's full speed, and never more. Where the column changes shape, less: a part squeezed to a k-th of the files
 * the front rank stands in moves k times as fast as the front rank, and round a bend a rank's outer end sweeps
 * further than its middle, so the front rank goes as fast as lets the most pressed place move at its own rank's full
 * speed (`March.flow`). Behind a narrow place it thus goes as fast as the narrow place lets the column through, and
 * on a bend the outermost place of the slowest rank moves at the pace while the inner ones slow down. A rank faster
 * than the pace has that much to spare before it holds the front rank back. Where the column draws out the places
 * behind move less far than the front rank, which still keeps to the pace: the faster ranks march at the pace and
 * use their own speed only to come up with their places.
 */
function paceWant(g: March, M: MarchRules): number {
  // At a fork the layout can move many places at once as files merge.
  // Use the ranks' measured delay instead of the fastest projected place.
  if (g.splitLag !== undefined && !g.tail && !g.blocked && !g.loose && g.opposedT <= 0) {
    return g.splitLag > 0 ? Math.max(0.1 * g.speed, g.speed - g.splitLag / M.closeUp) : g.speed;
  }
  // Within one width of the goal the ranks are already deploying. The places are going
  // over to their members' spots: a place's sweep round that turn does not count
  const flow = g.pDone && g.lead < (g.turnWidth ?? g.width) ? g.flowAlong : g.flow;
  const top = flow < g.speed ? flow : g.speed;
  // Drawn out, the column closes up: the front rank goes slower by as much as the furthest place has fallen behind,
  // beyond half a row spacing (places trail the layout by a little on every bend), of what the pace covers in `closeUp`
  const far = g.drawn - g.rowD[0] / 2, k = far > 0 ? 1 - far / (g.speed * M.closeUp) : 1;
  const want = top * (k > 0.1 ? k : 0.1);
  // And no faster than lets the members off their places come up with them (`steerMember`), never standing either
  if (g.ease >= want) return want;
  const least = 0.1 * (top < g.speed ? top : g.speed);
  return g.ease > least ? g.ease : least;
}

/** The front rank's top speed this step: eased towards `paceWant` over `PACE_EASE` seconds, so that it follows the column's shape without a jump and sets off from rest no faster than its members gather speed. */
function paceTop(g: March, M: MarchRules, dt: number): number {
  g.pace += (paceWant(g, M) - g.pace) * (dt / (dt + PACE_EASE));
  return g.pace;
}

/**
 * How long the column may take to wind up, in times what its length at the front rank's arrival takes at the pace.
 * Filing through a narrow place right before the goal takes longer than that; the members still in the column then
 * make for their spots on their own.
 */
const WIND_UP = 1.5;

/** Whether every place came to rest on the last active step. */
function standing(g: March): boolean {
  // A paused layout reports zero velocities even if the rear ranks still have a way to go.
  return g.pace > 0 && g.vMax <= STAND;
}

/**
 * The speed factor of the ground under the front rank, always positive. The front rank is an interpolated point of
 * the trail: along a bridge or a bank it may fall into an impassable cell. Without a positive value there, the goal
 * cell counts while winding up (the front rank stands at the goal), otherwise the cell the probe walked through at
 * the nearest trail point; failing that, 1. A zero would stop the front rank, the probe with it, and the group would
 * stand there for good.
 */
function frontGround(gr: MarchGround, g: March, M: MarchRules): number {
  const mw = gr.w, mh = gr.h, T = gr.cellSize;
  const cxi = (g.x / T) | 0, cyi = (g.y / T) | 0;
  const cell = (cyi < 0 ? 0 : cyi >= mh ? mh - 1 : cyi) * mw + (cxi < 0 ? 0 : cxi >= mw ? mw - 1 : cxi);
  let v = gr.speedAt(cell);
  if (v > 0) return v;
  if (g.tail) v = gr.speedAt(g.destCell);
  else {
    const near = nearCell(g, M, -1);
    v = near >= 0 ? gr.speedAt(near) : 0;
  }
  return v > 0 ? v : 1;
}

/** Scratch for `tally`, per march: the slowest member's full speed in each run. */
const RUNS: Float64Array[] = [];

/**
 * Count each group's members, and settle whether it is opposed, breaks ranks or forms up again.
 */
function tally(marches: March[], grounds: (layer: number) => MarchGround, mem: MarchMembers, M: MarchRules, dt: number): void {
  for (const g of marches) {
    g.cnt = g.cEngaged = g.cFree = g.cOpposed = g.sx = g.sy = 0;
    if (g.alive) g.mMember.fill(0);
  }
  // The runs' full speeds as their members have them now (the slowest member of each): the game may slow a unit
  // down or speed it up at any time
  if (mem.speed) {
    for (const g of marches) {
      if (!g.alive) continue;
      if (!RUNS[g.id] || RUNS[g.id].length < g.runs) RUNS[g.id] = new Float64Array(g.runs);
      RUNS[g.id].fill(Infinity, 0, g.runs);
    }
  }
  for (let i = 0; i < mem.n; i++) {
    const gi = mem.march(i);
    if (gi < 0 || !mem.alive(i)) continue;
    const g = marches[gi];
    const st = mem.state(i);
    if (mem.speed && g.alive) {
      const v = mem.speed(i), r = mem.row(i), run = RUNS[gi];
      if (r < g.rows) {
        const u = g.mRun[g.rowStart[r] + mem.col(i)];
        if (v < run[u]) run[u] = v;
      }
    }
    if (!g.alive || (g.arrived && !g.tail) || st & MEMBER_OUT) {
      mem.leave(i);
      continue;
    }
    g.cnt++;
    if (mem.row(i) < g.rows) g.mMember[g.rowStart[mem.row(i)] + mem.col(i)] = 1;
    g.sx += mem.x(i);
    g.sy += mem.y(i);
    if (st & MEMBER_ENGAGED) {
      g.cEngaged++;
      if (st & MEMBER_OPPOSED) g.cOpposed++;
    }
    if (st & MEMBER_FREE) {
      // A member acting on its own keeps no place
      g.cFree++;
      continue;
    }
  }
  for (const g of marches) {
    if (!g.alive) continue;
    if (mem.speed && g.cnt) {
      // (a run with no member left keeps its speed; a rank's is its slowest run's, the pace the slowest of all)
      const run = RUNS[g.id];
      let pace = Infinity;
      g.rowRun.fill(Infinity, 0, g.rows);
      for (let u = 0; u < g.runs; u++) {
        if (run[u] < Infinity && run[u] > 0) g.runRun[u] = run[u];
        const r = g.mRank[g.runAt[u]];
        if (g.runRun[u] < g.rowRun[r]) g.rowRun[r] = g.runRun[u];
        if (g.runRun[u] < pace) pace = g.runRun[u];
      }
      if (pace < Infinity) g.speed = pace;
    }
    g.n = g.cnt;
    // Winding up, the places whose members have left still file through a narrow place ahead of the others: per place
    // short of it that a member holds, how many such empty places are directly ahead of it
    g.mEmpty.fill(0);
    if (g.tail && g.narrowB < Infinity) {
      for (let j = 0, run = 0, n = g.rowStart[g.rows]; j < n; j++) {
        const i = g.order[j];
        if (g.mB[i] < g.narrowB) run = 0;
        else if (!g.mMember[i]) run++;
        else {
          g.mEmpty[i] = run;
          run = 0;
        }
      }
    }
    if (!g.cnt) g.alive = false;
    else {
      if (g.cOpposed > 0) g.opposedT = M.opposedLinger;
      else if (g.opposedT > 0) g.opposedT -= dt * TALLY;
      g.engaged = g.cEngaged / g.cnt;
      g.free = g.cFree / g.cnt;
      // Engaged: break ranks. Afterwards the group forms up round where its members are now; it does not walk back
      const loose = (g.hold && g.engaged > M.holdEngaged) || g.free > 0.5;
      if (g.loose && !loose && !g.arrived) anchor(grounds(g.layer), g, M, g.sx / g.cnt, g.sy / g.cnt, false);
      g.loose = loose;
    }
  }
}

/**
 * Advance every march by one step of `dt` seconds; call once per simulation step, before the members move.
 * @param grounds The ground of a movement layer.
 * @param tick The simulation step: the members are tallied on every eighth.
 */
export function updateMarches(marches: March[], grounds: (layer: number) => MarchGround, members: MarchMembers, M: MarchRules,
  dt: number, tick: number): void {
  if (!marches.length) return;
  if ((tick & (TALLY - 1)) === 0) tally(marches, grounds, members, M, dt);
  for (const g of marches) {
    if (!g.alive || (g.arrived && !g.tail)) continue;
    // Winding up takes as long as the column takes to come up behind the front rank (a member leaves as its place
    // comes to stand on its spot); once every place stands, or the time for it is up, the rest make for their spots
    // on their own
    if (g.tail && ((g.past > 0 && standing(g)) || (g.windUp -= dt) <= 0)) {
      g.tail = false;
      continue;
    }
    const gr = grounds(g.layer);
    // The front can advance while most members act independently. After arrival nobody
    // follows a loose column's places. Keep them for a return to ranks until the deadline.
    const held = g.tail ? g.loose : g.hold && g.engaged > M.holdEngaged;
    if (g.gather || held || gr.speedScale <= 0) {
      g.mVx.fill(0);
      g.mVy.fill(0);
      g.v = g.vMax = g.pace = 0;
      continue;
    }
    g.ease = g.cEase;
    g.cEase = Infinity;
    const sp = paceTop(g, M, dt) * frontGround(gr, g, M) * gr.speedScale;
    g.v = sp;
    const step = sp * dt;
    if (g.pDone && !g.tail && g.lead <= step + M.scale) {
      if (gr.probeBlocked?.(g.x, g.y, g.destX, g.destY)) {
        anchor(gr, g, M, g.x, g.y, true);
        continue;
      }
      // The front rank stands on its line; the ranks behind keep coming up at the pace, each to its own line, and a
      // member leaves as its place gets there
      g.arrived = true;
      g.tail = true;
      g.windUp = (WIND_UP * g.rear) / (g.speed * gr.speedScale);
    }
    // The front rank takes the heading factor like the members do, or places and members would drift apart. Only the
    // direction counts: on a bend the interpolated heading is not a unit vector and must not weaken the factor
    const wf = gr.headingScale(g.hx, g.hy);
    const full = step * wf;
    // The front rank walks along the trail, up to the probe
    const df = full > g.lead ? g.lead : full;
    g.lead -= df;
    if (df < full) g.v = df / (dt * wf);
    if (g.tail) g.past += full - df;
    // The probe walks as far as the front rank did, and a little more while it is short of its lead (it was held up,
    // or the route has only just been found)
    const want = g.ahead - g.lead;
    if (want > 1e-6) {
      const adv = want < df + gr.cellSize ? want : df + gr.cellSize;
      if (!g.tail && !g.pDone) probeMove(gr, g, M, adv);
    }
    if (!g.tail) g.blocked = g.pBarred && g.lead < M.scale;
    const oldX = g.x, oldY = g.y;
    placeFront(g, M);
    if (!g.tail && df > 0) {
      // A gate narrower than the trail sampling interval can close behind the probe.
      const shut = gr.probeBlocked?.(oldX, oldY, g.x, g.y);
      if (shut || routeCut(gr, g, M)) {
        // Formed up afresh, from where the front rank was when its own step is shut
        anchor(gr, g, M, shut ? oldX : g.x, shut ? oldY : g.y, true);
        continue;
      }
    }
    // The ground under each place: a place on slow ground steps no faster than its members walk there
    for (let i = g.rowStart[g.rows] - 1; i >= 0; i--) {
      const s = gr.speedAt(gr.cellAt(g.mX[i], g.mY[i]));
      g.mSlow[i] = s > 0 ? s : 1;
    }
    layout(g, M, dt, gr.speedScale * wf);
  }
}

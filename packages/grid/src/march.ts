/**
 * Column march: setting a group marching, forming up again, turning onto a new route, how the probe walks, how fast
 * and how far the front rank moves each step, the tally of the members, and what each member does.
 *
 * The probe takes the route a single unit would take; it does not pick a wider way because the column is wide.
 * Charging for ground near obstacles would bend the route and make the whole block turn with it, so the column goes
 * straight and closes up where the way is narrow.
 *
 * Results are deterministic: the same calls with the same inputs give the same bits.
 */
import { dmath, smooth } from '@pocketrts/determinism';
import { nearestCell } from './cells.js';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import type { FlowField } from './flowfield.js';
import type { Formation } from './formation.js';
import { FOLLOW, FOLLOW_APART, FOLLOW_SLOT, SLOT, marchFollow, marchRelease, marchSlot, rowsAt } from './marchSlots.js';
import { TP, TRAIL, TRAIL_MAX, addPoint, cutAhead, layTrail, nearCell, routeCut, trailAt, widthAt } from './marchTrail.js';
import {
  MEMBER_ENGAGED, MEMBER_FREE, MEMBER_OPPOSED, MEMBER_OUT, type March, type MarchGround, type MarchMembers, type MarchRules,
} from './marchTypes.js';

/** The furthest the probe walks in one go, in units of `MarchRules.scale`; further is split into steps, each turning and checking its cell on its own. */
const PROBE_SUB = 2;
/** When the front rank arrives, a narrow place within this many trail steps behind the last rank's rear still counts as not passed by every rank. */
const TAIL_SLACK = 2;
/** The members are tallied every this many steps (a power of two). */
const TALLY = 8;

/** Scratch results of `rowsAt` (for measuring each rank's speed). */
let TB = new Float64Array(64), TL = new Float64Array(64), TE = new Float64Array(64), TW = new Float64Array(64);

/** What `createMarch` needs to know about the order. */
export interface MarchOrder {
  /** The movement layer the group marches on; the ground passed along must be that layer's. */
  layer: number;
  /** The centre of the group: the column forms up round it, the front rank at its front. */
  x: number;
  y: number;
  /** The goal, and the cell it is in. */
  destX: number;
  destY: number;
  destCell: number;
  /** The slowest member's marching speed and full speed, in world units per second. */
  speed: number;
  run: number;
  /** Whether the front rank halts while enough members are engaged. */
  hold: boolean;
  /** The facing at the goal. */
  fx: number;
  fy: number;
  /** The members' ranks, from `lineFormation` (member speeds in world units per second). Each member keeps its rank, place and lateral offset for the whole march. */
  formation: Formation;
}

/**
 * Set a group marching. The march is appended to `marches`, or reuses the first one in it that is no longer alive
 * (so its `id` is its index there). Whether a group is compact enough to march together is the game's call, before
 * it asks.
 */
export function createMarch(marches: March[], gr: MarchGround, M: MarchRules, order: MarchOrder): March {
  const { layer, x, y, destX, destY, destCell, speed, run, hold, fx, fy, formation: f } = order;
  const n = f.row.length;
  let g = marches.find(m => !m.alive);
  if (!g) {
    const e = new Float64Array(0);
    g = { id: marches.length, trail: e, rowA: new Float32Array(0), rowW: e, rowD: e, rowSp: e, rowRad: e, rowRun: e, rowB: e, rowLen: e, rowE: e, rowK: e } as March;
    marches.push(g);
  }
  const width = f.width, depth = f.depth, rows = f.rowW.length;
  const ahead = width / 2 / M.narrowIn + M.probePad;
  // The trail must hold the column stretched to `stretchMax` times its depth, plus the probe's lead
  const stretched = depth * M.stretchMax;
  const cap = Math.min(TRAIL_MAX, Math.ceil((stretched + ahead) / M.trailStep) + 8);
  if (g.trail.length < cap * TRAIL) g.trail = new Float64Array(cap * TRAIL);
  if (g.rowA.length < rows) {
    g.rowA = new Float32Array(rows);
    g.rowW = new Float64Array(rows);
    g.rowD = new Float64Array(rows);
    g.rowSp = new Float64Array(rows);
    g.rowRad = new Float64Array(rows);
    g.rowRun = new Float64Array(rows);
    g.rowB = new Float64Array(rows);
    g.rowLen = new Float64Array(rows);
    g.rowE = new Float64Array(rows);
    g.rowK = new Float64Array(rows);
  }
  if (TB.length < rows) {
    TB = new Float64Array(rows);
    TL = new Float64Array(rows);
    TE = new Float64Array(rows);
    TW = new Float64Array(rows);
  }
  // Rounded to single precision first, like offsets a game keeps per member in a Float32Array: in the open each rank
  // then stands bit for bit where its members' own offsets put them
  const front = Math.fround(f.rowFa[0]);
  let big = 0;
  for (let r = 0; r < rows; r++) {
    g.rowA[r] = Math.fround(f.rowFa[r]) - front;
    g.rowW[r] = f.rowW[r];
    g.rowD[r] = f.rowD[r];
    g.rowSp[r] = f.rowW[r] / f.rowN[r];
    g.rowRad[r] = f.rowRad[r];
    g.rowRun[r] = f.rowRun[r];
    if (f.rowRad[r] > big) big = f.rowRad[r];
  }
  Object.assign(g, {
    alive: true, layer, destX, destY, destCell,
    speed, run, hold, engaged: 0, free: 0, cEngaged: 0, cFree: 0, cOpposed: 0, fx, fy, arrived: false, blocked: false, loose: false, opposedT: 0, n,
    cnt: 0, lagSum: 0, lagApart: 0, over: 0, sx: 0, sy: 0, cap, width, depth, open: M.flank ? width + big : width / 2 + big, ahead, rows, tail: false, tailT: 0,
  });
  anchor(gr, g, M, x, y, false);
  return g;
}

/**
 * Form up (on an order, after an engagement, when the route is cut): lay the trail out straight behind the front
 * rank against the direction to the goal, and let the probe walk out its lead from the front rank at once. With
 * `MarchRules.faceRoute` the direction is that of the route's first stretch, and a column forming up round its
 * centre (`front` false) is laid out along the route instead: the straight trail lies behind the place of its rear,
 * the probe walks one column depth further than its lead, and the front rank stands that much on along its way.
 * @param x, y The centre of the group (`front` false: the column forms up round it, the front rank at its front), or
 *   the front rank's position (`front` true).
 */
function anchor(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, front: boolean): void {
  // The front rank must not start where nobody can stand
  const c0 = gr.cellAt(x, y);
  if (gr.probeBlocked?.(x, y, x, y) ?? gr.solid(c0)) {
    const c = gr.nearestFree(c0, 20);
    x = (c % gr.w + 0.5) * gr.cellSize;
    y = (((c / gr.w) | 0) + 0.5) * gr.cellSize;
  }
  const dx = g.destX - x, dy = g.destY - y, dl = dmath.hypot(dx, dy) || 1;
  let hx = dx / dl, hy = dy / dl;
  if (M.faceRoute && gr.lineBlocked(x, y, g.destX, g.destY)) {
    // The route does not set off straight for the goal: face the furthest point in sight along it. A route still
    // being searched is finished on the spot, as for a new route
    const f = gr.field(g.destCell);
    if (f.pending) gr.finish(f);
    if (lookAhead(gr, g, M, f, gr.cellAt(x, y), x, y, false)) {
      const ax = AIM.x - x, ay = AIM.y - y, al = dmath.hypot(ax, ay);
      if (al > 1e-6) {
        hx = ax / al;
        hy = ay / al;
      }
    }
  }
  // With `faceRoute`: how far along the route the column is laid out when forming up round the centre
  let along = 0;
  if (!front && M.faceRoute) {
    // The column forms up along the route: its rear as far behind the centre as there is room for (at most half its
    // depth), and from there one column depth on along the way the probe walks. Laid out straight round the centre
    // instead, the ranks of a column that forms up in a cramped place, or whose route sets off round a corner, would
    // have their places in or behind a wall
    const half = g.depth / 2, reach = gr.lineReach(x, y, x - hx * half, y - hy * half);
    const back = reach >= 1 ? half : Math.max(0, half * reach - gr.cellSize / 2);
    const bx = x - hx * back, by = y - hy * back;
    if (back > 0 && !(gr.probeBlocked?.(x, y, bx, by) ?? gr.blocked(gr.cellAt(bx, by)))) {
      x = bx;
      y = by;
    }
    along = g.depth;
  } else if (!front) {
    // The front rank at the front of the column (where it can walk there): the column then stands round the centre
    const fwd = Math.min(g.depth / 2, dl - M.scale);
    const lx = x + hx * fwd, ly = y + hy * fwd;
    if (fwd > 0 && !(gr.probeBlocked?.(x, y, lx, ly) ?? gr.blocked(gr.cellAt(lx, ly))) && !gr.lineBlocked(x, y, lx, ly)) {
      x = lx;
      y = ly;
    }
  }
  layTrail(g, M, x, y, hx, hy);
  Object.assign(g, {
    x, y, hx, hy, px: x, py: y, phx: hx, phy: hy, head: 0, rec: 0, v: 0, lag: M.lagStop,
    lead: 0, pDone: false, pBarred: false, narrowB: Infinity, endB: Infinity, tail: false, tailT: 0,
    field: gr.lineBlocked(x, y, g.destX, g.destY) ? gr.field(g.destCell) : null,
  });
  probeMove(gr, g, M, g.ahead + along, g.speed);
  // The front rank one column depth on from where the probe set out; no further than the probe got
  if (along) g.lead = g.lead > along ? g.lead - along : 0;
  placeFront(g, M);
  rowsAt(g, M, g.lead, g.rowB, g.rowLen, g.rowE);
  g.rowK.fill(1);
}

/**
 * Turn a marching group onto a new route (the same members ordered elsewhere) without forming up again: the column
 * and its trail stay, and the front rank turns straight for the new goal. Returns false and changes nothing when the
 * new route sets off at an angle to the front rank's heading whose cosine is below `rerouteCos` (it would have to
 * turn back); the game then starts a new march. For a march still on its way: one that has arrived is not asked.
 *
 * The stretch of trail the probe had walked ahead of the front rank is dropped, the probe returns to the front rank
 * and walks out its lead along the new route. The points kept get their envelope redone from the widths measured at
 * each: narrowing passed back from the dropped stretch is gone, narrow places behind still count.
 */
export function rerouteMarch(gr: MarchGround, g: March, M: MarchRules, destX: number, destY: number, destCell: number,
  hold: boolean, fx: number, fy: number): boolean {
  const field = gr.lineBlocked(g.x, g.y, destX, destY) ? gr.field(destCell) : null;
  // A route still being searched is finished on the spot: judging by the straight line alone would take a route that
  // leads back round an obstacle for one that needs no turning back
  if (field?.pending) gr.finish(field);
  const ox = g.destX, oy = g.destY, oc = g.destCell;
  g.destX = destX;
  g.destY = destY;
  g.destCell = destCell;
  let ax = destX - g.x, ay = destY - g.y;
  if (field && lookAhead(gr, g, M, field, gr.cellAt(g.x, g.y), g.x, g.y)) {
    ax = AIM.x - g.x;
    ay = AIM.y - g.y;
  }
  const al = dmath.hypot(ax, ay), hl = dmath.hypot(g.hx, g.hy);
  if (al > 1e-6 && (ax * g.hx + ay * g.hy) / (al * (hl || 1)) < M.rerouteCos) {
    g.destX = ox;
    g.destY = oy;
    g.destCell = oc;
    return false;
  }
  Object.assign(g, { field, hold, fx, fy });
  cutAhead(g, M);
  probeMove(gr, g, M, g.ahead, g.speed);
  placeFront(g, M);
  rowsAt(g, M, g.lead, g.rowB, g.rowLen, g.rowE);
  return true;
}

/** The front rank's position and heading: the point of the trail `lead` behind the probe. */
function placeFront(g: March, M: MarchRules): void {
  trailAt(g, M, g.lead);
  g.x = TP.x;
  g.y = TP.y;
  g.hx = TP.hx;
  g.hy = TP.hy;
}

const AIM = { x: 0, y: 0 };

/** The width of the way at the probe as far as it is known: with `flank`, the usable width at the newest trail point where that is less than the column's. */
function wayAt(g: March, M: MarchRules): number {
  return M.flank ? Math.min(g.width, widthAt(g, M, 0)) : g.width;
}

/**
 * Count cells along the flow field from under the probe and take the furthest one a straight walk reaches (no
 * further than the look-ahead distance), into `AIM`. A flow field has eight directions; walked as it is, the route
 * is a polyline, and a rank following it would wheel at every kink. With `MarchRules.lookClear` the furthest cell
 * the walk to which is also clear that share of the column's width to each side is taken when there is one, so the
 * straightened route keeps its distance from the corners it goes round.
 * @param laid False while forming up, before the trail is laid out: no usable width is known yet.
 */
function lookAhead(gr: MarchGround, g: March, M: MarchRules, f: FlowField, cell: number, x = g.px, y = g.py, laid = true): boolean {
  const mw = gr.w, T = gr.cellSize;
  const look = Math.max(M.lookMin, g.width * M.lookK);
  const max = Math.ceil(look / T) * 2 + 2;
  // With `lookClear` a point the walk to which is also clear to each side is preferred to a further one that is only
  // just in sight: a line of sight that only just passes a corner would lead the column along the corner's wall, to
  // turn round the corner on the spot
  const side = M.lookClear > 0 ? (laid ? wayAt(g, M) : g.width) * M.lookClear : 0;
  let c = cell, ok = false, wide = false;
  // A real passage can overlap a blocked cell with no flow direction. Rejoin the field through a visible
  // neighbour; its centre remains the aim if the following bend hides every point further down the route.
  if (f.dirs[c] === DIR_NONE && gr.probeBlocked && gr.blocked(c) && gr.probeBlocked(x, y, x, y) === false) {
    c = nearestCell(mw, gr.h, cell, 1, candidate => f.dirs[candidate] !== DIR_NONE && !gr.blocked(candidate)
      && !gr.lineBlocked(x, y, (candidate % mw + 0.5) * T, (((candidate / mw) | 0) + 0.5) * T));
    if (c !== cell) {
      AIM.x = (c % mw + 0.5) * T;
      AIM.y = (((c / mw) | 0) + 0.5) * T;
      ok = true;
    }
  }
  let inPassage = false;
  for (let k = 0; k < max; k++) {
    const dir = f.dirs[c];
    if (dir > 7) {
      if (dir === DIR_HERE && !gr.lineBlocked(x, y, g.destX, g.destY)) {
        AIM.x = g.destX;
        AIM.y = g.destY;
        ok = true;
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
      if (section && section.negative + section.positive < g.width * M.narrow) {
        const offset = (section.positive - section.negative) / 2;
        const mx = px + section.axisX * offset, my = py + section.axisY * offset;
        if (!gr.lineBlocked(x, y, mx, my)) {
          px = mx;
          py = my;
          centered = true;
        }
      } else if (inPassage) {
        // Keep the exit as the waypoint until it is within one cell. Looking past it draws a straight
        // corridor towards whichever corner happens to reveal the next cell outside.
        break;
      }
    }
    if ((px - x) ** 2 + (py - y) ** 2 > look * look) break;
    if (gr.lineBlocked(x, y, px, py)) break;
    if (side > 0) {
      const l = dmath.hypot(px - x, py - y);
      if (l > 1e-6) {
        const sx = -(py - y) / l * side, sy = (px - x) / l * side;
        if (!gr.lineBlocked(x + sx, y + sy, px + sx, py + sy) && !gr.lineBlocked(x - sx, y - sy, px - sx, py - sy)) wide = true;
        else if (wide) continue;
      }
    }
    AIM.x = px;
    AIM.y = py;
    inPassage = centered && (px - x) ** 2 + (py - y) ** 2 > T * T;
    ok = true;
  }
  return ok;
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
 * @param vref The speed this stretch is walked at: the heading turns at most `turn` per second, converted here to a
 *   turn per unit walked.
 */
function probeMove(gr: MarchGround, g: March, M: MarchRules, dist: number, vref: number): void {
  const mw = gr.w, T = gr.cellSize;
  const turnK = M.turn / (vref > M.scale ? vref : M.scale), sub = PROBE_SUB * M.scale;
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
    let fdx = 0, fdy = 0;
    if (f) {
      if (f.dead) f = g.field = gr.field(g.destCell);
      f.lastUse = gr.tick;
      const dir = f.dirs[cell];
      if (dir < 8) {
        const kk = dir & 1 ? 0.7071 : 1;
        fdx = DIRX[dir] * kk;
        fdy = DIRY[dir] * kk;
        if (lookAhead(gr, g, M, f, cell)) {
          tx = AIM.x;
          ty = AIM.y;
        } else {
          tx = g.px + fdx * T;
          ty = g.py + fdy * T;
        }
      } else if (dir === DIR_NONE && gr.probeBlocked && lookAhead(gr, g, M, f, cell)) {
        tx = AIM.x;
        ty = AIM.y;
      } else if (dir !== DIR_HERE && f.pending) return; // The route is not known here yet: wait
    }
    const ha = dmath.atan2(g.phy, g.phx);
    let da = dmath.atan2(ty - g.py, tx - g.px) - ha;
    if (da > Math.PI) da -= Math.PI * 2;
    else if (da < -Math.PI) da += Math.PI * 2;
    // With `flank` the usable width is known all along the route: where the way is narrower than the column, the
    // squeezed ranks can wheel as tightly as the way is wide
    const way = wayAt(g, M);
    const radius = dd < g.width ? M.scale : Math.max(M.turnR, way / 2);
    let turn = step / radius;
    if (turn > step * turnK) turn = step * turnK;
    const na = ha + (da > turn ? turn : da < -turn ? -turn : da);
    g.phx = dmath.cos(na);
    g.phy = dmath.sin(na);
    // The direction walked: while the heading still turns, a little off it, so the ranks sidestep onto the route
    let ma = na;
    const rest = da - (na - ha);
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

/** With the probe at the goal (while winding up), it coasts straight on along its last heading: no cell checks, no narrow places measured, it only keeps leading the column on. */
function coast(gr: MarchGround, g: March, M: MarchRules, dist: number): void {
  advance(gr, g, M, g.px + g.phx * dist, g.py + g.phy * dist, false);
}

/** Move the probe to (nx, ny): the front rank falls that much further behind, and the stretch walked gets a trail point every `trailStep`, each with its narrow place measured when `measure` is set. */
function advance(gr: MarchGround, g: March, M: MarchRules, nx: number, ny: number, measure: boolean): void {
  const st = M.trailStep, T = gr.cellSize;
  const ox = g.px, oy = g.py;
  const moved = dmath.hypot(nx - ox, ny - oy);
  g.px = nx;
  g.py = ny;
  if (moved <= 0) return;
  g.lead += moved;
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
    addPoint(gr, g, M, x, y, measure ? ((ey / T) | 0) * gr.w + ((ex / T) | 0) : -1, measure);
  }
}

/**
 * The front rank's top speed (before ground, weather and waiting): the group's marching speed, or its full speed once
 * most members act on their own. When the ranks ahead spread out, ranks still in a narrow place must move faster to
 * keep up: this measures how far each rank moves per unit the front rank moves (into `rowK`) and keeps every rank
 * within `trot` of its own full speed. With ranks folded, the whole column trots through, at the pace of the slowest
 * folded rank.
 */
function paceTop(g: March, M: MarchRules): number {
  rowsAt(g, M, g.lead - M.scale, TB, TL, TE, TW);
  let fold = 1, foldRun = Infinity;
  for (let r = 0; r < g.rows; r++) {
    // Kept in this order, not as (rowE − TE) / scale: with scale 1 the grouping decides the last bit of the result
    g.rowK[r] = 1 + g.rowE[r] / M.scale - TE[r] / M.scale;
    const fr = g.rowLen[r] / g.rowD[r];
    if (fr > 1 && g.rowRun[r] < foldRun) foldRun = g.rowRun[r];
    if (fr > fold) fold = fr;
  }
  let top = g.free > 0.5 ? g.run : g.speed;
  if (fold > 1 && foldRun * M.trot > top) top += (foldRun * M.trot - top) * smooth(fold - 1);
  for (let r = 0; r < g.rows; r++) {
    let kr = g.rowK[r];
    // With `wheel` it is the outermost place of the rank that must keep within the rank's speed. A rank on a bend
    // with the front rank past it moves that much less along the trail (it closes up), so the two cancel; a front
    // rank on a bend itself is what this slows down. Not within one width of the goal: there the probe turned as
    // sharply as it took to reach the goal, and the members are about to leave for their own spots
    if (M.wheel && !(g.pDone && g.lead < g.width)) kr *= TW[r];
    if (kr <= 1) continue;
    const rt = g.rowRun[r] * M.trot, lim = (rt > g.speed ? rt : g.speed) / kr;
    if (lim < top) top = lim;
  }
  return top;
}

/** Whether the column must wind up when the front rank arrives: the nearest narrow place is still at the last rank's rear or behind it, so some ranks have not passed it. */
function needTail(g: March, M: MarchRules): boolean {
  const last = g.rows - 1;
  return g.narrowB < g.rowB[last] + g.rowLen[last] / 2 + M.trailStep * TAIL_SLACK;
}

/**
 * The speed factor of the ground under the front rank, always positive. The front rank is an interpolated point of
 * the trail: along a bridge or a bank it may fall into an impassable cell, and while winding up it coasts in a
 * straight line, possibly into water or walls. Without a positive value there, the goal cell counts while winding up,
 * otherwise the cell the probe walked through at the nearest trail point; failing that, 1. A zero would stop the front
 * rank, the probe with it, and the group would stand there for good.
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

/** Count each group's members and how far they lag, and settle whether it is opposed, breaks ranks or forms up again. */
function tally(marches: March[], grounds: (layer: number) => MarchGround, mem: MarchMembers, M: MarchRules, dt: number): void {
  for (const g of marches) g.cnt = g.lagSum = g.lagApart = g.over = g.cEngaged = g.cFree = g.cOpposed = g.sx = g.sy = 0;
  // Each march's ground, asked for once per tally
  const grs: (MarchGround | undefined)[] = [];
  for (let i = 0; i < mem.n; i++) {
    const gi = mem.march(i);
    if (gi < 0 || !mem.alive(i)) continue;
    const g = marches[gi];
    const st = mem.state(i);
    if (!g.alive || (g.arrived && !g.tail) || st & MEMBER_OUT) {
      mem.leave(i);
      continue;
    }
    g.cnt++;
    g.sx += mem.x(i);
    g.sy += mem.y(i);
    if (st & MEMBER_ENGAGED) {
      g.cEngaged++;
      if (st & MEMBER_OPPOSED) g.cOpposed++;
    }
    if (st & MEMBER_FREE) {
      // A member acting on its own keeps no place and does not count as lagging
      g.cFree++;
      continue;
    }
    marchSlot(g, M, mem.row(i), mem.col(i), mem.lateral(i));
    const gr = grs[gi] ??= grounds(g.layer);
    // A place nobody can stand on, or cut off from its rank's middle: this part of the column is draped over an obstacle
    if (!gr.standable(SLOT.x, SLOT.y) || gr.lineBlocked(SLOT.cx, SLOT.cy, SLOT.x, SLOT.y)) g.over++;
    const ox = SLOT.x - mem.x(i), oy = SLOT.y - mem.y(i);
    // A member whose place is behind it does not lag: it waits for the place, or walks on while the group is opposed;
    // either way the front rank need not wait
    if (ox * SLOT.hx + oy * SLOT.hy < -M.waitAhead) continue;
    const lag = Math.sqrt(ox * ox + oy * oy);
    if (mem.apart(i)) g.lagApart += lag > M.lagCap ? M.lagCap : lag;
    else g.lagSum += lag > M.lagCap ? M.lagCap : lag;
  }
  for (const g of marches) {
    if (!g.alive) continue;
    g.n = g.cnt;
    if (!g.cnt) g.alive = false;
    else {
      // While the column is draped over an obstacle, members out of reach of their places are finding their own way
      // and the front rank does not wait for them: waiting would hold the ranks behind on this side of the obstacle
      // too, and the group would pass it one rank at a time. Once the whole column is clear they count again, and the
      // front rank slows for them to fall in
      const draped = g.over > Math.max(1, g.cnt * M.overMin);
      g.lag = (g.lagSum + (draped ? 0 : g.lagApart)) / g.cnt;
      g.engaged = g.cEngaged / g.cnt;
      g.free = g.cFree / g.cnt;
      // Engaged: break ranks. Afterwards the group forms up round where its members are now; it does not walk back
      const loose = (g.hold && g.engaged > M.holdEngaged) || g.free > 0.5;
      // Counted down by the tally interval, so a lone opponent appearing and gone again does not send the group
      // forward and straight back to waiting for places
      if (g.cOpposed > 0) g.opposedT = M.opposedLinger;
      else if (g.opposedT > 0) g.opposedT -= dt * TALLY;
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
    if (g.tail && (g.tailT += dt) > M.tailMax) {
      // Winding up for too long (somebody is stuck): break up, the rest make for their spots on their own
      g.tail = false;
      continue;
    }
    const gr = grounds(g.layer);
    // While winding up the column only leads the ranks behind through the narrow place; it waits for nobody
    const k = (M.lagStop - g.lag) / (M.lagStop - M.lagFull);
    const mult = g.tail ? 1 : g.hold && g.engaged > M.holdEngaged ? 0 : k < 0 ? 0 : k > 1 ? 1 : k;
    const sp = paceTop(g, M) * frontGround(gr, g, M) * gr.speedScale * mult;
    g.v = sp;
    if (sp <= 0) continue;
    const step = sp * dt;
    if (g.pDone && !g.tail && g.lead <= step + M.scale) {
      if (gr.probeBlocked?.(g.x, g.y, g.destX, g.destY)) {
        anchor(gr, g, M, g.x, g.y, true);
        continue;
      }
      g.arrived = true;
      if (needTail(g, M)) {
        // Ranks behind have not passed the narrow place: the column stays and keeps leading; members leave one by one
        g.tail = true;
        g.tailT = 0;
      } else {
        g.x = g.destX;
        g.y = g.destY;
        g.v = 0;
        continue;
      }
    }
    // The front rank takes the heading factor like the members do, or places and members would drift apart. Only the
    // direction counts: on a bend the interpolated heading is not a unit vector and must not weaken the factor
    const wf = gr.headingScale(g.hx, g.hy);
    const full = step * wf;
    // The front rank walks along the trail, up to the probe
    const df = full > g.lead ? g.lead : full;
    g.lead -= df;
    if (df < full) g.v = df / (dt * wf);
    // The probe walks as far as the front rank did, and a little more while it is short of its lead (it was held up,
    // or the route has only just been found)
    const want = g.ahead - g.lead;
    if (want > 1e-6) {
      const adv = want < df + gr.cellSize ? want : df + gr.cellSize;
      if (g.tail) coast(gr, g, M, adv);
      else if (!g.pDone) probeMove(gr, g, M, adv, sp * wf);
    }
    if (!g.tail) g.blocked = g.pBarred && g.lead < M.scale;
    const oldX = g.x, oldY = g.y;
    placeFront(g, M);
    if (!g.tail && df > 0) {
      // A gate narrower than the trail sampling interval can close behind the probe.
      if (gr.probeBlocked?.(oldX, oldY, g.x, g.y)) anchor(gr, g, M, oldX, oldY, true);
      else if (routeCut(gr, g, M)) anchor(gr, g, M, g.x, g.y, true);
    }
    rowsAt(g, M, g.lead, g.rowB, g.rowLen, g.rowE);
  }
}

/**
 * Result of `steerMember`. With `STEER_KEEP`: the velocity to move at; `set` is false when the member is on its
 * place and the answer is "as you were" (the velocity is then zero, and a game that had the member moving for a
 * reason of its own may leave that be). With `STEER_APART` and `STEER_PUSH`: the speed to move at along its own
 * route. `apart`: whether the member is off its place this step (the game keeps it for `MarchMembers.apart`).
 */
export const STEER = { vx: 0, vy: 0, set: false, speed: 0, apart: false };
/**
 * What `steerMember` returns:
 * - `STEER_IDLE`: the group is not marching in ranks right now; the member moves as if it had no march.
 * - `STEER_LEAVE`: the member has left the march (the game clears its membership) and makes for its own spot.
 * - `STEER_PUSH`: the member stays in the march but walks on along its route instead of waiting for its place.
 * - `STEER_APART`: the member finds its own way along its route at `STEER.speed`, and rejoins when it can.
 * - `STEER_KEEP`: the member keeps its place: it moves at (`STEER.vx`, `STEER.vy`).
 */
export const STEER_IDLE = 0, STEER_LEAVE = 1, STEER_PUSH = 2, STEER_APART = 3, STEER_KEEP = 4;

/**
 * What a member of march `g` does this step; call it for each member after `updateMarches`.
 * @param row, col, lateral The member's rank, place in it and lateral offset, from the formation the march was made with.
 * @param ux, uy Where the member stands; destX, destY its own spot at the goal.
 * @param speed, run The member's speed now and its full speed, in world units per second.
 * @param free The member acts on its own this step (it keeps no place).
 */
export function steerMember(gr: MarchGround, g: March, M: MarchRules, row: number, col: number, lateral: number, ux: number, uy: number,
  destX: number, destY: number, speed: number, run: number, free: boolean): number {
  STEER.vx = STEER.vy = 0;
  STEER.set = STEER.apart = false;
  STEER.speed = speed;
  if (!g.alive || (g.arrived && !g.tail)) return STEER_LEAVE;
  // Places are kept only while nothing else is going on
  if (g.blocked || g.loose || free) return STEER_IDLE;
  marchSlot(g, M, row, col, lateral);
  // Whether the place is behind the member, measured along the column's direction of travel there
  const behind = (SLOT.x - ux) * SLOT.hx + (SLOT.y - uy) * SLOT.hy < -M.waitAhead;
  // Winding up: the rank has passed the goal, or no narrow place lies ahead and the spot is in sight
  if (g.tail && marchRelease(gr, g, ux, uy, destX, destY)) return STEER_LEAVE;
  // The place is behind and the group is opposed: do not wait for it. Whether the place is in reach does not matter
  // (past an obstacle it often is not), and there is nothing to catch up with: the member is ahead of its place
  if (behind && g.opposedT > 0) return STEER_PUSH;
  const mode = marchFollow(gr, ux, uy);
  if (mode !== FOLLOW_SLOT) STEER.apart = true;
  // Winding up with neither the place nor the rank in reach: no rejoining
  if (mode === FOLLOW_APART && g.tail) return STEER_LEAVE;
  if (mode === FOLLOW_APART) {
    // Out of reach of the place and the rank: do not wait, find a way round and fall in afterwards. Run to catch up
    // with a place ahead; with the place behind, move at the rank's pace instead of running ahead to stand and wait
    if (!behind) STEER.speed = run;
    else {
      const v = Math.max(SLOT.v, speed * M.apartTrail);
      STEER.speed = v < run ? v : run;
    }
    return STEER_APART;
  }
  // Aim a little ahead of the point to follow: on its place the member moves at its rank's pace, behind it runs
  const ex = FOLLOW.x + SLOT.hx * SLOT.v * M.leadTime - ux, ey = FOLLOW.y + SLOT.hy * SLOT.v * M.leadTime - uy;
  const ed = Math.sqrt(ex * ex + ey * ey);
  if (behind) {
    // The place is behind (the member got ahead on a detour): stand and wait for it, do not walk back
    STEER.set = true;
  } else if (ed > 0.5 * M.scale) {
    let v = ed / M.leadTime;
    if (v > run) v = run;
    STEER.vx = (ex / ed) * v;
    STEER.vy = (ey / ed) * v;
    STEER.set = true;
  }
  return STEER_KEEP;
}

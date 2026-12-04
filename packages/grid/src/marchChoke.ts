/**
 * Column march: measuring a narrow place. At a point of the trail, find the shortest cross-section with a large
 * obstacle on both sides, each blocking its whole wing, and give the width across the route on each side and the
 * direction of the cross-section. A place with an obstacle on one side only, or one that leaves the wing tip free
 * (the wings can pass round it), is not a narrow place. A long wall blocks its wing however thin it is, and where no
 * narrow place is found, what stands beside the route is still recorded, side by side, so that ranks keep clear of it.
 * Also how far the end of a rank reaches along its own line, and how it stays on the end of a wall it wheels round.
 */
import { dmath, smooth } from '@pocketrts/determinism';
import type { March, MarchGround, MarchRules } from './marchTypes.js';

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
  const d = rayHit(gr, x, y, dx, dy, g.width);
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
export function chokeAt(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, tx: number, ty: number): void {
  chokeClear(g);
  const section = gr.crossSection?.(x, y, tx, ty);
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
    if (dr < 0) continue;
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
  const dr = rayHit(gr, x, y, -ty, tx, g.width), dl = rayHit(gr, x, y, ty, -tx, g.width);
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
  const T = gr.cellSize, n = Math.round(END_BACK / END_STEP);
  END.x = ex;
  END.y = ey;
  // Along the line itself: what anything behind it is weighed against
  const d0 = rayHit(gr, x, y, ex, ey, g.width), ref = d0 < 0 ? g.width : d0;
  // The obstacle behind the line that counts: the one whose distance divided by its share is least, and less than
  // the distance along the line. How far behind the line it lies, and its share
  let best = ref, at = 0, hold = 0, d = d0, ox = 0, oy = 0;
  for (let i = 0; i < n; i++) {
    const a = END_BACK * i / n;
    if (i) {
      const c = dmath.cos(a), s = dmath.sin(a) * sg;
      d = rayHit(gr, x, y, ex * c - ey * s, ex * s + ey * c, g.width);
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
    if (dist < 1e-9) continue;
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
  if (hold > 0 && rayHit(gr, x, y, -ey * sg, ex * sg, best * hold) >= 0) hold = 0;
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
  let turn = at * (1 - u), room = turned(gr, g, x, y, ex, ey, sg, turn);
  if ((room < 0 || room > best) && at - END_NEAR > turn) {
    // The half does not meet anything within its reach yet. Where a line just short of the wall end does (the far
    // face of the wall), turn it back towards where it meets that at its reach, all the way while the wall end is
    // still near the line: the end of the rank is then on the wall. Halving the angle between a line that reaches
    // too far and one that does not
    let lo = turn, hi = at - END_NEAR;
    const far = turned(gr, g, x, y, ex, ey, sg, hi);
    if (far >= 0 && far <= best) {
      for (let i = 0; i < END_HALVE; i++) {
        const mid = (lo + hi) / 2, r = turned(gr, g, x, y, ex, ey, sg, mid);
        if (r >= 0 && r <= best) hi = mid;
        else lo = mid;
      }
      turn += (hi - turn) * keep;
    }
    room = turned(gr, g, x, y, ex, ey, sg, turn);
  }
  const r = (room < 0 || room > best ? best : room) - M.chokePad;
  END.room = r < 0 ? 0 : r;
}

/**
 * Turn the half of a rank along (ex, ey) from (x, y) back by `turn` radians, into `END.x`, `END.y`. Returns the
 * distance along it to the first solid cell, −1 when there is none within the column's width.
 */
function turned(gr: MarchGround, g: March, x: number, y: number, ex: number, ey: number, sg: number, turn: number): number {
  const c = dmath.cos(turn), s = dmath.sin(turn) * sg;
  END.x = ex * c - ey * s;
  END.y = ex * s + ey * c;
  return rayHit(gr, x, y, END.x, END.y, g.width);
}

/** Whether (x, y) is on a solid cell of the grid (or off the map). */
export function onSolid(gr: MarchGround, x: number, y: number): boolean {
  return solidCell(gr, Math.floor(x / gr.cellSize), Math.floor(y / gr.cellSize));
}

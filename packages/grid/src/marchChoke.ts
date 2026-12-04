/**
 * Column march: measuring a narrow place. At a point of the trail, find the shortest cross-section with a large
 * obstacle on both sides, each blocking its whole wing, and give the width across the route on each side and the
 * direction of the cross-section. A place with an obstacle on one side only, or one that leaves the wing tip free
 * (the wings can pass round it), is not a narrow place. A long wall blocks its wing however thin it is, and where no
 * narrow place is found, what stands beside the route is still recorded, side by side, so that ranks keep clear of it.
 */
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

/** Distance from (x, y) along the unit vector (dx, dy) to the first solid cell; −1 when there is none within `max`. */
function rayHit(gr: MarchGround, x: number, y: number, dx: number, dy: number, max: number): number {
  const T = gr.cellSize;
  let cx = Math.floor(x / T), cy = Math.floor(y / T);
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
      if (solidCell(gr, cx + sx, cy) || solidCell(gr, cx, cy + sy)) return d;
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
    if (solidCell(gr, cx, cy)) return d;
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
 * The room from (x, y) along the unit vector (dx, dy): to the first solid cell within the column's width, less the
 * clearance `chokePad`; as wide as where nothing was measured when nothing stands that way.
 */
export function roomAlong(gr: MarchGround, g: March, M: MarchRules, x: number, y: number, dx: number, dy: number): number {
  const d = rayHit(gr, x, y, dx, dy, g.width);
  return d < 0 ? g.open : Math.max(0, d - M.chokePad);
}

/** Whether (x, y) is on a solid cell of the grid (or off the map). */
export function onSolid(gr: MarchGround, x: number, y: number): boolean {
  return solidCell(gr, Math.floor(x / gr.cellSize), Math.floor(y / gr.cellSize));
}

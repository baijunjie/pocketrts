/**
 * Unit motion: walking. How a unit's body meets obstacles (it may not move into one, and rolls round the corner of
 * one it brushes), how fast it may go, a step towards a velocity or a point, its own way to a point when the line is
 * blocked, and friendly units moving apart where they overlap.
 */
import { bodyContact } from './body.js';
import { dmath } from '@pocketrts/determinism';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { flowDirection } from './flowfield.js';
import type { MarchGround } from './marchTypes.js';
import { sweepBlocked } from './marchFollow.js';
import type { Motion } from './motion.js';

/** What a unit is doing: nothing (it stands, and gives way to whoever overlaps it), marching in a column, walking to its spot on its own, or standing on its spot. */
export const MOVE_IDLE = 0, MOVE_MARCH = 1, MOVE_WALK = 2, MOVE_HOME = 3;

/**
 * Whether a move from cell a to cell b is allowed: b open, and the step one the ground allows (no cutting between
 * two diagonal obstacles). A unit whose own cell is blocked (an obstacle was put on it) may move to any cell inside
 * the map's outer ring, so it can walk out but never off the map.
 */
function canEnter(gr: MarchGround, a: number, b: number): boolean {
  if (gr.blocked(a)) {
    const bx = b % gr.w, by = (b / gr.w) | 0;
    return bx > 0 && by > 0 && bx < gr.w - 1 && by < gr.h - 1;
  }
  if (gr.blocked(b)) return false;
  return a === b || gr.canStep(a, b);
}

/** A unit's body counts against obstacles with at most this share of a cell as its radius: a larger one still passes a way one cell wide. */
const BODY_MOST = 0.45;

/** From `inWall`: the direction out of the cell the disc is deepest in (from the cell's nearest point to the disc's middle; 0, 0 when the middle is inside it). */
const WALL_OUT = { x: 0, y: 0 };

/**
 * How deep a disc of radius r about (x, y) reaches into a blocked cell: the most of all the cells it touches (0: it
 * is clear of them all). The way out of that cell goes into `WALL_OUT`.
 */
function inWall(gr: MarchGround, x: number, y: number, r: number): number {
  const T = gr.cellSize;
  if (r > BODY_MOST * T) r = BODY_MOST * T;
  const x0 = Math.floor((x - r) / T), x1 = Math.floor((x + r) / T), y0 = Math.floor((y - r) / T), y1 = Math.floor((y + r) / T);
  let deep = 0;
  for (let cy = y0 < 0 ? 0 : y0; cy <= y1 && cy < gr.h; cy++) {
    for (let cx = x0 < 0 ? 0 : x0; cx <= x1 && cx < gr.w; cx++) {
      if (!gr.blocked(cy * gr.w + cx)) continue;
      const nx = x < cx * T ? cx * T : x > (cx + 1) * T ? (cx + 1) * T : x, ny = y < cy * T ? cy * T : y > (cy + 1) * T ? (cy + 1) * T : y;
      const far = Math.sqrt((nx - x) * (nx - x) + (ny - y) * (ny - y)), d = r - far;
      if (d > deep) {
        deep = d;
        WALL_OUT.x = far > 0 ? (x - nx) / far : 0;
        WALL_OUT.y = far > 0 ? (y - ny) / far : 0;
      }
    }
  }
  return deep;
}

/** Whether a body of radius r about (x, y) is clear of every blocked cell, as the units' motion judges it. */
export function bodyClear(gr: MarchGround, x: number, y: number, r: number): boolean {
  return inWall(gr, x, y, r) <= 0;
}

/**
 * Whether unit i may move to (x, y): into a cell it may enter (`canEnter`), and with its whole body clear of
 * obstacles there, not only its middle. A unit whose body is in an obstacle already (one was put up beside it, or it
 * was placed there) may move wherever it is no deeper in; and a unit walking to its spot may go as deep as it will
 * stand on the spot, so a spot the game chose right beside a wall can still be reached.
 */
function canMove(mo: Motion, gr: MarchGround, i: number, x: number, y: number): boolean {
  return canMoveFrom(mo, gr, i, mo.x[i], mo.y[i], x, y);
}

/** `canMove` for unit i standing at (fx, fy). */
export function canMoveFrom(mo: Motion, gr: MarchGround, i: number, fx: number, fy: number, x: number, y: number): boolean {
  if (!canEnter(gr, gr.cellAt(fx, fy), gr.cellAt(x, y))) return false;
  const r = mo.radius[i], deep = inWall(gr, x, y, r);
  if (deep <= 1e-6 * gr.cellSize) return true;
  if (deep <= inWall(gr, fx, fy, r)) return true;
  return mo.state[i] === MOVE_WALK && deep <= inWall(gr, mo.spotX[i], mo.spotY[i], r);
}

/**
 * Where only its body keeps unit i from moving by (dx, dy) (it would brush an obstacle its middle passes clear of):
 * the move of the same length along the obstacle's face there, into `ROUND`, and whether there is one it can make. So
 * a unit rolls round the corner of a tree or a rock instead of stopping at it and stepping sideways and back.
 */
function roundWall(mo: Motion, gr: MarchGround, i: number, dx: number, dy: number): boolean {
  const x = mo.x[i], y = mo.y[i], d = Math.sqrt(dx * dx + dy * dy);
  if (!(d > 0) || !canEnter(gr, gr.cellAt(x, y), gr.cellAt(x + dx, y + dy))) return false;
  if (inWall(gr, x + dx, y + dy, mo.radius[i]) <= 0) return false;
  const ox = WALL_OUT.x, oy = WALL_OUT.y;
  if (!ox && !oy) return false;
  // (along the face, the way the move points; a move straight at the face has no such way)
  let tx = -oy, ty = ox;
  const along = dx * tx + dy * ty;
  if (along < 0) {
    tx = -tx;
    ty = -ty;
  }
  if (Math.abs(along) < 0.05 * d) return false;
  // (a little off the face: along it exactly, the rounded position could still touch)
  const off = 1e-3 * gr.cellSize;
  ROUND.x = tx * d + ox * off;
  ROUND.y = ty * d + oy * off;
  return canMove(mo, gr, i, x + ROUND.x, y + ROUND.y);
}
const ROUND = { x: 0, y: 0 };

/** Move unit i to (nx, ny), along the face of an obstacle its body would brush, or sliding along one axis, when the full move is blocked. */
export function tryMove(mo: Motion, gr: MarchGround, i: number, nx: number, ny: number): void {
  // As the position will be stored (in single precision): rounded only afterwards, a position just short of a cell
  // border could land on it, and the unit would stand in an obstacle
  nx = Math.fround(nx);
  ny = Math.fround(ny);
  if (canMove(mo, gr, i, nx, ny)) {
    mo.x[i] = nx;
    mo.y[i] = ny;
  } else if (roundWall(mo, gr, i, nx - mo.x[i], ny - mo.y[i])) {
    mo.x[i] = Math.fround(mo.x[i] + ROUND.x);
    mo.y[i] = Math.fround(mo.y[i] + ROUND.y);
  } else if (canMove(mo, gr, i, nx, mo.y[i])) mo.x[i] = nx;
  else if (canMove(mo, gr, i, mo.x[i], ny)) mo.y[i] = ny;
}

/** Unit i's full speed on the ground it stands on this step. */
export function fullSpeed(mo: Motion, gr: MarchGround, i: number): number {
  const s = gr.speedAt(gr.cellAt(mo.x[i], mo.y[i]));
  return mo.speed[i] * mo.speedFactor[i] * (s > 0 ? s : 1) * gr.speedScale;
}

/**
 * The speed unit i walks to its spot at: its full speed, or the pace of the column it arrived with where that is less
 * (`walkTop` by default), on the ground it stands on. Its full speed and the pace both count the game's factor on the unit
 * (`Motion.speedFactor`), and the ground's factors come on top of either.
 */
export function walkSpeed(mo: Motion, gr: MarchGround, i: number, top = mo.work.walkTop[i]): number {
  const full = fullSpeed(mo, gr, i), own = mo.speed[i] * mo.speedFactor[i];
  return top >= own ? full : (full / own) * top;
}

/**
 * One step of unit i towards the velocity (dvx, dvy): its own velocity changes by no more than its acceleration
 * allows, and it moves by that. What an obstacle takes off the move is taken off the velocity too.
 */
export function drive(mo: Motion, gr: MarchGround, i: number, dvx: number, dvy: number): void {
  const dt = mo.work.dt, a = mo.moves.accel * mo.speed[i] * mo.speedFactor[i] * dt;
  mo.work.wantX[i] = dvx;
  mo.work.wantY[i] = dvy;
  let ax = dvx - mo.vx[i], ay = dvy - mo.vy[i];
  const al = dmath.hypot(ax, ay);
  if (al > a) {
    ax *= a / al;
    ay *= a / al;
  }
  const x0 = mo.x[i], y0 = mo.y[i];
  tryMove(mo, gr, i, x0 + (mo.vx[i] + ax) * dt, y0 + (mo.vy[i] + ay) * dt);
  mo.vx[i] = (mo.x[i] - x0) / dt;
  mo.vy[i] = (mo.y[i] - y0) / dt;
}

/**
 * One step of unit i towards (x, y) at up to `top`, easing into the point when it is where the unit means to stop
 * (`last`). Where the straight step is blocked, the unit slides along the obstacle at its full pace, not just by the
 * part of the step that points along it: creeping round a corner, it would hold up the units behind it.
 */
function walkTo(mo: Motion, gr: MarchGround, i: number, x: number, y: number, top: number, last: boolean): void {
  const dt = mo.work.dt, dx = x - mo.x[i], dy = y - mo.y[i], d = dmath.hypot(dx, dy);
  if (d < 1e-3) {
    drive(mo, gr, i, 0, 0);
    return;
  }
  const ease = last ? mo.moves.ease : dt, v = Math.min(top, d / ease);
  // Along one axis: eased into the point's coordinate on it, so a slide does not carry the unit past the point
  const vx = Math.sign(dx) * Math.min(top, Math.abs(dx) / ease), vy = Math.sign(dy) * Math.min(top, Math.abs(dy) / ease);
  if (canMove(mo, gr, i, mo.x[i] + (dx / d) * v * dt, mo.y[i] + (dy / d) * v * dt)) drive(mo, gr, i, (dx / d) * v, (dy / d) * v);
  else if (roundWall(mo, gr, i, (dx / d) * v * dt, (dy / d) * v * dt)) drive(mo, gr, i, ROUND.x / dt, ROUND.y / dt);
  else if (dx && canMove(mo, gr, i, mo.x[i] + vx * dt, mo.y[i])) drive(mo, gr, i, vx, 0);
  else if (dy && canMove(mo, gr, i, mo.x[i], mo.y[i] + vy * dt)) drive(mo, gr, i, 0, vy);
  else drive(mo, gr, i, 0, 0);
}

/**
 * One step of unit i on its own way to (tx, ty) at up to `top`: straight when the line is clear, else for the
 * furthest cell in sight on a way round (`MarchGround.detour`), else along a field to the rank or goal.
 * A detached file seeking the moving ranks uses their field just as it does during assembly.
 */
export function seek(mo: Motion, gr: MarchGround, i: number, top: number, tx: number, ty: number, regroup = false): void {
  const w = mo.work, x = mo.x[i], y = mo.y[i];
  const group = mo.groups[mo.group[i]];
  const g = group?.together && (group.march?.gather || regroup) ? group.march : null;
  const route = w.regroup[i];
  w.regroup[i] = undefined;
  // Leave a small tolerance at tangency for bodies sliding along a wall.
  const radius = Math.min(mo.radius[i], BODY_MOST * gr.cellSize) - 1e-6 * gr.cellSize;
  // A final approach along a grid line can be clear to the centre
  // while the leading edge hits the flat face of a wall. Allow a game
  // to request a final spot touching the wall, as canMoveFrom does.
  const sweep = g || (mo.state[i] === MOVE_WALK && bodyClear(gr, tx, ty, radius));
  if (sweep ? !sweepBlocked(gr, x, y, tx, ty, radius) : !gr.lineBlocked(x, y, tx, ty)) {
    walkTo(mo, gr, i, tx, ty, top, true);
    return;
  }
  const cell = gr.cellAt(x, y), T = gr.cellSize, every = Math.max(1, Math.round(mo.moves.repath / w.dt));
  if (w.tick - w.wayAt[i] >= every || (w.hasWay[i] && dmath.hypot(w.wayX[i] - x, w.wayY[i] - y) < T / 8)) {
    w.wayAt[i] = w.tick;
    w.hasWay[i] = 0;
    const len = gr.detour ? gr.detour(cell, gr.cellAt(tx, ty), mo.moves.detour, w.path) : 0;
    // The way runs from the target back to the unit: head for the furthest cell in plain sight
    for (let k = 0; k < len && !w.hasWay[i]; k++) {
      const c = w.path[k], cx = (c % gr.w + 0.5) * T, cy = (((c / gr.w) | 0) + 0.5) * T;
      // Where the centre line grazes a corner, the body can get trapped
      // short of its stationary rank. Choose a nearer visible waypoint.
      if (sweep ? !sweepBlocked(gr, x, y, cx, cy, radius) : !gr.lineBlocked(x, y, cx, cy)) {
        w.wayX[i] = cx;
        w.wayY[i] = cy;
        w.hasWay[i] = 1;
      }
    }
  }
  if (w.hasWay[i]) {
    walkTo(mo, gr, i, w.wayX[i], w.wayY[i], top, false);
    return;
  }
  // Outside the local search budget (or without a detour provider),
  // keep approaching a visible spot. A shorter search may succeed later.
  if (!g && sweep && !gr.lineBlocked(x, y, tx, ty)) {
    walkTo(mo, gr, i, tx, ty, top, true);
    return;
  }
  // A distant member must route to its rank, even if the final
  // destination is in the opposite direction beyond a different passage.
  let f = group?.field;
  // A budgeted search can take longer than the front takes to cross
  // a cell. Follow its result until a direct or local route opens up,
  // or until we reach the old waypoint and need a new one.
  if (regroup && route && !route.dead && !gr.stale?.(route) && route.cell !== cell
    && (route.pending || flowDirection(route, cell) !== DIR_NONE)) {
    f = route;
    w.regroup[i] = route;
  } else if (g) {
    // Share a route to the front while it leads round the same obstacle.
    // Let the normal search budget fill these fields, even for distant units.
    const shared = !gr.lineBlocked(g.x, g.y, tx, ty) && gr.lineBlocked(x, y, g.x, g.y);
    const target = shared ? gr.cellAt(g.x, g.y) : gr.cellAt(tx, ty);
    const search = w.assemblySearch[g.id];
    if (search?.pending && !search.dead && search.cell !== target) {
      drive(mo, gr, i, 0, 0);
      return;
    }
    f = gr.field(target);
    w.assemblySearch[g.id] = f.pending ? f : undefined;
    if (regroup && f.pending) w.regroup[i] = f;
  }
  const dir = f && !(g && f.pending) ? flowDirection(f, cell) : DIR_NONE;
  if (dir !== DIR_NONE && dir !== DIR_HERE) {
    const c = cell + DIRX[dir] + DIRY[dir] * gr.w;
    walkTo(mo, gr, i, (c % gr.w + 0.5) * T, (((c / gr.w) | 0) + 0.5) * T, top, false);
  } else drive(mo, gr, i, 0, 0);
}

/**
 * Overlapping units move apart, into `pushX`, `pushY`. Units are ranked by how firmly they stand: on their spot most,
 * then on their place in a column, then any other. A unit gives way to nobody less firm than itself, by the whole
 * overlap to anyone firmer, and to an equal by its share (the smaller unit more); a unit on its spot gives way to
 * nobody. Where several overlaps add up, the push is no longer than the deepest of them, so nobody is thrown past the
 * gap. Walking friends can cross by giving way sideways. Files taking a gate together can also give way along
 * their path to keep space between ranks. Whatever it does, a unit moves
 * apart no faster than `push` of its full speed. Pairs the game calls solid push in full.
 */
export function separate(mo: Motion, dt: number): void {
  const contact = { gap: 0, x: 0, y: 0 };
  const w = mo.work, { x, y, radius } = mo, { firm, wantX, wantY, pushX, pushY } = w, C = mo.options.contacts;
  for (let i = 0; i < mo.n; i++) {
    pushX[i] = pushY[i] = 0;
    if (!mo.alive[i]) continue;
    if (firm[i] === 2 && !C) {
      w.easeX[i] = w.easeY[i] = w.filePush[i] = 0;
      continue;
    }
    const ri = radius[i], r2 = ri * ri;
    const march = mo.marches[mo.marchOf[i]];
    // A bend also shortens ranks. Fade out longitudinal yielding as
    // files gain a body width of slack or the path opens from two cells
    // to three. Leave room to cross at a door close to the goal.
    let compression = 0;
    // Rows folded to the marching width already file one behind another.
    // Their original headcount overstates pressure even when they part
    // around a tree. Apply file pressure only to unfolded ranks.
    const unfolded = march && march.width >= march.wide;
    if (unfolded && !march.gather && ri > 0) {
      const r = mo.row[i], half = march.mHalf[march.rowStart[r] + mo.col[i]];
      const room = 2 * half / mo.options.grounds(mo.layer[i]).cellSize;
      const runOut = march.pDone ? (march.narrowB - march.width) / march.rowD[r] : 1;
      compression = march.split ? 1 : Math.max(0, Math.min(1, march.rowN[r] - half / ri, 3 - room, runOut));
    }
    let streamX = 0, streamY = 0;
    let px = 0, py = 0, deepest = 0, hx = 0, hy = 0, hard = 0;
    w.buckets.forEachNear(x[i], y[i], ri + w.reach, j => {
      if (j === i) return;
      const rr = ri + radius[j];
      let ox = x[i] - x[j], oy = y[i] - y[j], d2 = ox * ox + oy * oy;
      if (d2 >= rr * rr) return;
      if (C?.body) {
        // Evaluate ties in one canonical order even at coincident pivots.
        const sign = i < j ? 1 : -1;
        bodyContact(C.body(Math.min(i, j)), C.body(Math.max(i, j)), sign * ox, sign * oy, 'separate', contact);
        if (contact.gap >= 0) return;
        ox = sign * contact.x;
        oy = sign * contact.y;
        d2 = 1;
      }
      const solid = C?.solid ? C.solid(i, j) : false;
      let share = firm[i] > firm[j] || firm[i] === 2 ? 0 : firm[i] < firm[j] ? 1 : (radius[j] * radius[j]) / (r2 + radius[j] * radius[j]);
      if (C?.yield) share = C.yield(i, j, share);
      if (!(share > 0)) return;
      if (d2 === 0) {
        // Exactly on top of each other: apart in a direction fixed by the indices
        const a = i < j ? i : j, sg = i < j ? 1 : -1;
        ox = sg * (((a % 7) - 3) * 0.1 || 0.1);
        oy = sg * ((a % 5) - 2) * 0.1;
        d2 = ox * ox + oy * oy;
      }
      const dd = Math.sqrt(d2), ov = (C?.body ? -contact.gap : rr - dd) * share;
      if (solid) {
        hx += (ox / dd) * ov;
        hy += (oy / dd) * ov;
        if (ov > hard) hard = ov;
      } else {
        const dx = (ox / dd) * ov, dy = (oy / dd) * ov;
        // A follower in a compressed file cannot make room sideways.
        // Keep only this pair's forward push, even in a crossing crowd.
        if (compression && mo.marchOf[i] === mo.marchOf[j] && wantX[i] * wantX[j] + wantY[i] * wantY[j] > 0) {
          streamX += dx;
          streamY += dy;
        }
        px += dx;
        py += dy;
        if (ov > deepest) deepest = ov;
      }
    });
    const yieldWeight = streamX !== 0 || streamY !== 0 ? compression : 0;
    const wl = dmath.hypot(wantX[i], wantY[i]);
    const walking = wl > 0 && mo.state[i] !== MOVE_IDLE && mo.state[i] !== MOVE_HOME;
    // Resolve the lateral push and the full file push independently.
    // Crossing traffic must never cancel the follower's forward push
    // before its limit is applied, even when the raw forces sum to zero.
    let fx = px, fy = py;
    const l = dmath.hypot(px, py);
    if (l > 0) {
      const k = (Math.min(l, deepest) / l) * RELAX;
      px *= k;
      py *= k;
      if (walking) {
        const on = (px * wantX[i] + py * wantY[i]) / (wl * wl);
        px -= on * wantX[i];
        py -= on * wantY[i];
      }
    }
    if (yieldWeight > 0 && walking) {
      w.filePush[i] = 1;
      const on = ((fx - streamX) * wantX[i] + (fy - streamY) * wantY[i]) / (wl * wl);
      fx -= on * wantX[i];
      fy -= on * wantY[i];
      const length = dmath.hypot(fx, fy);
      const k = length > deepest ? deepest / length : 1;
      px = (1 - yieldWeight) * px + yieldWeight * (fx * k);
      py = (1 - yieldWeight) * py + yieldWeight * (fy * k);
    }
    const push = dmath.hypot(px, py), most = mo.moves.push * mo.speed[i] * mo.speedFactor[i] * dt;
    if (push > most) {
      px *= most / push;
      py *= most / push;
    }
    const hl = dmath.hypot(hx, hy);
    if (hl > hard) {
      hx *= hard / hl;
      hy *= hard / hl;
    }
    // Eased in over many steps: pushes that pull a unit to and fro between its neighbours cancel out, and it does
    // not shake. Once it overlaps nobody the push is over at once, or it would carry the unit on past the gap
    if (deepest > 0) {
      // In a file, ease sooner than the steering response so the next
      // rank can yield before its place catches the rank ahead.
      const ease = PUSH_EASE + yieldWeight * (dt / (dt + mo.rules.leadTime / 8) - PUSH_EASE);
      w.easeX[i] += (px - w.easeX[i]) * ease;
      w.easeY[i] += (py - w.easeY[i]) * ease;
    } else w.easeX[i] = w.easeY[i] = w.filePush[i] = 0;
    let ex = w.easeX[i], ey = w.easeY[i];
    // A unit gathering or walking to its spot may pass through the
    // previous file. Keep old pushes from opposing its new direction.
    const gathering = march?.gather && (unfolded || w.filePush[i]);
    if (wl > 0 && (ex || ey) && (mo.state[i] === MOVE_WALK || gathering)) {
      const on = (ex * wantX[i] + ey * wantY[i]) / (wl * wl);
      ex -= on * wantX[i];
      ey -= on * wantY[i];
      if (gathering) {
        w.easeX[i] = ex;
        w.easeY[i] = ey;
        // A lateral remainder can oppose the next turn. Keep the
        // flag until the entire contact or eased push is gone.
        if (!ex && !ey) w.filePush[i] = 0;
      }
    }
    pushX[i] = ex + hx;
    pushY[i] = ey + hy;
  }
}

/** The share of an overlap one step undoes, and the share of the push between friendly units taken up each step. */
const RELAX = 0.5, PUSH_EASE = 0.02;

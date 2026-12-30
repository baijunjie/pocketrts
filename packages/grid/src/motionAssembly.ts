/** Assign people to stationary ranks before the column steps off. */
import { dmath } from '@pocketrts/determinism';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { flowDirection } from './flowfield.js';
import type { Formation } from './formation.js';
import { anchor, createMarch, gatherOffset, type occupiedTrail } from './march.js';
import { sweepBlocked } from './marchFollow.js';
import { bodyClear, fullSpeed } from './motionWalk.js';
import { leadsOn, occupies, type Passage } from './motionPassage.js';
import type { March, MarchGround } from './marchTypes.js';
import type { Motion, MoveGroup } from './motion.js';

/** Least-squares rotation taking the members onto their assigned places, about their respective centres. */
export function measureTurn(mo: Motion, g: March, units: ArrayLike<number>) {
  let cx = 0, cy = 0, tx = 0, ty = 0;
  const n = units.length;
  for (let k = 0; k < n; k++) {
    const i = units[k], j = g.rowStart[mo.row[i]] + mo.col[i];
    cx += mo.x[i]; cy += mo.y[i];
    tx += g.mX[j]; ty += g.mY[j];
  }
  cx /= n; cy /= n; tx /= n; ty /= n;
  let front = 0, dot = 0, cross = 0, radius2 = 0, spacing = 0;
  for (let k = 0; k < n; k++) {
    const i = units[k], j = g.rowStart[mo.row[i]] + mo.col[i];
    const x = mo.x[i] - cx, y = mo.y[i] - cy, a = g.mX[j] - tx, b = g.mY[j] - ty;
    if (!mo.row[i]) front += x * g.hx + y * g.hy;
    dot += x * a + y * b;
    cross += x * b - y * a;
    radius2 += x * x + y * y;
    spacing += g.rowSp[mo.row[i]];
  }
  const angle = dot || cross ? dmath.atan2(cross, dot) : 0;
  // The ranks can steer into a small correction within one file of their current places.
  const travel = 2 * Math.abs(dmath.sin(angle / 2)) * Math.sqrt(radius2 / n);
  return { cx, cy, tx, ty, angle, travel, spacing: spacing / n, reversed: front < -spacing / n };
}

/**
 * Minimum total squared walking distance for a block of interchangeable
 * people. Each augmenting path can displace earlier choices, so a late
 * member need not walk across the formation to the last unclaimed seat.
 * Row and column zero are the temporary unmatched pair.
 */
function match(people: number[], places: number[], cost: (p: number, q: number) => number, to: Int32Array): void {
  const n = people.length, stride = n + 1;
  const costs = new Float64Array(stride * stride);
  for (let i = 1; i <= n; i++) for (let j = 1; j <= n; j++) costs[i * stride + j] = cost(people[i - 1], places[j - 1]);
  const u = new Float64Array(stride), v = new Float64Array(stride), best = new Float64Array(stride);
  const owner = new Int32Array(stride), from = new Int32Array(stride), seen = new Uint8Array(stride);
  for (let i = 1; i <= n; i++) {
    owner[0] = i;
    let j = 0;
    seen.fill(0);
    best.fill(Infinity);
    do {
      seen[j] = 1;
      const row = owner[j];
      let delta = Infinity, next = 0;
      for (let k = 1; k <= n; k++) {
        if (seen[k]) continue;
        const d = costs[row * stride + k] - u[row] - v[k];
        if (d < best[k]) {
          best[k] = d;
          from[k] = j;
        }
        if (best[k] < delta) {
          delta = best[k];
          next = k;
        }
      }
      for (let k = 0; k <= n; k++) {
        if (seen[k]) {
          u[owner[k]] += delta;
          v[k] -= delta;
        } else best[k] -= delta;
      }
      j = next;
    } while (owner[j]);
    do {
      owner[j] = owner[from[j]];
      j = from[j];
    } while (j);
  }
  for (let j = 1; j <= n; j++) to[people[owner[j] - 1]] = places[j - 1];
}

/** Split unusually large classes spatially to bound the cubic assignment work. */
const MATCH_LIMIT = 128;

export function assignRanks(mo: Motion, G: MoveGroup, g: March, direct?: MarchGround, reform = false): void {
  const units = G.units, byType = new Map<string, number[]>();
  const seats = Int32Array.from(units, i => g.rowStart[mo.row[i]] + mo.col[i]);
  for (let k = 0; k < units.length; k++) {
    const i = units[k], key = [mo.rank[i], mo.kind[i], mo.radius[i], mo.speed[i] * mo.speedFactor[i]].join('/');
    const bucket = byType.get(key);
    if (bucket) bucket.push(k);
    else byType.set(key, [k]);
  }
  const to = new Int32Array(units.length);
  function pair(people: number[], places: number[]): void {
    if (people.length === 1) {
      to[people[0]] = places[0];
      return;
    }
    if (reform && people.length <= MATCH_LIMIT) {
      match(people, places, (p, q) => {
        const i = units[p], j = seats[q], x = mo.x[i], y = mo.y[i], tx = g.mX[j], ty = g.mY[j];
        const dx = tx - x, dy = ty - y;
        const blocked = direct && direct.lineBlocked(x, y, tx, ty);
        return dx * dx + dy * dy + (blocked ? g.wide * g.wide + g.depth * g.depth : 0);
      }, to);
      return;
    }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const k of places) {
      const x = g.mX[seats[k]], y = g.mY[seats[k]];
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    const across = y1 - y0 > x1 - x0;
    const x = across ? mo.y : mo.x, y = across ? mo.x : mo.y;
    const a = across ? g.mY : g.mX, b = across ? g.mX : g.mY;
    people.sort((p, q) => x[units[p]] - x[units[q]] || y[units[p]] - y[units[q]] || units[p] - units[q]);
    places.sort((p, q) => a[seats[p]] - a[seats[q]] || b[seats[p]] - b[seats[q]] || seats[p] - seats[q]);
    const mid = people.length >> 1;
    pair(people.slice(0, mid), places.slice(0, mid));
    pair(people.slice(mid), places.slice(mid));
  }
  for (const members of byType.values()) pair(members, members.slice());
  // Improve the pairing locally. Swapping two destinations saves squared
  // distance precisely when their displacement vectors have a negative dot.
  if (!reform) for (const members of byType.values()) {
    for (let pass = 0; pass < 3; pass++) {
      let changed = false;
      for (let a = 0; a < members.length; a++) {
        const p = members[a], i = units[p];
        for (let b = a + 1; b < Math.min(a + 32, members.length); b++) {
          const q = members[b], j = units[q], u = seats[to[p]], v = seats[to[q]];
          if ((mo.x[i] - mo.x[j]) * (g.mX[u] - g.mX[v]) + (mo.y[i] - mo.y[j]) * (g.mY[u] - g.mY[v]) < 0) {
            const k = to[p];
            to[p] = to[q]; to[q] = k;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
  }
  // A local adjustment was accepted only because every approach was
  // clear. Keep the original assignment if a swap would need a detour.
  if (direct && !reform) {
    for (let k = 0; k < units.length; k++) {
      const i = units[k], j = seats[to[k]];
      if (direct.lineBlocked(mo.x[i], mo.y[i], g.mX[j], g.mY[j])) return;
    }
  }
  const rawX = G.rawX.slice(), rawY = G.rawY.slice();
  const fwd = Float32Array.from(units, i => mo.fwd[i]), lat = Float32Array.from(units, i => mo.lat[i]);
  for (let k = 0; k < units.length; k++) {
    const i = units[k], j = to[k], slot = seats[j];
    mo.row[i] = g.mRank[slot];
    mo.col[i] = slot - g.rowStart[mo.row[i]];
    mo.fwd[i] = fwd[j]; mo.lat[i] = lat[j];
    G.rawX[k] = rawX[j]; G.rawY[k] = rawY[j];
  }
}

/**
 * On opposite legs of a bend, the centre of mass can lie inside a wall.
 * Measure the occupied length on the route to the new order instead.
 * Each file asks for a rear position one file-to-rear distance behind it.
 * The first time their reachable intervals intersect gives the earliest
 * common departure in this one-dimensional model.
 */
export function gatherAlongRoute(mo: Motion, gr: MarchGround, g: March, units: Int32Array, formation: Formation): boolean {
  const T = gr.cellSize;
  const outsideMap = (plan: March, j: number) => plan.mCx[j] < 0 || plan.mCy[j] < 0
    || plan.mCx[j] >= gr.w * T || plan.mCy[j] >= gr.h * T;
  let overflow = 0, obstructed = false;
  for (const i of units) {
    const j = g.rowStart[mo.row[i]] + mo.col[i];
    if (outsideMap(g, j)) overflow++;
    if (gr.standable(g.mX[j], g.mY[j]) && gr.lineBlocked(mo.x[i], mo.y[i], g.mX[j], g.mY[j])) obstructed = true;
  }
  if (!obstructed && !overflow) return false;
  const field = gr.field(g.destCell);
  if (field.pending) gr.finish(field);
  const lengths = new Map<number, number>();
  const chain: number[] = [];
  function remaining(cell: number): number {
    chain.length = 0;
    while (!lengths.has(cell)) {
      if (cell < 0 || cell >= gr.w * gr.h) return Infinity;
      const dir = flowDirection(field, cell);
      if (dir === DIR_HERE) break;
      if (dir === DIR_NONE || chain.length >= gr.w * gr.h) return Infinity;
      chain.push(cell);
      cell += DIRX[dir] + DIRY[dir] * gr.w;
    }
    let d = lengths.get(cell) ?? 0;
    for (let k = chain.length - 1; k >= 0; k--) {
      const c = chain[k];
      d += flowDirection(field, c) & 1 ? Math.SQRT2 * T : T;
      lengths.set(c, d);
    }
    return d;
  }

  const target = new Float64Array(units.length), speed = new Float64Array(units.length);
  // A file temporarily in mud can be slower than the artillery. Its
  // delay matters, but the whole rank setting the march pace still has
  // to exchange ends. Check how far that rank would be displaced too.
  const slowRanks = new Set<number>();
  let high = 0, furthest = 0, start = -1, slow = Infinity;
  for (let k = 0; k < units.length; k++) {
    const i = units[k], j = g.rowStart[mo.row[i]] + mo.col[i];
    const cell = gr.cellAt(mo.x[i], mo.y[i]), d = remaining(cell), v = fullSpeed(mo, gr, i);
    if (!Number.isFinite(d) || !(v > 0)) return false;
    if (d > furthest) {
      start = cell;
      furthest = d;
    }
    target[k] = d + g.rear - g.mB[j];
    speed[k] = v;
    slow = Math.min(slow, v);
    if (formation.speed[k] === g.speed) slowRanks.add(mo.rank[i]);
    high = Math.max(high, target[k] / v);
  }
  if (start < 0) return false;
  let low = 0, rear = furthest;
  for (let pass = 0; pass < 20; pass++) {
    const t = (high + low) / 2;
    let lo = 0, hi = furthest;
    for (let k = 0; k < units.length; k++) {
      lo = Math.max(lo, target[k] - speed[k] * t);
      hi = Math.min(hi, target[k] + speed[k] * t);
    }
    if (lo > hi) low = t;
    else {
      high = t;
      rear = hi;
    }
  }
  while (remaining(start) > rear + T / 2) {
    const dir = flowDirection(field, start);
    if (dir >= DIR_HERE) break;
    start += DIRX[dir] + DIRY[dir] * gr.w;
  }
  const x = (start % gr.w + 0.5) * T, y = (Math.floor(start / gr.w) + 0.5) * T;
  // Take up the space needed by files merging at a bend. Extending
  // the rear tangent instead could put the last files across a wall.
  const trial = createMarch([], gr, mo.rules, { layer: g.layer, x, y, destX: g.destX, destY: g.destY,
    destCell: g.destCell, hold: g.hold, fx: g.fx, fy: g.fy, formation });
  let on = 0;
  for (let pass = 0; pass < 3; pass++) {
    if (pass) on += trial.rear - trial.odo;
    anchor(gr, trial, mo.rules, x, y, false, g.rows - 1, on);
    if ((trial.pDone && trial.lead <= 0) || trial.rear <= trial.odo + mo.rules.trailStep) break;
  }
  // Check the actual ranks after folding. A projected distance along
  // the shared route only constrains walks blocked by an intervening wall.
  function ready(plan: March) {
    let last = 0, slowWalk = 0, displacement = 0, outside = 0;
    for (let k = 0; k < units.length; k++) {
      const i = units[k], j = plan.rowStart[mo.row[i]] + mo.col[i];
      const ax = mo.x[i], ay = mo.y[i], bx = plan.mX[j], by = plan.mY[j];
      let length = dmath.hypot(ax - bx, ay - by);
      if (slowRanks.has(mo.rank[i])) displacement += length;
      if (gr.standable(bx, by) && gr.lineBlocked(ax, ay, bx, by)) {
        length = Math.max(length, Math.abs(remaining(gr.cellAt(ax, ay)) - remaining(gr.cellAt(bx, by))));
      }
      if (outsideMap(plan, j)) outside++;
      if (speed[k] === slow) slowWalk += length;
      last = Math.max(last, length / speed[k]);
    }
    return { last, slowWalk, displacement, outside };
  }
  // Prefer a layout on the map. Otherwise a new route must improve
  // departure without sending the slow rank on a longer walk.
  const next = ready(trial);
  if (next.outside > overflow) return false;
  if (next.outside === overflow) {
    const current = ready(g);
    if (next.last >= current.last || next.slowWalk > current.slowWalk || next.displacement > current.displacement) return false;
  }
  anchor(gr, g, mo.rules, x, y, false, g.rows - 1, on);
  return true;
}

/**
 * Give the slower files a shorter walk, up to the point where a faster
 * file would delay departure. Use the actual assignment after exchanges,
 * including the speeds on the ground the members are standing on.
 */
export function balanceRanks(mo: Motion, gr: MarchGround, g: March, units: Int32Array, origin: { x: number; y: number }) {
  const n = units.length, qx = new Float64Array(n), qy = new Float64Array(n), speed = new Float64Array(n);
  let slow = Infinity, fast = 0, last = 0;
  for (let k = 0; k < n; k++) {
    const i = units[k], j = g.rowStart[mo.row[i]] + mo.col[i];
    const v = fullSpeed(mo, gr, i);
    if (v <= 0 || gr.lineBlocked(mo.x[i], mo.y[i], g.mX[j], g.mY[j])) return;
    slow = Math.min(slow, v);
    fast = Math.max(fast, v);
    speed[k] = v;
    qx[k] = mo.x[i] - g.mX[j];
    qy[k] = mo.y[i] - g.mY[j];
    last = Math.max(last, dmath.hypot(qx[k], qy[k]) / v);
  }
  if (slow === fast) return;
  let slowWalk = 0;
  for (let k = 0; k < n; k++) if (speed[k] === slow) slowWalk += dmath.hypot(qx[k], qy[k]);
  let [dx, dy] = gatherOffset(qx, qy, speed);
  // Do not pull a width-limited column out of its lane to save time
  // on a turn. It can still adjust along the route.
  if (g.width < g.wide && Math.abs(dx * g.hy - dy * g.hx) > g.width / 2) {
    const along = dx * g.hx + dy * g.hy;
    dx = g.hx * along;
    dy = g.hy * along;
  }
  // The route can turn when its origin moves. Check the actual new
  // layout and shorten the shift if it would take someone through a wall.
  let tried = false;
  for (let share = 1; share >= 0.125; share /= 2) {
    if (dmath.hypot(dx, dy) * share < mo.rules.scale) break;
    const x = origin.x + dx * share, y = origin.y + dy * share;
    if (gr.lineBlocked(origin.x, origin.y, x, y)) continue;
    anchor(gr, g, mo.rules, x, y, false);
    tried = true;
    let ready = 0, walk = 0;
    for (let k = 0; k < n; k++) {
      const i = units[k], j = g.rowStart[mo.row[i]] + mo.col[i], tx = g.mX[j], ty = g.mY[j];
      if (!bodyClear(gr, tx, ty, mo.radius[i]) || sweepBlocked(gr, mo.x[i], mo.y[i], tx, ty, mo.radius[i])) {
        ready = Infinity;
        break;
      }
      const d = dmath.hypot(mo.x[i] - tx, mo.y[i] - ty);
      if (speed[k] === slow) walk += d;
      ready = Math.max(ready, d / speed[k]);
    }
    if (ready < last && walk < slowWalk) return { x: dx * share, y: dy * share };
  }
  if (tried) anchor(gr, g, mo.rules, origin.x, origin.y, false);
}

/**
 * The travelling ranks describe where the files will be when there is
 * room. Keep a separate stationary arrangement for a change of shape.
 * A member already in a street holds its file. A place beyond a wall,
 * or back through a mouth just cleared, waits until the ranks catch up.
 */
export function reformRanks(mo: Motion, gr: MarchGround, G: MoveGroup, g: March, passages: Passage[], trail: ReturnType<typeof occupiedTrail>): void {
  const n = g.rowStart[g.rows];
  const field = gr.field(g.destCell);
  const moving = { trail, x: g.mX.slice(0, n), y: g.mY.slice(0, n) };
  for (const i of G.units) {
    const j = g.rowStart[mo.row[i]] + mo.col[i], x = mo.x[i], y = mo.y[i], r = mo.radius[i];
    const cell = gr.cellAt(x, y);
    let tx = moving.x[j], ty = moving.y[j];
    // In a queue the moving file may still reach behind the original
    // rear. Take the new lateral position and wait for the file to
    // catch up instead of walking back to make space for it.
    const hx = g.mHx[j], hy = g.mHy[j];
    const behind = (x - tx) * hx + (y - ty) * hy;
    const queue = trail.length ? Math.min(g.rear - g.odo, behind) : 0;
    if (queue > r) {
      tx += queue * hx;
      ty += queue * hy;
    }
    const lane = passages.find(p => occupies(gr, p, cell) && leadsOn(gr, p, field, cell));
    const back = passages.find(p => {
      const here = x * p.dx + y * p.dy, there = tx * p.dx + ty * p.dy;
      if (here < p.exit || there >= p.exit) return false;
      const t = (here - p.exit) / (here - there);
      const across = (y + (ty - y) * t) * p.dx - (x + (tx - x) * t) * p.dy;
      return across >= p.left && across < p.right;
    });
    if (!lane && !back && gr.standable(tx, ty) && bodyClear(gr, tx, ty, r)
      && !sweepBlocked(gr, x, y, tx, ty, r)) {
      if (queue > r) {
        mo.work.rejoin[i] = 1;
        g.mX[j] = tx;
        g.mY[j] = ty;
      }
      continue;
    }
    mo.work.passage[i] = lane ?? back;
    mo.work.rejoin[i] = 1;
    g.mX[j] = x;
    g.mY[j] = y;
  }
  mo.work.resume[g.id] = moving;
  mo.work.passages[g.id] = passages;
}

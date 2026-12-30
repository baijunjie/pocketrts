/**
 * Unit motion: giving orders. A group's formation at the goal, the bodies its units stand in and the column each
 * body marches as, turning a column onto a new route, and sending units to walk to their spots on their own.
 */
import { dmath } from '@pocketrts/determinism';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { flowDirection } from './flowfield.js';
import { lineFormation, type Formation, type FormationOptions, type FormationUnit } from './formation.js';
import { fitFormation, type FormationFit } from './formationFit.js';
import { centreRanks, continueMarch, continuesAhead, createMarch, occupiedTrail, reformOnTrail, rerouteMarch, returnTrail } from './march.js';
import { leadsOn, occupiedPassages, occupies } from './motionPassage.js';
import { assignRanks, balanceRanks, gatherAlongRoute, measureTurn, reformRanks } from './motionAssembly.js';
import { approachRange, fileAlignment } from './marchTrail.js';
import type { March, MarchGround, MarchRules } from './marchTypes.js';
import type { Motion, MoveGroup, MoveOrder } from './motion.js';
import { bodyClear, MOVE_HOME, MOVE_IDLE, MOVE_MARCH, MOVE_WALK } from './motionWalk.js';

export function dropFromGroup(mo: Motion, i: number): void {
  const G = mo.groups[mo.group[i]];
  mo.group[i] = -1;
  if (!G) return;
  // (the spots go with their units: `rawX`, `rawY` stay in step with `units`)
  const k = G.units.indexOf(i);
  if (k >= 0) {
    G.units = Int32Array.from([...G.units.subarray(0, k), ...G.units.subarray(k + 1)]);
    G.rawX = Float32Array.from([...G.rawX.subarray(0, k), ...G.rawX.subarray(k + 1)]);
    G.rawY = Float32Array.from([...G.rawY.subarray(0, k), ...G.rawY.subarray(k + 1)]);
  }
  if (!G.units.length) endGroup(mo, G);
}

function endGroup(mo: Motion, G: MoveGroup): void {
  G.alive = false;
  endColumns(mo, G);
}

/** Whether two sets of formation options say the same. */
function sameShape(a: Partial<FormationOptions>, b: Partial<FormationOptions>): boolean {
  return a === b || (a.gap === b.gap && a.minWidth === b.minWidth && a.aspect === b.aspect && a.taper === b.taper);
}

/** Whether a march is on its way: alive, and not arrived unless it is winding up. */
export const live = (g: March | null): g is March => !!g && g.alive && (!g.arrived || g.tail);

/**
 * The bodies of units among `units`: two units no further apart than `MotionRules.near` with a clear line between
 * them are of one body, and so is everybody joined to them by such neighbours. Returns each unit's body, numbered
 * in the order of their first units, and how many there are.
 */
function bodies(mo: Motion, gr: MarchGround, units: ArrayLike<number>): { of: Int32Array; count: number } {
  const n = units.length, near = mo.moves.near, { x, y } = mo;
  const root = Int32Array.from({ length: n }, (_, k) => k);
  const find = (k: number): number => {
    while (root[k] !== k) k = root[k] = root[root[k]];
    return k;
  };
  // Along x, so that only units within `near` of each other that way are compared
  const by = Array.from({ length: n }, (_, k) => k).sort((p, q) => x[units[p]] - x[units[q]] || p - q);
  for (let a = 0; a < n; a++) {
    const i = units[by[a]];
    for (let b = a + 1; b < n; b++) {
      const j = units[by[b]], dx = x[j] - x[i], dy = y[j] - y[i];
      if (dx > near) break;
      if (dx * dx + dy * dy > near * near) continue;
      const p = find(by[a]), q = find(by[b]);
      if (p === q || gr.lineBlocked(x[i], y[i], x[j], y[j])) continue;
      // (the lower index stays the root: a body is numbered by its first unit)
      if (p < q) root[q] = p;
      else root[p] = q;
    }
  }
  const of = new Int32Array(n).fill(-1);
  let count = 0;
  for (let k = 0; k < n; k++) {
    const r = find(k);
    if (of[r] < 0) of[r] = count++;
    of[k] = of[r];
  }
  return { of, count };
}

/**
 * The part of formation `f` that the members `ks` (indices into its members, ascending) hold, as a formation of its
 * own for their column: the ranks they stand in, each with their places in it, about the middle of their part.
 * `fwd`, `lat` are that middle's offsets in `f`, along the facing and across it.
 */
function partOf(mo: Motion, f: Formation, units: ArrayLike<number>, ks: readonly number[]): { f: Formation; fwd: number; lat: number } {
  const n = ks.length, rowOf = new Int32Array(f.rowN.length).fill(-1), rows: number[][] = [], from: number[] = [];
  for (let r = 0; r < f.rowN.length; r++) {
    for (const k of ks) {
      if (f.row[k] !== r) continue;
      if (rowOf[r] < 0) {
        rowOf[r] = rows.length;
        rows.push([]);
        from.push(r);
      }
      rows[rowOf[r]].push(k);
    }
  }
  const last = from.length - 1, front = f.rowFa[from[0]] + f.rowD[from[0]] / 2, rear = f.rowFa[from[last]] - f.rowD[from[last]] / 2;
  let lo = Infinity, hi = -Infinity;
  for (const k of ks) {
    if (f.fl[k] < lo) lo = f.fl[k];
    if (f.fl[k] > hi) hi = f.fl[k];
  }
  const fwd = (front + rear) / 2, lat = (lo + hi) / 2, at = new Int32Array(f.row.length);
  const out: Formation = {
    sx: new Float32Array(n), sy: new Float32Array(n), fa: new Float32Array(n), fl: new Float32Array(n), row: new Int16Array(n), col: new Int16Array(n),
    kind: new Int32Array(n), speed: new Float64Array(n), rowClass: [], rowW: [], rowD: [], rowN: [], rowFa: [], rowRad: [], rowRun: [],
    radius: 0, width: 0, depth: front - rear,
  };
  ks.forEach((k, j) => (at[k] = j));
  for (let r = 0; r <= last; r++) {
    const R = from[r], row = rows[r].sort((p, q) => f.col[p] - f.col[q]);
    let rad = 0, run = Infinity;
    row.forEach((k, c) => {
      const j = at[k], i = units[k];
      out.sx[j] = f.sx[k];
      out.sy[j] = f.sy[k];
      out.fa[j] = f.fa[k] - fwd;
      out.fl[j] = f.fl[k] - lat;
      out.row[j] = r;
      out.col[j] = c;
      out.kind[j] = f.kind[k];
      out.speed[j] = f.speed[k];
      if (mo.radius[i] > rad) rad = mo.radius[i];
      if (f.speed[k] < run) run = f.speed[k];
    });
    // (its members' share of the rank's width: the rank's mean spacing each)
    const w = (f.rowW[R] / f.rowN[R]) * row.length;
    out.rowClass.push(f.rowClass[R]);
    out.rowW.push(w);
    out.rowD.push(f.rowD[R]);
    out.rowN.push(row.length);
    out.rowFa.push(f.rowFa[R] - fwd);
    out.rowRad.push(rad);
    out.rowRun.push(run);
    if (w > out.width) out.width = w;
  }
  out.radius = dmath.hypot(out.width, out.depth) / 2;
  return { f: out, fwd, lat };
}

/**
 * The direction a group standing about (mx, my) arrives in at the goal (gx, gy), cell c: that of the last stretch of
 * its route to the goal itself: the stretch of the shortest way from which the goal is in plain sight, and at least
 * the final turn range at the allowed frontage. With the goal in plain sight of the group that is the straight
 * line from where it stands. Null where there is no way, and where that stretch is shorter than a cell.
 */
function arrivalHeading(gr: MarchGround, M: MarchRules, mx: number, my: number, gx: number, gy: number, c: number): [number, number] | null {
  const T = gr.cellSize, straight: [number, number] | null = dmath.hypot(gx - mx, gy - my) > T ? [gx - mx, gy - my] : null;
  // (in plain sight of the group itself: the whole way is that stretch)
  if (!gr.lineBlocked(mx, my, gx, gy)) return straight;
  const f = gr.field(c);
  if (f.pending) gr.finish(f);
  let q = gr.cellAt(mx, my);
  if (gr.blocked(q)) q = gr.nearestFree(q, 12);
  if (q < 0) return null;
  // (the cells of the way, from the group to the goal)
  const way: number[] = [];
  for (let k = 0; k < gr.w * gr.h; k++) {
    way.push(q);
    const dir = flowDirection(f, q);
    if (dir === DIR_NONE || dir === DIR_HERE) break;
    q += DIRX[dir] + DIRY[dir] * gr.w;
  }
  if (way[way.length - 1] !== c) return null;
  const approach = approachRange(M, M.widthMax);
  let len = 0, k = way.length - 1;
  while (k > 0 && len < approach) {
    const a = way[k], b = way[k - 1];
    len += a % gr.w !== b % gr.w && ((a / gr.w) | 0) !== ((b / gr.w) | 0) ? T * Math.SQRT2 : T;
    k--;
  }
  // (further back while the goal is in plain sight from there: with the goal in plain sight of the group itself, the
  // straight line from the group)
  while (k > 0) {
    const b = way[k - 1];
    if (gr.lineBlocked(((b % gr.w) + 0.5) * T, (((b / gr.w) | 0) + 0.5) * T, gx, gy)) break;
    k--;
  }
  if (k === 0) return straight;
  const px = ((way[k] % gr.w) + 0.5) * T, py = (((way[k] / gr.w) | 0) + 0.5) * T;
  return dmath.hypot(gx - px, gy - py) > T ? [gx - px, gy - py] : null;
}

/** Fit the formation's rank-class centres to the actual ones. Within
 * a class the caller's selection order carries no facing information. */
function standingHeading(f: Formation, members: FormationUnit[], at: { x: number; y: number }[],
  mx: number, my: number, dx: number, dy: number, shift: boolean): [number, number] {
  const ranks = new Map<number, { x: number; y: number; a: number; b: number; n: number }>();
  for (let k = 0; k < members.length; k++) {
    const row = members[k].row;
    let r = ranks.get(row);
    if (!r) ranks.set(row, r = { x: 0, y: 0, a: 0, b: 0, n: 0 });
    r.x += at[k].x - mx;
    r.y += at[k].y - my;
    r.a += f.fa[k];
    r.b += f.fl[k];
    r.n++;
  }
  let dot = 0, cross = 0;
  for (const r of ranks.values()) {
    dot += (r.a * r.x + r.b * r.y) / r.n;
    cross += (r.a * r.y - r.b * r.x) / r.n;
  }
  if (ranks.size > 1 && (dot || cross)) return [dot, cross];
  if (shift) {
    // One class has no front/back landmarks. Match the principal axes
    // of the standing ranks and the template, independent of selection order.
    const r = ranks.values().next().value!;
    let xx = 0, xy = 0, aa = 0, ab = 0;
    for (let k = 0; k < members.length; k++) {
      const x = at[k].x - mx, y = at[k].y - my;
      const a = f.fa[k] - r.a / r.n, b = f.fl[k] - r.b / r.n;
      xx += x * x - y * y; xy += 2 * x * y;
      aa += a * a - b * b; ab += 2 * a * b;
    }
    if ((xx || xy) && (aa || ab)) {
      const angle = dmath.atan2(xy * aa - xx * ab, xx * aa + xy * ab) / 2;
      return [dmath.cos(angle), dmath.sin(angle)];
    }
  }
  return [dx, dy];
}

function destinationSpots(f: Formation, gx: number, gy: number, fx: number, fy: number, side: number): void {
  for (let k = 0; k < f.row.length; k++) {
    f.sx[k] = gx + fx * f.fa[k] - fy * side * f.fl[k];
    f.sy[k] = gy + fy * f.fa[k] + fx * side * f.fl[k];
  }
}

/** Translate the spots on the same open ground as the front deploys.
 * Measure from the original end of the trail so successive corrections
 * cannot drag the column across the map. */
function adjustDestination(mo: Motion, gr: MarchGround, group: MoveGroup, g: March, gx: number, gy: number, cell: number): boolean {
  if (g.gather || !g.pDone || g.lead > g.depth / 2
    || dmath.hypot(gx - g.px, gy - g.py) > Math.min(g.width, g.depth) / 2
    || gr.lineBlocked(g.px, g.py, gx, gy)) return false;
  const field = gr.field(cell), dx = gx - group.destX, dy = gy - group.destY;
  const changed = cell !== group.destCell;
  const goal = { destX: gx, destY: gy, destCell: cell, field };
  Object.assign(group, goal);
  Object.assign(g, goal);
  for (let k = 0; k < group.units.length; k++) {
    const i = group.units[k];
    group.rawX[k] += dx;
    group.rawY[k] += dy;
    mo.spotX[i] = group.rawX[k];
    mo.spotY[i] = group.rawY[k];
    if (mo.marchOf[i] < 0) {
      walk(mo, i);
      mo.work.walkTop[i] = g.speed;
    }
    // Only reconsider the exit for files still between the walls.
    // Those already beyond it must not turn back towards the entrance.
    const p = mo.work.passage[i];
    if (changed && p) {
      const here = gr.cellAt(mo.x[i], mo.y[i]);
      if (occupies(gr, p, here) && !leadsOn(gr, p, field, here)) mo.work.passage[i] = undefined;
    }
    clearDetour(mo, i);
  }
  return true;
}

// An off-map column would alias a different row once converted to a cell index.
function destination(gr: MarchGround, x: number, y: number): [number, number, number] | null {
  const edge = (v: number, size: number) => v < 0 ? 0 : v >= size * gr.cellSize ? (size - 0.5) * gr.cellSize : v;
  x = edge(x, gr.w);
  y = edge(y, gr.h);
  const cell = gr.cellAt(x, y);
  if (gr.standable(x, y)) return [x, y, cell];
  const c = gr.nearestFree(cell, 12);
  return gr.blocked(c) ? null : [(c % gr.w + 0.5) * gr.cellSize, (((c / gr.w) | 0) + 0.5) * gr.cellSize, c];
}

/**
 * Order units to a goal together. They form the formation of `order.shape` there, the rank classes (`rank`) front to
 * back and the unit classes of a rank class (`kind`) side by side, facing `order.fx`, `fy`.
 *
 * With `assembly`, the selection travels as a single column. A scattered selection and one
 * changing formation wait for their places before starting. A short translation keeps the
 * group pace and requires clear approaches. Without it the independent bodies behave as follows:
 * - A goal within the ground the group stands on (nearer to its middle than its furthest unit): every unit walks
 *   straight to its spot.
 * - Otherwise the group marches as a column, formed up round its middle, and sets off at once. With the goal
 *   behind it, the column is laid out behind its front rank instead, which turns round and leads from where it
 *   stands while the others fall in behind it.
 * - Units that do not stand together are taken body by body (`MotionRules.near`): each body of units near each other
 *   marches as a column of its own to its part of the formation, and a unit near nobody walks to its spot alone. A
 *   body whose units stand scattered (`MarchRules.spread`) gathers first: its column is laid out where all of them
 *   can be on their places soonest, the fast ones coming to the slow ones, and stands there until they are; then it
 *   sets off, at the pace of its slowest unit.
 * - A group already marching as one column turns it onto the new route and keeps its ranks and places. Where the
 *   route sets off behind it, its front rank turns round where it is and leads on at once, and the other ranks fall in
 *   behind it in their order, walking through each other: nobody goes ahead of the front rank.
 *
 * Ignores absent and repeated slots. Returns null if none remain or no spot is near the goal. `Motion.spotX`, `spotY` hold the spots
 * of the formation as laid out round the goal (`MoveGroup.rawX`, `rawY`).
 */
export function orderMove(mo: Motion, selection: ArrayLike<number>, order: MoveOrder): MoveGroup | null {
  const selected = new Set<number>();
  for (let k = 0; k < selection.length; k++) if (mo.alive[selection[k]]) selected.add(selection[k]);
  const units = Int32Array.from(selected);
  const n = units.length, layer = order.layer ?? 0, gr = mo.options.grounds(layer), M = mo.rules, hold = order.hold ?? false;
  if (!n) return null;
  const goal = destination(gr, order.x, order.y);
  if (!goal) return null;
  const [gx, gy, c] = goal;
  let mx = 0, my = 0, pace = Infinity;
  for (let k = 0; k < n; k++) {
    const i = units[k];
    mx += mo.x[i];
    my += mo.y[i];
    if (mo.speed[i] * mo.speedFactor[i] < pace) pace = mo.speed[i] * mo.speedFactor[i];
  }
  mx /= n;
  my /= n;
  let reach = 0;
  for (let k = 0; k < n; k++) reach = Math.max(reach, dmath.hypot(mo.x[units[k]] - mx, mo.y[units[k]] - my));
  // The units' own group, when they are all of one group: it keeps its column and its facing
  let old: MoveGroup | null = mo.groups[mo.group[units[0]]] ?? null;
  if (old && (!old.alive || old.units.length !== n)) old = null;
  for (let k = 1; old && k < n; k++) if (mo.group[units[k]] !== old.id) old = null;
  // (a group in several columns, or one still gathering, is ordered afresh)
  const active = old && old.columns.length === 1 && live(old.march) && mo.work.owner[old.march.id] === old.id ? old.march : null;
  const column = active && !active.tail && !active.gather ? active : null;
  // No column for a goal within the ground the group stands on; nor for one behind a column and nearer to its front
  // rank than the group is across: turning the column round would take every unit further than its spot is
  const tl = dmath.hypot(gx - mx, gy - my) || 1, bx = column ? gx - column.x : 0, by = column ? gy - column.y : 0, bl = dmath.hypot(bx, by);
  const together = order.assembly !== undefined && n > 1;
  // During assembly the faster members can already be in place while
  // the rear is still crossing. Do not let that temporary imbalance
  // drag the next assembly point away from the original one.
  const returningHome = active?.gather && mo.work.local[active.id] === 'arrive';
  const standing = together && old?.together && active?.gather && (!mo.work.local[active.id] || returningHome);
  const rallyX = standing ? mo.work.rallyX[active.id] : mx;
  const rallyY = standing ? mo.work.rallyY[active.id] : my;
  const shape = order.shape ?? old?.shape ?? {};
  const changing = !!old && !sameShape(shape, old.shape);
  // A repeat during assembly is still the same order. Rebuilding from a partly
  // turned formation would move the centre again and redistribute the ranks.
  const settled = together && old?.together && old.units.every(i => mo.state[i] === MOVE_HOME);
  if (together && old?.together && !changing && old.layer === layer
    && (settled || (active && old.units.every(i => mo.marchOf[i] === active.id || mo.state[i] === MOVE_HOME || mo.state[i] === MOVE_WALK)))
    && old.hold === hold && order.assembly !== 'gather'
    && old.requestX === (order.fx ?? 0) && old.requestY === (order.fy ?? 0)
    && old.units.every((i, k) => units[k] === i)) {
    const dx = gx - old.destX, dy = gy - old.destY;
    if (!dx && !dy) return old;
    if (active && adjustDestination(mo, gr, old, active, gx, gy, c)) return old;
  }
  // Keep the chosen places on a small correction, but drop their
  // displacement when the player cancels the turn or changes shape.
  let offset = standing && !changing && old?.layer === layer ? mo.work.rallyOffset[active.id] : undefined;
  if (offset && active && !continuesAhead(gr, active, M, gx, gy, c)) offset = undefined;
  // Read the occupied streets before createMarch can recycle the old column.
  const held = together && old?.together && !settled && active && old.layer === layer;
  const moving = held && (!active.gather || mo.work.resume[active.id]);
  const reverse = held && column ? returnTrail(gr, column, M, c) : undefined;
  const streets = moving && !reverse ? occupiedPassages(gr, active, units, mo.x, mo.y, mo.radius) : [];
  // A sharp turn beyond the exit must not pull ranks back through the entrance.
  const exitField = streets.length ? gr.field(c) : null;
  const crossing = !!exitField && !!old && streets.some(p => gx * p.dx + gy * p.dy >= p.exit && old.units.some(i => {
    const cell = gr.cellAt(mo.x[i], mo.y[i]);
    return occupies(gr, p, cell) && leadsOn(gr, p, exitField, cell);
  }));
  // On a longer order the front may already have stopped, or a few
  // members left for their spots. Rebuild on the occupied trail so the
  // files still crossing do not march back to an assembly behind them.
  const reform = !!(held && (changing || mo.work.resume[active.id]
    || (crossing && (active.tail || old?.units.some(i => mo.marchOf[i] !== active.id)))));
  const forward = !reverse && reform && moving && (crossing || continuesAhead(gr, active, M, gx, gy, c));
  // In open ground form around the standing centre. Only a passage
  // or a bend separating members calls for keeping the occupied route.
  const divided = forward && (streets.length > 0 || old?.units.some(i => {
    const x = mo.x[i], y = mo.y[i];
    if (!gr.lineBlocked(x, y, active.x, active.y)) return false;
    // A file grazing the lip of a gate can still see the front from
    // its trailing edge. Only an intervening wall splits the ranks.
    const bx = x - active.hx * mo.radius[i], by = y - active.hy * mo.radius[i];
    return gr.lineBlocked(x, y, bx, by) || gr.lineBlocked(bx, by, active.x, active.y);
  }));
  // Across a barrier the rear already stands on the return side.
  // It can wait for the vanguard there as the column exchanges ends.
  const returning = !!reverse || !!(held && !active.tail && !forward && !crossing && !changing
    && (gx - active.x) * active.hx + (gy - active.y) * active.hy < 0
    && old?.units.some(i => gr.lineBlocked(mo.x[i], mo.y[i], active.x, active.y)));
  // Repeated shape changes must not extend the original trail.
  const trail = reverse?.points ?? (forward && mo.work.resume[active.id]?.trail || (divided ? occupiedTrail(gr, active, M) : []));
  const assembling = order.assembly === 'gather' || changing || !!active?.gather || !!active?.tail;
  const local = tl < reach || (!!column && bl < 2 * reach && bx * column.hx + by * column.hy < M.reverseCos * bl);
  // A local adjustment on clear ground can go straight to the spots. A wall
  // between even one member and the order makes it a march through a passage.
  let near = local;
  if (together && local) {
    near = order.assembly !== 'gather' && (!assembling || !!settled || (!changing && !!(active && mo.work.local[active.id])));
    for (let k = 0; near && k < n; k++) near = !gr.lineBlocked(mo.x[units[k]], mo.y[units[k]], gx, gy);
  }
  const keepFacing = near && (old || together) && !order.fx && !order.fy;
  let fx = order.fx ?? 0, fy = order.fy ?? 0, arrives = false;
  if (!fx && !fy) {
    // A drag sets the facing at arrival. A short shift on the way
    // preserves the direction the ranks are marching in now.
    fx = near && old ? column?.hx ?? old.fx : gx - mx;
    fy = near && old ? column?.hy ?? old.fy : gy - my;
    if (!(near && old)) {
      const way = arrivalHeading(gr, M, mx, my, gx, gy, c);
      if (way) [fx, fy, arrives] = [way[0], way[1], true];
    }
  }
  const fl = dmath.hypot(fx, fy);
  [fx, fy] = fl < 1e-3 ? [0, -1] : [fx / fl, fy / fl];
  // Asked to face back the way it comes in, the group swaps ends at the goal, and every unit keeps the side it
  // marches on: its offset to the side in the column is the opposite of the one in the formation
  // (not with the facing it arrives in, whichever way the straight line to the goal points)
  let side = !arrives && ((gx - mx) * fx + (gy - my) * fy) / tl < M.reverseCos ? -1 : 1;
  let G = old;
  let localFit: FormationFit | undefined;
  // A short turn back can lie inside the old footprint even across a wall. Re-form there
  // instead of sending everyone straight to the new goal. A reused column must still own
  // every member: some may already have stepped out to their old spots.
  const incomplete = !!old && (column ? old.units.some(i => mo.marchOf[i] !== column.id) : old.units.some(i => mo.state[i] === MOVE_WALK));
  const onward = !reverse && G && column && !near && !changing && old?.together === together && old.layer === layer
    && (!together || (!assembling && !incomplete && (!local || crossing) && continueMarch(gr, column, M, gx, gy, c, hold, fx, fy, crossing)));
  // A correction to the same march changes the route to the spots,
  // not the fact that some files are still behind a wall. They must
  // finish the bend before seeking their moving places again.
  for (let k = 0; k < n; k++) {
    mo.work.passage[units[k]] = undefined;
    if (!onward || !together) mo.work.rejoin[units[k]] = 0;
  }
  if (G && column && onward) {
    if (!together && rerouteMarch(gr, column, M, gx, gy, c, hold, fx, fy)) mirror(mo, G, column);
    // The same ranks at the new goal: each unit's offsets in the formation, turned to the new facing (in the order
    // the units were given now, which `units` and the spots follow)
    G.units = Int32Array.from(units);
    for (let k = 0; k < n; k++) {
      const i = units[k];
      G.rawX[k] = gx - fy * side * mo.lat[i] + fx * mo.fwd[i];
      G.rawY[k] = gy + fx * side * mo.lat[i] + fy * mo.fwd[i];
    }
  } else {
    const members = formationMembers(mo, units);
    const at = Array.from(units, i => ({ x: mo.x[i], y: mo.y[i] }));
    // The direction of arrival must never decide which neighbours exchange
    // places at departure. Reuse the local file coordinates on every new bearing.
    const keep = together && old?.together && !changing && !settled;
    let f = keep
      ? lineFormation(members, 0, 0, 1, 0, Array.from(units, i => ({ x: mo.fwd[i], y: mo.lat[i] })), shape)
      : lineFormation(members, gx, gy, fx, fy, together && !old && !assembling ? null : at, shape);
    const formed = together && !assembling && (!old || settled);
    if (formed) {
      // The selection can be in any order. Infer the facing from the ranks
      // already on the ground, including the final facing after a previous march.
      let [hx, hy] = settled ? [old!.fx, old!.fy] : standingHeading(f, members, at, mx, my, near ? fx : gx - mx, near ? fy : gy - my, !!keepFacing);
      // With no previous order, a short click translates the standing
      // ranks. Turning them towards a tiny displacement makes them cross.
      if (keepFacing && !old) {
        const length = dmath.hypot(hx, hy);
        if (length) [fx, fy] = [hx / length, hy / length];
        side = 1;
      }
      // Folded ranks feed new files in their direction of travel.
      if (f.width > M.widthMax && (hx * fx + hy * fy >= 0 || gr.lineBlocked(mx, my, gx, gy))) [hx, hy] = [fx, fy];
      f = lineFormation(members, 0, 0, hx, hy, at, shape);
    }
    if (keep || formed) destinationSpots(f, gx, gy, fx, fy, 1);
    // Seeing the centre through a street is not enough when the ranks
    // would extend into its walls or have to cross one to reach their spots.
    if (near && together) {
      // The centre of a place can be clear with its edge just touching
      // a wall. Try the same local fit as for the destination before
      // sending the whole group round onto a different bearing.
      let clips = false;
      for (let k = 0; near && k < n; k++) {
        const i = units[k], x = f.sx[k], y = f.sy[k];
        near = gr.standable(x, y) && !gr.lineBlocked(mo.x[i], mo.y[i], x, y);
        if (!bodyClear(gr, x, y, mo.radius[i])) clips = true;
      }
      if (near && clips) {
        const fit = fitFormation(f, members, gx, gy, fx, fy, (x, y) => gr.standable(x, y),
          { gap: shape.gap, body: (x, y, r) => bodyClear(gr, x, y, r) });
        for (let k = 0; near && k < n; k++) {
          const i = units[k], x = fit.sx[k], y = fit.sy[k];
          near = Number.isFinite(x) && Number.isFinite(y) && !gr.lineBlocked(mo.x[i], mo.y[i], x, y);
        }
        if (near) localFit = fit;
      }
    }
    if (keepFacing && !near) {
      // The short adjustment did not fit. Face along the actual approach.
      const [dx, dy] = arrivalHeading(gr, M, mx, my, gx, gy, c) ?? [gx - mx, gy - my];
      const length = dmath.hypot(dx, dy);
      if (length) [fx, fy] = [dx / length, dy / length];
      side = 1;
    }
    // Arrival facing changes the destination spots only. Mirroring the
    // marching files here makes neighbours cross twice on a counterorder.
    if (together && !near && (keepFacing || side < 0)) destinationSpots(f, gx, gy, fx, fy, side);
    // Independent bodies can take up a new formation on the move. A single ordered body halts first.
    const going = column && !near && !together ? column.pace : -1;
    if (!G) {
      // The units leave whatever groups they were in
      for (let k = 0; k < n; k++) {
        mo.marchOf[units[k]] = -1;
        dropFromGroup(mo, units[k]);
      }
      G = mo.groups.find(a => !a.alive) ?? null;
      if (!G) mo.groups.push(G = { id: mo.groups.length, columns: [] as March[] } as MoveGroup);
    } else endColumns(mo, G);
    Object.assign(G, { alive: true, units, layer, march: null, columns: [], rawX: f.sx, rawY: f.sy, width: f.width, depth: f.depth });
    if (side < 0 && !together) {
      const count = new Int32Array(f.rowN.length);
      for (let k = 0; k < n; k++) count[f.row[k]]++;
      for (let k = 0; k < n; k++) {
        f.col[k] = count[f.row[k]] - 1 - f.col[k];
        f.fl[k] = -f.fl[k];
      }
    }
    for (let k = 0; k < n; k++) {
      const i = units[k];
      mo.group[i] = G.id;
      mo.marchOf[i] = -1;
      mo.row[i] = f.row[k];
      mo.col[i] = f.col[k];
      mo.lat[i] = f.fl[k];
      mo.fwd[i] = f.fa[k];
    }
    let ax = rallyX, ay = rallyY;
    if (reverse) {
      ax = reverse.points[0].x;
      ay = reverse.points[0].y;
    } else if (returning && !near) {
      // Assemble on occupied ground on the goal side. A turn centred
      // inside the obstacle would make the rear cross it twice.
      let shift = 0;
      const dx = (gx - mx) / tl, dy = (gy - my) / tl;
      for (const p of at) {
        const d = Math.min(tl, (p.x - mx) * dx + (p.y - my) * dy);
        if (d > shift && !gr.lineBlocked(p.x, p.y, mx + d * dx, my + d * dy)) shift = d;
      }
      ax = mx + shift * dx;
      ay = my + shift * dy;
    }
    const o: BodyOrder = { gx, gy, c, mx: ax + (offset?.x ?? 0), my: ay + (offset?.y ?? 0), reach, fx, fy, side, layer, hold, near, going, reform: together && !!old, together };
    if (together) {
      const g = bodyColumn(mo, gr, G, f, units, Array.from(units, (_, k) => k), false, at, o)!;
      if (trail.length > 1) reformOnTrail(gr, g, M, trail, streets, reverse?.width);
      else if (!near && (!old || settled)) spreadDeparture(gr, g);
      const turn = measureTurn(mo, g, units);
      // A folding rank feeds a new set of files. Its old file positions
      // carry less bearing information, but the front must still lead.
      const pivot = turn.travel * fileAlignment(g) > turn.spacing || turn.reversed;
      // When there is no approach left, form directly on the destination
      // spots. A temporary rear behind the gate would have to cross twice.
      const atGoal = (returning || returningHome) && !near && g.pDone && g.lead <= g.depth / 2;
      if (near || atGoal) {
        for (let k = 0; k < n; k++) {
          const j = g.rowStart[f.row[k]] + f.col[k];
          g.mX[j] = (localFit ?? f).sx[k];
          g.mY[j] = (localFit ?? f).sy[k];
        }
      }
      if (g.gather || assembling || incomplete || local || pivot || column) {
        g.gather = true;
        const rebuild = reform && !near && !returning && !atGoal;
        const routed = old?.together && !near && !atGoal && !trail.length && !rebuild
          && gatherAlongRoute(mo, gr, g, G.units, f);
        if (routed) o.origin = undefined;
        if (rebuild) assignRanks(mo, G, g, gr, true);
        else if (!near && fitAssembly(mo, gr, g, members, units, shape.gap)) o.origin = undefined;
        // A local translation keeps the group pace. A change of facing or
        // shape calls for individual travel even at the current location.
        const shift = near && !changing && measureTurn(mo, g, units).travel <= turn.spacing;
        mo.work.local[g.id] = atGoal ? 'arrive' : near ? (shift ? 'shift' : 'form') : undefined;
        if (order.assembly !== 'gather' && (!reform || returning) && !shift) assignRanks(mo, G, g, near ? gr : undefined);
        // Adjust this layout only. Keep the original rally point so a
        // cancelled turn cannot drag the next assembly along with it.
        if (o.origin && !standing && !trail.length && !returning && !atGoal && (old || turn.reversed)) {
          offset = balanceRanks(mo, gr, g, G.units, o.origin);
        }
        if (rebuild) reformRanks(mo, gr, G, g, forward ? streets : [], trail);
        mo.work.rallyX[g.id] = ax;
        mo.work.rallyY[g.id] = ay;
        mo.work.rallyOffset[g.id] = offset;
      }
    } else {
      const body = bodies(mo, gr, units);
      for (let b = 0; b < body.count; b++) {
        // The whole group as one body marches to the goal in the formation as it is; a body among several to its own
        // part of the formation, as that part. A unit near nobody walks alone
        const ks: number[] = [];
        for (let k = 0; k < n; k++) if (body.of[k] === b) ks.push(k);
        if (ks.length < 2 && body.count > 1) continue;
        bodyColumn(mo, gr, G, f, units, ks, body.count > 1, at, o);
      }
    }
  }
  Object.assign(G, { destX: gx, destY: gy, destCell: c, field: gr.field(c), fx, fy, pace, shape, hold, together, requestX: order.fx ?? 0, requestY: order.fy ?? 0, stranded: false });
  if (onward && together && column && G.field) mo.work.passages[column.id] = streets;
  for (let k = 0; k < n; k++) {
    const i = units[k];
    // Keep the requested offsets for future map edits. A local fit is
    // temporary and follows the member's slot after any exchanges.
    const g = G.march && (localFit || mo.work.local[G.march.id] === 'arrive') ? G.march : null;
    const slot = g ? g.rowStart[mo.row[i]] + mo.col[i] : -1;
    mo.spotX[i] = g ? g.mX[slot] : G.rawX[k];
    mo.spotY[i] = g ? g.mY[slot] : G.rawY[k];
    if (together) clearDetour(mo, i);
    mo.work.lagRef[i] = Infinity;
    mo.work.lagSince[i] = mo.work.tick;
    mo.work.stalled[i] = 0;
    if (mo.marchOf[i] >= 0) mo.state[i] = MOVE_MARCH;
    else walk(mo, i);
  }
  return G;
}

/**
 * What `bodyColumn` needs of the order: the goal and its cell, the group's middle and how far its furthest unit stands
 * from it, the facing and the side every unit marches on (−1: swapped), the layer, whether the column holds, whether
 * the goal is within the ground the group stands on, and the pace of a column on its way that is formed afresh (−1:
 * none). When re-forming, lay the new ranks around the current centre, without carrying the old lead forward.
 */
interface BodyOrder {
  gx: number; gy: number; c: number; mx: number; my: number; reach: number; fx: number; fy: number; side: number;
  /** The actual layout origin, after centring or folding the ranks. */
  origin?: { x: number; y: number };
  layer: number; hold: boolean; near: boolean; going: number; reform: boolean; together: boolean;
}

/**
 * The column of one body of a group's units (`ks`, indices into `units`), standing at `at`: the whole group as one
 * body (`several` false) marches to the goal in formation `f` as it is; a body among several to its own part of the
 * formation, as that part.
 */
function bodyColumn(mo: Motion, gr: MarchGround, G: MoveGroup, f: Formation, units: ArrayLike<number>, ks: number[], several: boolean,
  at: { x: number; y: number }[], o: BodyOrder): March | undefined {
  const { gx, gy, c, mx, my, reach, fx, fy, side, layer, hold, near, going } = o, M = mo.rules;
  let part = f, px = gx, py = gy, pc = c, cx = mx, cy = my, far = reach, stand = at;
  if (several) {
    const p = partOf(mo, f, units, ks);
    part = p.f;
    px = gx - fy * side * p.lat + fx * p.fwd;
    py = gy + fx * side * p.lat + fy * p.fwd;
    [px, py, pc] = destination(gr, px, py) ?? [gx, gy, c];
    stand = ks.map(k => at[k]);
    cx = cy = far = 0;
    for (const p of stand) {
      cx += p.x;
      cy += p.y;
    }
    cx /= ks.length;
    cy /= ks.length;
    for (const p of stand) far = Math.max(far, dmath.hypot(p.x - cx, p.y - cy));
  }
  const dl = dmath.hypot(px - cx, py - cy) || 1;
  // (no column for a goal within the ground the body stands on: its units walk straight to their spots)
  if (several ? dl < far : near && !o.together) return;
  // The column forms up round the middle of the body. With the goal behind it (its front rank stands on the far
  // side of its middle from the goal), it is laid out behind where the members of its front rank stand instead:
  // they turn round and lead from there, and the others fall in behind them. Formed up round the middle, the front
  // rank would have to come through the whole body first, or the body wait for it
  let sx = 0, sy = 0, cnt = 0;
  for (let j = 0; j < ks.length; j++) {
    if (part.row[j] !== 0) continue;
    sx += stand[j].x;
    sy += stand[j].y;
    cnt++;
  }
  sx /= cnt;
  sy /= cnt;
  const ox = sx - cx, oy = sy - cy, ol = dmath.hypot(ox, oy);
  const lead = !o.together && ol > mo.rules.scale && (ox * (px - cx) + oy * (py - cy)) / (ol * dl) < M.reverseCos;
  // The mean position of the members lies well behind the centre of a wedge. Place the front rank as far
  // ahead of that mean as its members stand in the formation, or the whole body steps backwards on setting out.
  // A folded column lays itself out by the depth of its new rows instead.
  if (!lead && part.width <= M.widthMax) {
    let ahead = 0;
    for (let r = 0; r < part.rowN.length; r++) ahead += (part.rowFa[0] - part.rowFa[r]) * part.rowN[r];
    // When changing formation on the move, let the advancing ranks make up a shorter front. Pulling the
    // centre back instead sends members back through a passage they have just crossed.
    const offset = ahead / ks.length - part.depth / 2;
    const shift = (going >= 0 ? Math.max(0, offset) : offset) / dl;
    const x = cx + (px - cx) * shift, y = cy + (py - cy) * shift;
    if (!gr.lineBlocked(cx, cy, x, y)) [cx, cy] = [x, y];
  }
  const g = createMarch(mo.marches, gr, M, { layer, x: lead ? sx : cx, y: lead ? sy : cy, lead, destX: px, destY: py, destCell: pc, hold, fx, fy, formation: part, at: o.reform || (going >= 0 && !several) ? undefined : stand });
  if (o.together && !g.gather && !several && !near) {
    const turn = measureTurn(mo, g, units);
    if (o.reform || turn.travel > turn.spacing || turn.reversed) {
      if (part.width <= M.widthMax) o.origin = centreRanks(gr, g, M, cx, cy, mx, my);
      // When first forming a narrow column, keep the entry chosen by
      // the folding layout. A formed column can already exchange ends.
      else if (o.reform) o.origin = { x: cx, y: cy };
    }
  }
  mo.work.owner[g.id] = G.id;
  mo.work.waited[g.id] = 0;
  mo.work.assemblySearch[g.id] = undefined;
  mo.work.local[g.id] = undefined;
  mo.work.passages[g.id] = undefined;
  mo.work.resume[g.id] = undefined;
  if (!several && going >= 0) g.pace = going;
  G.columns.push(g);
  if (!G.march || ks.length > G.march.n) G.march = g;
  for (let j = 0; j < ks.length; j++) {
    const i = units[ks[j]];
    mo.marchOf[i] = g.id;
    mo.row[i] = part.row[j];
    mo.col[i] = part.col[j];
  }
  return g;
}

/** A bend in the probe's look-ahead can fold the ranks on open ground.
 * Measure the common frontage at the assembly itself. Only close spare
 * file spacing, leaving the ordinary queue in charge in tighter terrain. */
function spreadDeparture(gr: MarchGround, g: March): void {
  const { x, y, hx, hy, width, turnWidth } = g;
  if (!turnWidth || g.lead < turnWidth || !Number.isFinite(g.odoWide)) return;
  let left = width, right = width, minimum = 0;
  for (let r = 0; r < g.rows; r++) {
    const cx = x + g.rowA[r] * hx, cy = y + g.rowA[r] * hy;
    if (!gr.standable(cx, cy) || gr.lineBlocked(x, y, cx, cy)) return;
    left = Math.min(left, width * gr.lineReach(cx, cy, cx + hy * width, cy - hx * width));
    right = Math.min(right, width * gr.lineReach(cx, cy, cx - hy * width, cy + hx * width));
    minimum = Math.max(minimum, 2 * g.rowRad[r] / g.rowSp[r]);
  }
  const scale = Math.min(1, (left + right) / width);
  if (scale < minimum || scale * width <= turnWidth) return;
  const offset = Math.max(scale * width / 2 - left, Math.min(0, right - scale * width / 2));
  const ax = x - hy * offset, ay = y + hx * offset;
  for (let i = 0; i < g.n; i++) {
    const r = g.mRank[i], off = g.mLat[i] * scale;
    const px = ax + hx * g.rowA[r] - hy * off, py = ay + hy * g.rowA[r] + hx * off;
    if (!bodyClear(gr, px, py, g.rowRad[r]) || gr.lineBlocked(px, py, g.mX[i], g.mY[i])) return;
  }
  g.departure = { x: ax, y: ay, hx, hy, scale, start: g.odo - g.lead, length: turnWidth };
  for (let i = 0; i < g.n; i++) {
    const r = g.mRank[i], off = g.mLat[i] * scale;
    g.mX[i] = ax + hx * g.rowA[r] - hy * off;
    g.mY[i] = ay + hy * g.rowA[r] + hx * off;
  }
}

function formationMembers(mo: Motion, units: ArrayLike<number>): FormationUnit[] {
  return Array.from(units, i => ({ row: mo.rank[i], kind: mo.kind[i], radius: mo.radius[i], speed: mo.speed[i] * mo.speedFactor[i] }));
}

/** A detour to an old place can lead into the wrong passage after an order or a map edit. */
export function clearDetour(mo: Motion, i: number): void {
  mo.work.hasWay[i] = 0;
  mo.work.regroup[i] = undefined;
  mo.work.wayAt[i] = mo.work.tick - Math.max(1, Math.round(mo.moves.repath / mo.work.dt));
}

/** A stationary rank cannot wait for a member to stand inside a wall. Move only
 * the obstructed places and keep the spots at the destination separate. */
function fitAssembly(mo: Motion, gr: MarchGround, g: March, members: FormationUnit[], units: ArrayLike<number>, gap?: number): boolean {
  const slots = Int32Array.from(units, i => g.rowStart[mo.row[i]] + mo.col[i]);
  const sx = Float32Array.from(slots, j => g.mX[j]), sy = Float32Array.from(slots, j => g.mY[j]);
  const field = gr.field(g.destCell);
  if (field.pending) gr.finish(field);
  const fits = (x: number, y: number): boolean => gr.standable(x, y) && flowDirection(field, gr.cellAt(x, y)) !== DIR_NONE;
  const fit = fitFormation({ sx, sy }, members, g.x, g.y, g.hx, g.hy, fits,
    { gap, body: (x, y, r) => bodyClear(gr, x, y, r) });
  for (let k = 0; k < slots.length; k++) {
    if (!fit.moved[k]) continue;
    const j = slots[k];
    g.mX[j] = Number.isNaN(fit.sx[k]) ? mo.x[units[k]] : fit.sx[k];
    g.mY[j] = Number.isNaN(fit.sy[k]) ? mo.y[units[k]] : fit.sy[k];
    // On arrival the assembly places are the destination spots. Keep
    // the requested offsets intact for a later edit that reopens them.
    if (mo.work.local[g.id] === 'arrive') {
      mo.spotX[units[k]] = g.mX[j];
      mo.spotY[units[k]] = g.mY[j];
    }
  }
  return fit.moved.some(Boolean);
}

/** End the columns of a group that are still its own (a march that ended may have been handed out again since). */
function endColumns(mo: Motion, G: MoveGroup): void {
  for (const g of G.columns) if (mo.work.owner[g.id] === G.id) g.alive = false;
  G.columns = [];
  G.march = null;
}

/** The column of a group turned round (`rerouteMarch`): every unit keeps the side it marches on, so its place in its rank is the mirrored one. */
function mirror(mo: Motion, G: MoveGroup, g: March): void {
  for (const i of G.units) {
    if (mo.marchOf[i] !== g.id) continue;
    mo.col[i] = g.rowN[mo.row[i]] - 1 - mo.col[i];
    mo.lat[i] = -mo.lat[i];
  }
}

/**
 * Have a group's column take its route afresh after the map changed: it keeps its goal, ranks and spots. Where the
 * route now sets off behind the column, the column turns round.
 */
export function rerouteGroup(mo: Motion, G: MoveGroup): void {
  if (!G.alive) return;
  for (const i of G.units) {
    mo.work.passage[i] = undefined;
    mo.work.regroup[i] = undefined;
    mo.work.rejoin[i] = 0;
  }
  for (const g of G.columns) {
    if (mo.work.owner[g.id] !== G.id || !live(g) || g.tail) continue;
    mo.work.passages[g.id] = undefined;
    mo.work.resume[g.id] = undefined;
    const gr = mo.options.grounds(G.layer);
    // A new wall may cover a place the column is waiting for. Refit those
    // places now without moving the front or starting a new march.
    if (g.gather) {
      if (G.together) {
        const members = G.units.filter(i => mo.marchOf[i] === g.id);
        for (const i of members) clearDetour(mo, i);
        fitAssembly(mo, gr, g, formationMembers(mo, members), members, G.shape.gap);
      }
      continue;
    }
    if (rerouteMarch(gr, g, mo.rules, g.destX, g.destY, g.destCell, G.hold, g.fx, g.fy)) mirror(mo, G, g);
  }
}

/**
 * Send every unit of `units` that has no column and stands off its spot walking to it: call it after writing
 * `Motion.spotX`, `spotY`.
 */
export function walkToSpots(mo: Motion, units: ArrayLike<number>): void {
  const near = 0.5 * mo.moves.scale;
  for (let k = 0; k < units.length; k++) {
    const i = units[k];
    if (mo.alive[i] && mo.marchOf[i] < 0 && dmath.hypot(mo.spotX[i] - mo.x[i], mo.spotY[i] - mo.y[i]) >= near) walk(mo, i);
  }
}

/** Unit i leaves its column (or has none) and walks to its spot on its own. */
export function walk(mo: Motion, i: number): void {
  const w = mo.work, every = Math.max(1, Math.round(mo.moves.repath / w.dt));
  mo.marchOf[i] = -1;
  mo.state[i] = MOVE_WALK;
  w.regroup[i] = undefined;
  w.best[i] = Infinity;
  w.since[i] = w.tick;
  // Spread the searches of units released together over the following steps
  w.wayAt[i] = w.tick - every + (i % every);
  w.hasWay[i] = 0;
  w.walkTop[i] = Infinity;
}

/** Unit i stays where it is: it has no column, and its spot is where it stands. */
export function halt(mo: Motion, i: number): void {
  mo.work.regroup[i] = undefined;
  mo.marchOf[i] = -1;
  mo.state[i] = MOVE_IDLE;
  mo.vx[i] = mo.vy[i] = 0;
}

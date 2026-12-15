/**
 * Unit motion: giving orders. A group's formation at the goal, the bodies its units stand in and the column each
 * body marches as, turning a column onto a new route, and sending units to walk to their spots on their own.
 */
import { dmath } from '@pocketrts/determinism';
import { DIR_HERE, DIR_NONE, DIRX, DIRY } from './dirs.js';
import { lineFormation, type Formation, type FormationOptions, type FormationUnit } from './formation.js';
import { createMarch, rerouteMarch } from './march.js';
import type { March, MarchGround, MarchRules } from './marchTypes.js';
import type { Motion, MoveGroup, MoveOrder } from './motion.js';
import { MOVE_IDLE, MOVE_MARCH, MOVE_WALK } from './motionWalk.js';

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
 * its last marching width (`MarchRules.widthMax`). With the goal in plain sight of the group that is the straight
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
    const dir = f.dirs[q];
    if (dir === DIR_NONE || dir === DIR_HERE) break;
    q += DIRX[dir] + DIRY[dir] * gr.w;
  }
  if (way[way.length - 1] !== c) return null;
  let len = 0, k = way.length - 1;
  while (k > 0 && len < M.widthMax) {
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

/**
 * Order units to a goal together. They form the formation of `order.shape` there, the rank classes (`rank`) front to
 * back and the unit classes of a rank class (`kind`) side by side, facing `order.fx`, `fy`.
 *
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
 * Returns the group, or null where there is nowhere to stand near the goal. `Motion.spotX`, `spotY` hold the spots
 * of the formation as laid out round the goal (`MoveGroup.rawX`, `rawY`).
 */
export function orderMove(mo: Motion, units: ArrayLike<number>, order: MoveOrder): MoveGroup | null {
  const n = units.length, layer = order.layer ?? 0, gr = mo.options.grounds(layer), M = mo.rules, hold = order.hold ?? false;
  if (!n) return null;
  let gx = order.x, gy = order.y, c = gr.cellAt(gx, gy);
  if (!gr.standable(gx, gy)) {
    c = gr.nearestFree(c, 12);
    if (gr.blocked(c)) return null;
    gx = (c % gr.w + 0.5) * gr.cellSize;
    gy = (((c / gr.w) | 0) + 0.5) * gr.cellSize;
  }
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
  const column = old && old.columns.length === 1 && live(old.march) && !old.march.tail && !old.march.gather ? old.march : null;
  // No column for a goal within the ground the group stands on; nor for one behind a column and nearer to its front
  // rank than the group is across: turning the column round would take every unit further than its spot is
  const tl = dmath.hypot(gx - mx, gy - my) || 1, bx = column ? gx - column.x : 0, by = column ? gy - column.y : 0, bl = dmath.hypot(bx, by);
  const near = tl < reach || (!!column && bl < 2 * reach && bx * column.hx + by * column.hy < M.reverseCos * bl);
  let fx = order.fx ?? 0, fy = order.fy ?? 0, arrives = false;
  if (!fx && !fy) {
    // No facing given: the direction the group arrives in. A group that already stands at the goal keeps the facing
    // it has: the few steps from its middle to the goal point anywhere
    fx = near && old ? old.fx : gx - mx;
    fy = near && old ? old.fy : gy - my;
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
  const side = !arrives && ((gx - mx) * fx + (gy - my) * fy) / tl < M.reverseCos ? -1 : 1;
  const shape = order.shape ?? old?.shape ?? {};
  let G = old;
  if (G && column && !near && sameShape(shape, G.shape)) {
    if (rerouteMarch(gr, column, M, gx, gy, c, hold, fx, fy)) mirror(mo, G, column);
    // The same ranks at the new goal: each unit's offsets in the formation, turned to the new facing (in the order
    // the units were given now, which `units` and the spots follow)
    G.units = Int32Array.from(units);
    for (let k = 0; k < n; k++) {
      const i = units[k];
      G.rawX[k] = gx - fy * side * mo.lat[i] + fx * mo.fwd[i];
      G.rawY[k] = gy + fx * side * mo.lat[i] + fy * mo.fwd[i];
    }
  } else {
    const members: FormationUnit[] = [], at: { x: number; y: number }[] = [];
    for (let k = 0; k < n; k++) {
      const i = units[k];
      members.push({ row: mo.rank[i], kind: mo.kind[i], radius: mo.radius[i], speed: mo.speed[i] * mo.speedFactor[i] });
      at.push({ x: mo.x[i], y: mo.y[i] });
    }
    const f = lineFormation(members, gx, gy, fx, fy, at, shape);
    // A column on its way that is formed afresh (another formation) keeps going, at the pace it has: it does not
    // stand to gather, strung out along its way as it is, and its units come up with their new places as it goes
    const going = column && !near ? column.pace : -1;
    if (!G) {
      // The units leave whatever groups they were in
      for (let k = 0; k < n; k++) {
        mo.marchOf[units[k]] = -1;
        dropFromGroup(mo, units[k]);
      }
      G = mo.groups.find(a => !a.alive) ?? null;
      if (!G) mo.groups.push(G = { id: mo.groups.length, columns: [] as March[] } as MoveGroup);
    } else endColumns(mo, G);
    Object.assign(G, { alive: true, units: Int32Array.from(units), layer, march: null, columns: [], rawX: f.sx, rawY: f.sy, width: f.width, depth: f.depth });
    if (side < 0) {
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
    const body = bodies(mo, gr, units), o: BodyOrder = { gx, gy, c, mx, my, reach, fx, fy, side, layer, hold, near, going };
    for (let b = 0; b < body.count; b++) {
      // The whole group as one body marches to the goal in the formation as it is; a body among several to its own
      // part of the formation, as that part. A unit near nobody walks alone
      const ks: number[] = [];
      for (let k = 0; k < n; k++) if (body.of[k] === b) ks.push(k);
      if (ks.length < 2 && body.count > 1) continue;
      bodyColumn(mo, gr, G, f, units, ks, body.count > 1, at, o);
    }
  }
  Object.assign(G, { destX: gx, destY: gy, destCell: c, field: gr.field(c), fx, fy, pace, shape, hold, stranded: false });
  for (let k = 0; k < n; k++) {
    const i = units[k];
    mo.spotX[i] = G.rawX[k];
    mo.spotY[i] = G.rawY[k];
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
 * none).
 */
interface BodyOrder {
  gx: number; gy: number; c: number; mx: number; my: number; reach: number; fx: number; fy: number; side: number;
  layer: number; hold: boolean; near: boolean; going: number;
}

/**
 * The column of one body of a group's units (`ks`, indices into `units`), standing at `at`: the whole group as one
 * body (`several` false) marches to the goal in formation `f` as it is; a body among several to its own part of the
 * formation, as that part.
 */
function bodyColumn(mo: Motion, gr: MarchGround, G: MoveGroup, f: Formation, units: ArrayLike<number>, ks: number[], several: boolean,
  at: { x: number; y: number }[], o: BodyOrder): void {
  const { gx, gy, c, mx, my, reach, fx, fy, side, layer, hold, near, going } = o, M = mo.rules;
  let part = f, px = gx, py = gy, pc = c, cx = mx, cy = my, far = reach, stand = at;
  if (several) {
    const p = partOf(mo, f, units, ks);
    part = p.f;
    px = gx - fy * side * p.lat + fx * p.fwd;
    py = gy + fx * side * p.lat + fy * p.fwd;
    pc = gr.cellAt(px, py);
    if (!gr.standable(px, py)) {
      pc = gr.nearestFree(pc, 12);
      [px, py] = gr.blocked(pc) ? [gx, gy] : [(pc % gr.w + 0.5) * gr.cellSize, (((pc / gr.w) | 0) + 0.5) * gr.cellSize];
      if (gr.blocked(pc)) pc = c;
    }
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
  if (several ? dl < far : near) return;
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
  const lead = ol > mo.rules.scale && (ox * (px - cx) + oy * (py - cy)) / (ol * dl) < M.reverseCos;
  const g = createMarch(mo.marches, gr, M, { layer, x: lead ? sx : cx, y: lead ? sy : cy, lead, destX: px, destY: py, destCell: pc, hold, fx, fy, formation: part, at: going >= 0 && !several ? undefined : stand });
  mo.work.owner[g.id] = G.id;
  mo.work.waited[g.id] = 0;
  if (!several && going >= 0) g.pace = going;
  G.columns.push(g);
  if (!G.march || ks.length > G.march.n) G.march = g;
  for (let j = 0; j < ks.length; j++) {
    const i = units[ks[j]];
    mo.marchOf[i] = g.id;
    mo.row[i] = part.row[j];
    mo.col[i] = part.col[j];
  }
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
  for (const g of G.columns) {
    // (a column still gathering stands, and takes its route as it sets off)
    if (mo.work.owner[g.id] !== G.id || !live(g) || g.tail || g.gather) continue;
    if (rerouteMarch(mo.options.grounds(G.layer), g, mo.rules, g.destX, g.destY, g.destCell, G.hold, g.fx, g.fy)) mirror(mo, G, g);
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
  w.best[i] = Infinity;
  w.since[i] = w.tick;
  // Spread the searches of units released together over the following steps
  w.wayAt[i] = w.tick - every + (i % every);
  w.hasWay[i] = 0;
  w.walkTop[i] = Infinity;
}

/** Unit i stays where it is: it has no column, and its spot is where it stands. */
export function halt(mo: Motion, i: number): void {
  mo.marchOf[i] = -1;
  mo.state[i] = MOVE_IDLE;
  mo.vx[i] = mo.vy[i] = 0;
}

/**
 * The demo army, advanced in fixed steps. An order sets the army marching as a column (the package's march system:
 * a probe finds the route, the ranks follow it, close up and fold at narrow places) and fits the goal formation to
 * the map; this file moves the units as the march system says (with inertia, and a little sway, so that they move
 * like a body of men), has a unit cut off from its place in the column walk round to it, lets a unit that has left
 * the column find its own way to its spot (straight, by local A*, or along the flow field), and keeps units apart.
 * No DOM here; `main.ts` draws it.
 */
import {
  BucketGrid, cornerFree, createMarch, DIR_HERE, DIR_NONE, DIRX, DIRY, FlowFields, formationShape, GridGround, lineFormation,
  lineReach, LocalPathfinder, MARCH_SLOT as SLOT, marchRules, nearestCell, rerouteMarch, stampDisc, STEER, STEER_APART, STEER_KEEP, STEER_LEAVE,
  steerMember, updateMarches, type FlowField, type FormationShape, type FormationUnit, type March,
  type MarchMembers, type MarchRules,
} from '@pocketrts/grid';
import { CrossingGround, setCrossingAngle, cx, cy, dx as crossingDX, dy as crossingDY, type CrossingMode } from './crossing.js';
import { RNG } from '@pocketrts/determinism';
import { block, CELL, cellAt, center, cost, flat, H, mud, paintMap, refreshMap, SPAWN, W } from './map.js';

export interface UnitClass extends FormationUnit {
  name: string;
  /** Field-of-view radius in cells. */
  sight: number;
  color: string;
}
export const CLASSES: UnitClass[] = [
  { name: 'Cavalry', row: 0, radius: 6, speed: 150, sight: 7, color: '#ef4444' },
  { name: 'Infantry', row: 1, radius: 4.5, speed: 102, sight: 5, color: '#3b82f6' },
  { name: 'Archers', row: 2, radius: 4.5, speed: 90, sight: 6, color: '#22c55e' },
  { name: 'Siege engines', row: 3, radius: 8, speed: 78, sight: 4, color: '#a855f7' },
];
const ARMY = [24, 70, 40, 8];

/** Seconds per step. Speeds are world units per second, as the march system wants them. */
export const DT = 1 / 30;
/** Speed in mud, as a fraction of the unit's speed. */
const MUD_SPEED = 0.45;
/** The column marches at this share of the slowest unit's speed, so everybody can catch up. */
const PACE = 0.85;
/**
 * The march system's rule values: the defaults, scaled to this map (they are made for cells of 32), and:
 * - `flank`, because the walls here are thin and routes run along them;
 * - `faceRoute`, because most routes here set off round a wall;
 * - `wheel`, so that a formation keeps its ranks round a bend;
 * - `lookClear`, because this map charges for ground near walls and its routes keep to the middle of the way:
 *   straightened by sight alone they would cut back to the corners they go round. A quarter of the way's width to
 *   each side keeps the probe about that far from a corner, without stopping it from seeing along a corridor;
 * - `lookMin` of ten cells: a narrow column would otherwise follow the field's eight directions step by step, forming
 *   up along a diagonal and turning sharply where the field goes straight on;
 * - `axisFrom`, `axisFull`: ranks turn square to a narrow place only where it is less than half as wide as the
 *   formation (a gate), and fully so below about a third. In a corridor that is merely narrower than the formation
 *   they stay square to their heading, and so wheel round its bends in one sweep instead of turning to each wall in
 *   turn;
 * - `waitAhead` without limit: a unit always walks to its place, even back to it. The army starts scattered, and a
 *   unit standing ahead of its place would otherwise stand there until the column has formed up and marched up to it.
 */
export const RULES: MarchRules = marchRules(CELL / 32, {
  flank: true, faceRoute: true, wheel: true, lookClear: 0.25, lookMin: 10 * CELL, axisFrom: 0.5, axisFull: 0.3, waitAhead: Infinity,
});
/** No new column is formed for a goal nearer than this to the middle of the army: the units just take their spots. */
const NEAR = 60;
/** A unit that cannot see its spot looks for a way round every this many steps, within this many cells. */
const REPATH = 6, DETOUR = 60;
/** A unit that got no closer to its spot for this many steps stays where it is. */
const GIVE_UP = 150;
/**
 * Moving the goal formation clear of walls: one spot in or behind a wall weighs as much as moving the formation this
 * far. However many spots are misplaced, the formation only moves as far as it still covers the goal.
 */
const MISFIT = 16;
/** Offsets in whole steps, nearest first, out to 20 steps each way: x and y alternating. */
const SPIRAL = (() => {
  const all: [number, number][] = [];
  for (let y = -20; y <= 20; y++) for (let x = -20; x <= 20; x++) all.push([x, y]);
  all.sort((a, b) => a[0] ** 2 + a[1] ** 2 - b[0] ** 2 - b[1] ** 2);
  return Int8Array.from(all.flat());
})();
/** How much of an overlap one step undoes: for units standing around, and for units on the move, which mostly pass through each other. */
const PUSH = 0.5, PUSH_MOVING = 0.15;

/**
 * How units move, so that the army looks like a body of men and not like pieces on a grid. A unit has inertia: it
 * gathers and loses speed at `ACCEL` times its own speed per second, and so swings onto a new course instead of
 * snapping to it. It eases into the point it walks to over the last `EASE` seconds. In its place in the column it
 * sways a little about it (`SWAY` units per second, turning `SWAY_TURN` radians per second), each unit at its own
 * rhythm, and each answers a little more or less briskly than the next.
 */
const ACCEL = 4, EASE = 0.3, SWAY = 5, SWAY_TURN = 1.1;
/** The slowest a unit eases into a point, in world units per second: without a floor it would never quite get there. */
const CREEP = 8;

/** Step rules shared by the flow-field layer and local A* */
const rules = { canStep: () => true, canStepDiag: (a: number, b: number) => cornerFree(block, W, a, b) };
const stepRules = { block, ...rules };
const open = (c: number): boolean => !block[c];
const stuck = (_a: number, b: number): boolean => block[b] !== 0;

// ---- Units ----
export let ff: FlowFields;
export let tick = 0;
export const N = ARMY.reduce((a, b) => a + b, 0);
export const ux = new Float32Array(N), uy = new Float32Array(N);
/** Each unit's velocity, how briskly it answers (a factor on `ACCEL` and on the rhythm of its sway), and where it is in its sway. */
const uvx = new Float32Array(N), uvy = new Float32Array(N), brisk = new Float32Array(N), swayAt = new Float32Array(N);
const alive = new Uint8Array(N).fill(1);
export const ucls = new Uint8Array(N);
const units = Array.from({ length: N }, () => CLASSES[0]);
/** Each unit's spot at the goal. */
export const spotX = new Float32Array(N), spotY = new Float32Array(N);
const buckets = new BucketGrid(Math.ceil((W * CELL) / 32), Math.ceil((H * CELL) / 32), 32, N);
/** Cells each unit's field of view reveals (rebuilt every step). */
export const vis = new Uint8Array(W * H);
const stamped = new Uint8Array(W * H);

/** What a unit is doing: nothing, marching in the column, walking to its spot on its own, or standing on its spot. */
const IDLE = 0, MARCH = 1, ARRIVE = 2, HOME = 3;
const mode = new Uint8Array(N);
/** For a unit walking to its spot: the closest it has been, since which step, and its waypoint round an obstacle. */
const best = new Float32Array(N), since = new Int32Array(N);
const wayX = new Float32Array(N), wayY = new Float32Array(N), wayAt = new Int32Array(N), hasWay = new Uint8Array(N);

// ---- The march ----
/** The march system's groups (this demo has one army, so at most one is alive), and the army's current one. */
const marches: March[] = [];
export let march: March | null = null;
/** The map as the march system sees it. */
let ground: GridGround;
let crossingMode: CrossingMode | undefined;
/** Per unit: the march it is in (index into `marches`, -1 = none), its rank, place in the rank, its offsets across and along the formation, and whether it is off its place this step. */
const grp = new Int16Array(N).fill(-1), rowOf = new Int16Array(N), colOf = new Int16Array(N);
const lat = new Float32Array(N), fwd = new Float32Array(N), apart = new Uint8Array(N);
/** Per unit: it kept its place in the column this step. */
const inRank = new Uint8Array(N);
/** The units as the march system sees them; nothing here fights, so no unit is ever engaged. */
const members: MarchMembers = {
  n: N,
  alive: () => true,
  march: i => grp[i],
  leave: i => fallIn(i),
  x: i => ux[i],
  y: i => uy[i],
  row: i => rowOf[i],
  col: i => colOf[i],
  lateral: i => lat[i],
  apart: i => apart[i] !== 0,
  state: () => 0,
};
/** Whether the army is marching as a column right now. */
export const marching = (): boolean => !!march && march.alive && (!march.arrived || march.tail);

// ---- The current order ----
/** The goal cell of the current order, or -1. */
export let goalCell = -1;
export let field: FlowField | null = null;
/** The order as given: the point, and the facing (zero: the direction of travel). */
let orderX = 0, orderY = 0, faceX = 0, faceY = 0;
/** The spots belong to the current order. */
export let planned = false;
/** The current order's march ended for want of a way to the goal. */
let stranded = false;
/** The pace of the current order: the column marches at it, and a unit that has left the column walks to its spot no faster. */
let armyPace = Infinity;
/** The formation the army forms, marches in and stands in at the goal. */
let shape: FormationShape = 'line';
/** The goal formation's spots as laid out around the goal, before they are fitted to the map, its facing and its size. */
const rawX = new Float32Array(N), rawY = new Float32Array(N);
let goalFx = 0, goalFy = -1, goalWidth = 0, goalDepth = 0;
let spotsDirty = false;

const pathfinder = new LocalPathfinder(2000);

/** New flow-field cache with this per-step search budget; a column on the march takes its route from it (`retake`). */
export function setBudget(budget: number): void {
  // Layer 0 is the ground the army walks; layer 1 is the same map at one cost everywhere, for measuring ways
  ff = new FlowFields(W, H, [{ cost, ...rules }, { cost: flat, ...rules }], { budget });
  const options = { w: W, h: H, cellSize: CELL, block, fields: ff, speed: (c: number) => (mud[c] ? MUD_SPEED : 1) };
  ground = crossingMode && crossingMode !== 'cells' ? new CrossingGround(options, crossingMode) : new GridGround(options);
  ground.tick = tick;
  field = goalCell >= 0 ? ff.get(goalCell, 0, tick, () => Int32Array.of(goalCell)) : null;
  retake(true);
}

/**
 * Have a column on the march take its route afresh. It keeps its goal, ranks and spots; one winding up no longer
 * reads a route. Where it cannot turn onto the route from where it is (in a hairpin bend), it stays as it is, or with
 * `reorder` the army is ordered to its goal again and forms up afresh: that is for a field that was replaced, which
 * the column must not go on reading. After a map edit the field is the same one, refreshed, and the march system
 * notices by itself when the route it is on has been closed.
 */
function retake(reorder: boolean): void {
  const g = march;
  if (g && marching() && !g.tail && !rerouteMarch(ground, g, RULES, g.destX, g.destY, g.destCell, false, g.fx, g.fy) && reorder) {
    g.alive = false;
    order(orderX, orderY, faceX, faceY);
  }
}

/** Whether the current field is searched to the end for the map as it is now. */
const settled = (): boolean => !!field && !field.pending && field.version === ff.version;
/**
 * Whether there is no way to the goal from (x, y): an open cell the settled field gives no direction. A wall cell
 * has none either, but whoever stands on one (it was painted over) can walk out of it, so that does not count.
 */
function noWay(x: number, y: number): boolean {
  const c = cellAt(x, y);
  return settled() && !block[c] && field!.dirs[c] === DIR_NONE;
}

function placeArmy(): void {
  const rng = new RNG(2024);
  let i = 0;
  for (let k = 0; k < CLASSES.length; k++) {
    for (let j = 0; j < ARMY[k]; j++, i++) {
      ucls[i] = k;
      units[i] = CLASSES[k];
      let c: number;
      do c = rng.int(SPAWN[0], SPAWN[2]) + rng.int(SPAWN[1], SPAWN[3]) * W; while (block[c]);
      ux[i] = spotX[i] = (c % W) * CELL + rng.range(2, CELL - 2);
      uy[i] = spotY[i] = ((c / W) | 0) * CELL + rng.range(2, CELL - 2);
    }
  }
  for (let k = 0; k < N; k++) {
    brisk[k] = rng.range(0.7, 1.3);
    swayAt[k] = rng.range(0, Math.PI * 2);
  }
  uvx.fill(0);
  uvy.fill(0);
  mode.fill(IDLE);
  grp.fill(-1);
  apart.fill(0);
  for (const g of marches) g.alive = false;
  march = null;
  goalCell = -1;
  field = null;
  planned = spotsDirty = stranded = false;
}

/** Start over on a preset map, with the army at its starting place. */
export function loadMap(id: string, budget: number, comparison: CrossingMode = 'section', reverse = false, angle = -44.12): void {
  crossingMode = id === 'crossing' ? comparison : undefined;
  if (crossingMode) {
    setCrossingAngle(angle);
    tick = 0;
    hasWay.fill(0);
    wayAt.fill(-REPATH);
  }
  paintMap(id);
  placeArmy();
  setBudget(budget);
  if (crossingMode) {
    const dx = reverse ? -crossingDX : crossingDX, dy = reverse ? -crossingDY : crossingDY;
    const formation = lineFormation(units, (cx - 16 * dx) * CELL, (cy - 16 * dy) * CELL, dx, dy, null, formationShape(shape));
    // Keep even the widest initial rank inside the outer wall, with room for each member's body.
    const fitAxis = (positions: Float32Array, size: number, out: Float32Array): void => {
      let lo = -Infinity, hi = Infinity;
      for (let i = 0; i < N; i++) {
        lo = Math.max(lo, CELL + units[i].radius - positions[i]);
        hi = Math.min(hi, (size - 1) * CELL - units[i].radius - positions[i]);
      }
      const shift = Math.max(lo, Math.min(hi, 0));
      for (let i = 0; i < N; i++) out[i] = positions[i] + shift;
    };
    fitAxis(formation.sx, W, ux);
    fitAxis(formation.sy, H, uy);
    order((cx + 16 * dx) * CELL, (cy + 16 * dy) * CELL, dx, dy);
  }
}

/**
 * Call after a batch of `setCell` edits: recomputes the map; once the refreshed field is in, the spots follow and a
 * column on the march takes the new route.
 */
export function mapChanged(): void {
  refreshMap();
  ff.invalidate();
  if (goalCell < 0) return;
  if (block[goalCell]) order(orderX, orderY, faceX, faceY);
  spotsDirty = true;
}

/**
 * Order every unit to (x, y), ranks facing (fx, fy) (zero: the direction of travel). An army already marching keeps
 * its column and turns onto the new route when that leads forward; otherwise it forms up afresh.
 */
export function order(x: number, y: number, fx: number, fy: number): void {
  const c = nearestCell(W, H, cellAt(x, y), 12, open);
  if (block[c]) return;
  goalCell = c;
  orderX = x;
  orderY = y;
  faceX = fx;
  faceY = fy;
  ground.tick = tick;
  field = ff.get(c, 0, tick, () => Int32Array.of(c));
  const [gx, gy] = center(c);
  let mx = 0, my = 0, slow = Infinity;
  for (let i = 0; i < N; i++) {
    mx += ux[i];
    my += uy[i];
    if (units[i].speed < slow) slow = units[i].speed;
  }
  mx /= N;
  my /= N;
  armyPace = slow * PACE;
  stranded = false;
  if (!fx && !fy) {
    // No facing given: the direction of travel. An army that already stands at the goal keeps the facing it has;
    // the few units from its middle to the goal point anywhere
    const here = planned && (gx - mx) ** 2 + (gy - my) ** 2 <= NEAR * NEAR;
    fx = here ? goalFx : gx - mx;
    fy = here ? goalFy : gy - my;
  }
  const fl = Math.hypot(fx, fy);
  [fx, fy] = fl < 1e-3 ? [0, -1] : [fx / fl, fy / fl];
  const old = marching() && !march!.tail ? march! : null;
  if (old && rerouteMarch(ground, old, RULES, gx, gy, c, false, fx, fy)) {
    // The same ranks at the new goal: each unit's offsets in the formation, turned to the new facing
    for (let i = 0; i < N; i++) {
      rawX[i] = gx - fy * lat[i] + fx * fwd[i];
      rawY[i] = gy + fx * lat[i] + fy * fwd[i];
    }
  } else {
    const f = lineFormation(units, gx, gy, fx, fy, Array.from(units, (_, i) => ({ x: ux[i], y: uy[i] })), formationShape(shape));
    rawX.set(f.sx);
    rawY.set(f.sy);
    goalWidth = f.width;
    goalDepth = f.depth;
    if (march) march.alive = false;
    march = (gx - mx) ** 2 + (gy - my) ** 2 > NEAR * NEAR
      ? createMarch(marches, ground, RULES, {
        layer: 0, x: mx, y: my, destX: gx, destY: gy, destCell: c, speed: armyPace, run: slow, hold: false, fx, fy, formation: f,
      }) : null;
    apart.fill(0);
    for (let i = 0; i < N; i++) {
      grp[i] = march ? march.id : -1;
      rowOf[i] = f.row[i];
      colOf[i] = f.col[i];
      lat[i] = f.fl[i];
      fwd[i] = f.fa[i];
    }
  }
  goalFx = fx;
  goalFy = fy;
  fitSpots();
  planned = true;
  for (let i = 0; i < N; i++) {
    if (grp[i] >= 0) mode[i] = MARCH;
    else fallIn(i);
  }
}

/** Change the army's formation. An army with an order forms up afresh in the new formation and carries the order out in it. */
export function setFormation(s: FormationShape): void {
  if (s === shape) return;
  shape = s;
  if (goalCell < 0) return;
  if (march) march.alive = false;
  order(orderX, orderY, faceX, faceY);
}

/** Per cell: whether a spot there is on the goal's side of the walls (0 = not asked yet, 1 = yes, 2 = no). */
const nearGoal = new Uint8Array(W * H);
/** While spots are fitted: per cell the last spot set in it (-1 = none), and per spot the one set before it in the same cell. */
const spotHead = new Int32Array(W * H), spotNext = new Int32Array(N);
const MAX_RADIUS = Math.max(...CLASSES.map(c => c.radius));

/** While spots are fitted: the directions of the shortest way to the goal from every cell. */
let ways: Uint8Array = new Uint8Array(0);

/**
 * Whether cell c is open and in plain sight of the goal, or the shortest way from it to the goal is hardly longer
 * than the straight line.
 */
function reachable(c: number): boolean {
  if (block[c]) return false;
  if (!nearGoal[c]) {
    const half = CELL / 2;
    let ok = c === goalCell || lineReach((goalCell % W) * CELL + half, ((goalCell / W) | 0) * CELL + half,
      (c % W) * CELL + half, ((c / W) | 0) * CELL + half, CELL, W, stuck) === 1;
    if (!ok) {
      const dx = Math.abs((c % W) - (goalCell % W)), dy = Math.abs(((c / W) | 0) - ((goalCell / W) | 0));
      const dirs = ways;
      let left = (Math.max(dx, dy) + 0.4142 * Math.min(dx, dy)) * 1.15 + 2;
      for (let k = c; left >= 0 && dirs[k] !== DIR_HERE;) {
        const d = dirs[k];
        if (d === DIR_NONE) {
          left = -1;
          break;
        }
        k += DIRX[d] + DIRY[d] * W;
        left -= d & 1 ? Math.SQRT2 : 1;
      }
      ok = left >= 0;
    }
    nearGoal[c] = ok ? 1 : 2;
  }
  return nearGoal[c] === 1;
}

/** Whether a spot at (x, y) is on the map and on the goal's side of the walls. */
const bodyFits = (i: number, x: number, y: number): boolean =>
  !(ground instanceof CrossingGround) || ground.lineReach(x, y, x, y, units[i].radius) === 1;
const fits = (i: number, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < W * CELL && y < H * CELL && bodyFits(i, x, y) && reachable(cellAt(x, y));

/**
 * Set every unit's spot from the goal formation. A formation laid across a wall would send part of the army into or
 * round it, so the formation first moves, as little as it takes, to where most spots are on the goal's side of the
 * walls, but no further than it still covers the goal: an army ordered into a place too small for it fills the place
 * and overflows, it does not stand outside. Each spot still in or behind a wall then moves to the nearest free place
 * on the formation's own grid.
 */
function fitSpots(): void {
  nearGoal.fill(0);
  // The shortest ways are those of a field over the flat layer, searched at once for the map as it is now and
  // dropped from the cache again: kept there, it would be refreshed after every edit although nothing reads it twice
  const key = W * H + goalCell;
  const way = ff.get(key, 1, tick, () => Int32Array.of(goalCell));
  ff.finish(way);
  ways = way.dirs;
  ff.fields.delete(key);
  let ox = 0, oy = 0, least = Infinity;
  for (let k = 0; k < SPIRAL.length; k += 2) {
    const sx = SPIRAL[k], sy = SPIRAL[k + 1];
    let score = Math.hypot(sx, sy) * CELL;
    if (score >= least) break;
    // Along the facing and across it, the goal stays within the block of ranks
    if (Math.abs(sx * goalFx + sy * goalFy) * CELL > goalDepth / 2 || Math.abs(sy * goalFx - sx * goalFy) * CELL > goalWidth / 2) continue;
    for (let i = 0; i < N && score < least; i++) if (!fits(i, rawX[i] + sx * CELL, rawY[i] + sy * CELL)) score += MISFIT;
    if (score < least) {
      least = score;
      ox = sx * CELL;
      oy = sy * CELL;
    }
  }
  // The spots set so far, as one list per cell: a spot's neighbours are looked up in the cells around it
  spotHead.fill(-1);
  const put = (i: number): void => {
    const c = cellAt(spotX[i], spotY[i]);
    spotNext[i] = spotHead[c];
    spotHead[c] = i;
  };
  const moved: number[] = [];
  for (let i = 0; i < N; i++) {
    spotX[i] = rawX[i] + ox;
    spotY[i] = rawY[i] + oy;
    if (fits(i, spotX[i], spotY[i])) put(i);
    else moved.push(i);
  }
  // Nearest the goal first, so the moved spots fill up from the goal outwards
  const [gx, gy] = center(goalCell);
  moved.sort((a, b) => (spotX[a] - gx) ** 2 + (spotY[a] - gy) ** 2 - (spotX[b] - gx) ** 2 - (spotY[b] - gy) ** 2 || a - b);
  /** Whether unit i's spot can be at (cx, cy): no spot set so far within touching distance. Only the cells that far around need a look. */
  const free = (i: number, cx: number, cy: number): boolean => {
    const far = units[i].radius + MAX_RADIUS + 1;
    const x0 = Math.max(0, ((cx - far) / CELL) | 0), x1 = Math.min(W - 1, ((cx + far) / CELL) | 0);
    const y1 = Math.min(H - 1, ((cy + far) / CELL) | 0);
    for (let ny = Math.max(0, ((cy - far) / CELL) | 0); ny <= y1; ny++) {
      for (let nx = x0; nx <= x1; nx++) {
        for (let j = spotHead[ny * W + nx]; j >= 0; j = spotNext[j]) {
          if (Math.hypot(spotX[j] - cx, spotY[j] - cy) < units[i].radius + units[j].radius + 1) return false;
        }
      }
    }
    return true;
  };
  // For spots nothing fits near their place: the cells round the goal, nearest first by steps from it, which of them
  // have been given out, and the first that has not
  let fill: number[] | null = null, first = 0;
  const taken = new Uint8Array(W * H);
  for (const i of moved) {
    // Half a place at a time along the ranks and across them
    const reach = units[i].radius + 1.5;
    let x = 0, y = 0, found = false;
    for (let k = 0; k < SPIRAL.length && !found; k += 2) {
      const a = SPIRAL[k], b = SPIRAL[k + 1];
      const cx = spotX[i] + (b * goalFx - a * goalFy) * reach, cy = spotY[i] + (b * goalFy + a * goalFx) * reach;
      if (!fits(i, cx, cy) || !free(i, cx, cy)) continue;
      x = cx;
      y = cy;
      found = true;
    }
    if (!found) {
      // Nothing fits (the goal is in a place too small for the army): the nearest cell to the goal that is still
      // free for this unit, so the army fills the place and stands in the way out of it instead of piling up on the
      // goal. A cell too close to a spot for a large unit stays on offer to a smaller one
      fill ??= cellsFrom(goalCell);
      while (first < fill.length && taken[fill[first]]) first++;
      for (let k = first; k < fill.length && !found; k++) {
        const c = fill[k], [cx, cy] = center(c);
        if (taken[c] || !bodyFits(i, cx, cy) || !free(i, cx, cy)) continue;
        taken[c] = 1;
        x = cx;
        y = cy;
        found = true;
      }
      // Not even that (the goal is walled in with part of the army): its spot is where it stands now
      if (!found) {
        x = ux[i];
        y = uy[i];
      }
    }
    spotX[i] = x;
    spotY[i] = y;
    put(i);
  }
}

/** The open cells that can be walked to from cell `start`, nearest first by the number of steps. */
function cellsFrom(start: number): number[] {
  const seen = new Uint8Array(W * H), out = [start];
  seen[start] = 1;
  for (let k = 0; k < out.length; k++) {
    const c = out[k];
    for (let d = 0; d < 8; d++) {
      const n = c + DIRX[d] + DIRY[d] * W;
      if (seen[n] || block[n] || (d & 1 && !cornerFree(block, W, c, n))) continue;
      seen[n] = 1;
      out.push(n);
    }
  }
  return out;
}

/**
 * Whether a move from cell a to cell b is allowed: b open, and no cutting between two diagonal walls. A unit whose own
 * cell was just painted into a wall may move to any cell inside the outer ring, so it can walk out but never off the map.
 */
function canEnter(a: number, b: number): boolean {
  if (block[a]) {
    const x = b % W, y = (b / W) | 0;
    return x > 0 && y > 0 && x < W - 1 && y < H - 1;
  }
  if (block[b]) return false;
  return a === b || Math.abs(b - a) === 1 || Math.abs(b - a) === W || cornerFree(block, W, a, b);
}

function canMove(i: number, x: number, y: number): boolean {
  if (ground instanceof CrossingGround) return ground.lineReach(ux[i], uy[i], x, y, units[i].radius) === 1;
  return canEnter(cellAt(ux[i], uy[i]), cellAt(x, y));
}

/** Move unit i to (nx, ny), sliding along one axis when the full move is blocked. */
function tryMove(i: number, nx: number, ny: number): void {
  // As the position will be stored (in single precision): rounded only afterwards, a position just short of a cell
  // border could land on it, and the unit would stand in a wall
  nx = Math.fround(nx);
  ny = Math.fround(ny);
  if (canMove(i, nx, ny)) {
    ux[i] = nx;
    uy[i] = ny;
  } else if (ground instanceof CrossingGround) {
    // Slide along the deck edge or the bank, whichever direction the body can still move.
    const x = ux[i], y = uy[i];
    const along = (nx - x) * crossingDX + (ny - y) * crossingDY;
    const across = -(nx - x) * crossingDY + (ny - y) * crossingDX;
    const lx = Math.fround(x + along * crossingDX), ly = Math.fround(y + along * crossingDY);
    const sx = Math.fround(x - across * crossingDY), sy = Math.fround(y + across * crossingDX);
    if (canMove(i, lx, ly)) {
      ux[i] = lx;
      uy[i] = ly;
    } else if (canMove(i, sx, sy)) {
      ux[i] = sx;
      uy[i] = sy;
    }
  } else if (canMove(i, nx, uy[i])) ux[i] = nx;
  else if (canMove(i, ux[i], ny)) uy[i] = ny;
}

/** Whether unit i can walk straight to (x, y). */
const sees = (i: number, x: number, y: number): boolean => ground instanceof CrossingGround
  ? ground.lineReach(ux[i], uy[i], x, y, units[i].radius) === 1 : lineReach(ux[i], uy[i], x, y, CELL, W, stuck) === 1;

/** Unit i's speed on the ground it stands on, and the same when it keeps to the column's pace. */
const speedOf = (i: number): number => units[i].speed * (mud[cellAt(ux[i], uy[i])] ? MUD_SPEED : 1);
const paceOf = (i: number): number => Math.min(units[i].speed, armyPace) * (mud[cellAt(ux[i], uy[i])] ? MUD_SPEED : 1);

/**
 * One step of unit i towards the velocity (dvx, dvy): its own velocity changes by no more than its acceleration
 * allows, and it moves by that. What an obstacle takes off the move is taken off the velocity too.
 */
function drive(i: number, dvx: number, dvy: number): void {
  const a = ACCEL * units[i].speed * brisk[i] * DT;
  let ax = dvx - uvx[i], ay = dvy - uvy[i];
  const al = Math.hypot(ax, ay);
  if (al > a) {
    ax *= a / al;
    ay *= a / al;
  }
  const x0 = ux[i], y0 = uy[i];
  tryMove(i, x0 + (uvx[i] + ax) * DT, y0 + (uvy[i] + ay) * DT);
  uvx[i] = (ux[i] - x0) / DT;
  uvy[i] = (uy[i] - y0) / DT;
}

/**
 * One step of unit i towards (x, y), at most `sp` far, easing into the point. Where the straight
 * step is blocked, the unit slides along the obstacle at its full pace, not just by the part of the step that points
 * along it: creeping round a corner, it would be held back by the units already standing there.
 */
function walk(i: number, x: number, y: number, sp: number): void {
  const dx = x - ux[i], dy = y - uy[i], d = Math.hypot(dx, dy);
  if (d < 1e-3) {
    drive(i, 0, 0);
    return;
  }
  const top = sp / DT, v = Math.min(top, d / EASE + CREEP);
  // Along one axis: eased into the point's coordinate on it, so a slide does not carry the unit past the point
  const vx = Math.sign(dx) * Math.min(top, Math.abs(dx) / EASE + CREEP), vy = Math.sign(dy) * Math.min(top, Math.abs(dy) / EASE + CREEP);
  if (ground instanceof CrossingGround || canMove(i, ux[i] + (dx / d) * v * DT, uy[i] + (dy / d) * v * DT)) drive(i, (dx / d) * v, (dy / d) * v);
  else if (dx && canMove(i, ux[i] + vx * DT, uy[i])) drive(i, vx, 0);
  else if (dy && canMove(i, ux[i], uy[i] + vy * DT)) drive(i, 0, vy);
  else drive(i, 0, 0);
}

/**
 * One step of unit i on its own way to (tx, ty) (its spot at the goal, unless given), at most `sp` far: straight when
 * the line is clear, else for the furthest cell in sight on a local A* path, else along the flow field to the goal.
 */
function seek(i: number, sp: number, tx = spotX[i], ty = spotY[i]): void {
  if (sees(i, tx, ty)) {
    walk(i, tx, ty, sp);
    return;
  }
  const cell = cellAt(ux[i], uy[i]);
  const from = ground instanceof CrossingGround && block[cell]
    ? nearestCell(W, H, cell, 1, c => open(c) && sees(i, ...center(c))) : cell;
  if (tick - wayAt[i] >= REPATH || (hasWay[i] && Math.hypot(wayX[i] - ux[i], wayY[i] - uy[i]) < 2)) {
    wayAt[i] = tick;
    hasWay[i] = 0;
    if (pathfinder.find(W, H, from, cellAt(tx, ty), DETOUR, stepRules)) {
      // The path runs from the spot back to the unit: head for the furthest cell in plain sight
      for (let k = 0; k < pathfinder.length && !hasWay[i]; k++) {
        const [x, y] = center(pathfinder.path[k]);
        if (sees(i, x, y)) {
          wayX[i] = x;
          wayY[i] = y;
          hasWay[i] = 1;
        }
      }
    }
  }
  if (hasWay[i]) {
    walk(i, wayX[i], wayY[i], sp);
    return;
  }
  const dir = field ? field.dirs[from] : DIR_NONE;
  if (cell !== from) walk(i, ...center(from), sp);
  else if (dir !== DIR_NONE && dir !== DIR_HERE) walk(i, ...center(from + DIRX[dir] + DIRY[dir] * W), sp);
  else drive(i, 0, 0);
}

/** Unit i leaves the column (or has none) and walks to its spot on its own. */
function fallIn(i: number): void {
  grp[i] = -1;
  mode[i] = ARRIVE;
  best[i] = Infinity;
  since[i] = tick;
  // Spread the searches of units released together over the following steps
  wayAt[i] = tick - REPATH + (i % REPATH);
  hasWay[i] = 0;
}

/** One step of unit i as a member of its march: the march system says whether it keeps its place, finds its own way, or leaves. */
function marchStep(i: number): void {
  // No way to the goal from where the unit stands (a wall was closed between it and the column): it leaves the march
  // and stays, and the column does not wait for it
  if (noWay(ux[i], uy[i])) {
    halt(i);
    return;
  }
  const full = speedOf(i);
  const what = steerMember(ground, marches[grp[i]], RULES, rowOf[i], colOf[i], lat[i], ux[i], uy[i], spotX[i], spotY[i], full, full, false);
  apart[i] = STEER.apart ? 1 : 0;
  inRank[i] = what === STEER_KEEP && !STEER.apart ? 1 : 0;
  if (what === STEER_LEAVE) {
    fallIn(i);
    arriveStep(i);
  } else if (what === STEER_KEEP) {
    let dvx = STEER.vx, dvy = STEER.vy;
    if (dvx || dvy) {
      // On the move in its place it sways about it, each unit at its own rhythm
      swayAt[i] += SWAY_TURN * brisk[i] * DT;
      dvx += Math.cos(swayAt[i]) * SWAY;
      dvy += Math.sin(swayAt[i]) * SWAY;
    }
    drive(i, dvx, dvy);
  } else if (what === STEER_APART) {
    // Cut off from its place and its rank, a unit makes for its place by a way round (or for the middle of its rank,
    // when the place itself is in a wall), and only where neither can be stood on for its spot at the goal. It runs
    // to catch up with a place ahead of it (along the column's direction there), but keeps to the column's pace
    // otherwise: it must not run on ahead of the column
    const ahead = (SLOT.x - ux[i]) * SLOT.hx + (SLOT.y - uy[i]) * SLOT.hy > 0;
    const sp = (ahead ? STEER.speed : paceOf(i)) * DT;
    if (ground.standable(SLOT.x, SLOT.y)) seek(i, sp, SLOT.x, SLOT.y);
    else if (ground.standable(SLOT.cx, SLOT.cy)) seek(i, sp, SLOT.cx, SLOT.cy);
    else seek(i, sp);
  }
  // The remaining answers cannot come up here: to act as if it had no march (nothing fights and no cell is barred),
  // and to walk on ahead of its place (no unit ever has an opponent)
}

/** Unit i stays where it is: it has no march, and its spot is where it stands. */
function halt(i: number): void {
  grp[i] = -1;
  mode[i] = IDLE;
  uvx[i] = uvy[i] = 0;
}

/** One step of unit i towards its spot on its own. */
function arriveStep(i: number): void {
  const d = Math.hypot(spotX[i] - ux[i], spotY[i] - uy[i]);
  if (d < 0.5) {
    ux[i] = spotX[i];
    uy[i] = spotY[i];
    uvx[i] = uvy[i] = 0;
    mode[i] = HOME;
    return;
  }
  if (d < best[i] - 1) {
    best[i] = d;
    since[i] = tick;
  } else if (tick - since[i] > GIVE_UP) {
    halt(i);
    return;
  }
  // No faster than the column marched: a unit released at the goal would otherwise sprint the last steps to its spot
  seek(i, paceOf(i) * DT);
}

/** Advance one fixed step. */
export function step(): void {
  tick++;
  ground.tick = tick;
  ff.maintain(tick);
  // Requesting the field every step keeps it in use (refreshed after edits, never evicted)
  if (goalCell >= 0) field = ff.get(goalCell, 0, tick, () => Int32Array.of(goalCell));
  // The spots follow an edit once the refreshed field is in, so painting a long wall fits them once, not at every cell
  if (spotsDirty && settled()) {
    spotsDirty = false;
    if (planned && stranded) {
      // The march ended because the way was closed: now that the map has changed the army is ordered to its goal
      // again, to march as a column if there is a way. If there is none the new march ends below, before anybody moves
      order(orderX, orderY, faceX, faceY);
    } else if (planned) {
      fitSpots();
      for (let i = 0; i < N; i++) if (grp[i] < 0 && Math.hypot(spotX[i] - ux[i], spotY[i] - uy[i]) >= 0.5) fallIn(i);
      // The column takes the new route at once, as one body: left to find out at the obstacle that its route is
      // closed, part of it would already have gone another way
      retake(false);
    }
  }
  // No way to the goal from where the column's probe stands (the goal is walled in): the march is over, and the units
  // stay where they are
  if (march && marching() && !march.tail && noWay(march.px, march.py)) {
    march.alive = false;
    stranded = true;
    for (let i = 0; i < N; i++) if (grp[i] >= 0) halt(i);
  }
  updateMarches(marches, () => ground, members, RULES, DT, tick);
  buckets.build(N, ux, uy, alive);
  inRank.fill(0);
  for (let i = 0; i < N; i++) {
    if (grp[i] >= 0) marchStep(i);
    else if (mode[i] === ARRIVE) arriveStep(i);
  }
  // Push apart overlapping units, looking only at nearby buckets. A unit on its spot stands firm; where several
  // overlaps add up, the push is no longer than the deepest of them, so nobody is thrown past the gap. Two units
  // keeping their places in the column do not push each other: in a narrow place the march system puts places closer
  // than the units are wide, and pushing would only make both tremble about them
  for (let i = 0; i < N; i++) {
    if (mode[i] === HOME) continue;
    const ri = units[i].radius;
    let px = 0, py = 0, deepest = 0;
    buckets.forEachNear(ux[i], uy[i], ri + 10, j => {
      // Nor does a unit on its spot push one walking to its own: the spots are clear of each other, and the way to
      // one often leads between units already standing closer together than the unit is wide, which would hold it
      // there, short of its spot
      if (j === i || (inRank[i] && inRank[j]) || (mode[i] === ARRIVE && mode[j] === HOME)) return;
      const rr = ri + units[j].radius;
      let ox = ux[i] - ux[j], oy = uy[i] - uy[j];
      let d2 = ox * ox + oy * oy;
      if (d2 >= rr * rr) return;
      if (d2 === 0) {
        // Exactly on top of each other: separate in a direction fixed by the indices
        ox = ((i % 7) - 3) * 0.1 || 0.1;
        oy = ((i % 5) - 2) * 0.1;
        d2 = ox * ox + oy * oy;
      }
      const dd = Math.sqrt(d2);
      const share = (rr - dd) * (mode[j] === HOME ? 1 : 0.5);
      px += (ox / dd) * share;
      py += (oy / dd) * share;
      if (share > deepest) deepest = share;
    });
    const l = Math.hypot(px, py);
    if (!l) continue;
    const push = (Math.min(l, deepest) / l) * (mode[i] === IDLE ? PUSH : PUSH_MOVING);
    tryMove(i, ux[i] + px * push, uy[i] + py * push);
  }
  for (let i = 0; i < N; i++) {
    if (mode[i] !== IDLE) continue;
    spotX[i] = ux[i];
    spotY[i] = uy[i];
  }
  vis.fill(0);
  stamped.fill(0);
  for (let i = 0; i < N; i++) stampDisc(vis, stamped, W, H, (ux[i] / CELL) | 0, (uy[i] / CELL) | 0, units[i].sight);
}

// ---- Local A* ----
/** The path from cell `start` to cell `goal` within `limit` cells (start first), or null. */
export function localPath(start: number, goal: number, limit: number): number[] | null {
  if (!pathfinder.find(W, H, start, goal, limit, stepRules)) return null;
  return Array.from(pathfinder.path.subarray(0, pathfinder.length)).reverse();
}

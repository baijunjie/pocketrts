/**
 * The demo world: an editable map and a small army, advanced in fixed steps. Units follow a shared flow field, form
 * ranks on arrival and push apart through a bucket grid. Movement is deliberately simple (straight steps with wall
 * sliding and the corner rule): the point is the grid algorithms, not unit behaviour. No DOM here; `main.ts` draws it.
 */
import {
  BucketGrid, chamferDistance, cornerFree, DIR_HERE, DIR_NONE, DIRX, DIRY, FlowFields, lineFormation, lineReach,
  LocalPathfinder, nearestCell, stampDisc, type FlowField, type FormationUnit,
} from '@pocketrts/grid';
import { RNG } from '@pocketrts/determinism';

export const W = 72, H = 44, CELL = 16;
const COST_PLAIN = 10, COST_MUD = 30;
/** Extra cost of a cell next to a wall, so routes keep a little distance instead of scraping along walls. */
const COST_HUG = 7;

export interface UnitClass extends FormationUnit {
  name: string;
  /** Field-of-view radius in cells. */
  sight: number;
  color: string;
}
export const CLASSES: UnitClass[] = [
  { name: 'Cavalry', row: 0, radius: 6, speed: 5, sight: 7, color: '#ef4444' },
  { name: 'Infantry', row: 1, radius: 4.5, speed: 3.4, sight: 5, color: '#3b82f6' },
  { name: 'Archers', row: 2, radius: 4.5, speed: 3, sight: 6, color: '#22c55e' },
  { name: 'Siege engines', row: 3, radius: 8, speed: 2.6, sight: 4, color: '#a855f7' },
];
const ARMY = [24, 70, 40, 8];

// ---- Map ----
export const cost = new Uint16Array(W * H);
export const block = new Uint8Array(W * H);
export const mud = new Uint8Array(W * H);
/** Distance from each cell to the nearest wall. */
export let dist: Float32Array = new Float32Array(W * H);
/** Step rules shared by the flow-field layer and local A* */
const rules = { canStep: () => true, canStepDiag: (a: number, b: number) => cornerFree(block, W, a, b) };

export type CellKind = 'wall' | 'mud' | 'plain';

/** Set one cell; the outermost ring always stays wall. Call `mapChanged` after a batch of edits. */
export function setCell(x: number, y: number, kind: CellKind): void {
  const c = y * W + x;
  const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
  const k = edge ? 'wall' : kind;
  block[c] = k === 'wall' ? 1 : 0;
  mud[c] = k === 'mud' ? 1 : 0;
}

/** Recompute costs and the distance field from walls and mud, and invalidate the flow fields. */
export function mapChanged(): void {
  for (let c = 0; c < W * H; c++) {
    if (block[c]) {
      cost[c] = 0;
      continue;
    }
    let hug = false;
    const x = c % W, y = (c / W) | 0;
    for (let d = 0; d < 8 && !hug; d++) hug = block[(y + DIRY[d]) * W + x + DIRX[d]] === 1;
    cost[c] = (mud[c] ? COST_MUD : COST_PLAIN) + (hug ? COST_HUG : 0);
  }
  dist = chamferDistance(block, W, H);
  ff?.invalidate();
}

function buildMap(): void {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) setCell(x, y, 'plain');
  const wall = (x0: number, y0: number, x1: number, y1: number): void => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) setCell(x, y, 'wall');
  };
  wall(24, 4, 25, 30);
  wall(46, 14, 47, 39);
  wall(8, 30, 20, 31);
  // A one-cell diagonal wall: closed, because no step may cut between two diagonal walls (cornerFree)
  for (let k = 0; k < 9; k++) setCell(52 + k, 4 + k, 'wall');
  for (let y = 18; y <= 26; y++) for (let x = 30; x <= 40; x++) setCell(x, y, 'mud');
  mapChanged();
}

// ---- Units ----
export let ff: FlowFields;
export let tick = 0;
export const N = ARMY.reduce((a, b) => a + b, 0);
export const ux = new Float32Array(N), uy = new Float32Array(N);
const alive = new Uint8Array(N).fill(1);
export const ucls = new Uint8Array(N);
/** Each unit's formation spot. */
export const spotX = new Float32Array(N), spotY = new Float32Array(N);
const buckets = new BucketGrid(Math.ceil((W * CELL) / 32), Math.ceil((H * CELL) / 32), 32, N);
/** The goal cell of the current order, or -1. */
export let goalCell = -1;
export let field: FlowField | null = null;
/** Cells each unit's field of view reveals (rebuilt every step). */
export const vis = new Uint8Array(W * H);
const stamped = new Uint8Array(W * H);

export const cellAt = (x: number, y: number): number => ((y / CELL) | 0) * W + ((x / CELL) | 0);
export const center = (c: number): [number, number] => [((c % W) + 0.5) * CELL, (((c / W) | 0) + 0.5) * CELL];

/** New flow-field cache with this per-step search budget (the current order keeps its goal). */
export function setBudget(budget: number): void {
  ff = new FlowFields(W, H, [{ cost, ...rules }], { budget });
  field = goalCell >= 0 ? ff.get(goalCell, 0, tick, () => Int32Array.of(goalCell)) : null;
}

function placeArmy(): void {
  const rng = new RNG(2024);
  let i = 0;
  for (let k = 0; k < CLASSES.length; k++) {
    for (let j = 0; j < ARMY[k]; j++, i++) {
      ucls[i] = k;
      let c: number;
      do c = rng.int(3, 18) + rng.int(3, 26) * W; while (block[c]);
      ux[i] = spotX[i] = (c % W) * CELL + rng.range(2, CELL - 2);
      uy[i] = spotY[i] = ((c / W) | 0) * CELL + rng.range(2, CELL - 2);
    }
  }
  goalCell = -1;
  field = null;
}

/** The starting map and army. */
export function reset(budget: number): void {
  buildMap();
  placeArmy();
  setBudget(budget);
}

/** Order every unit to (x, y), ranks facing (fx, fy) (zero: the direction of travel). */
export function order(x: number, y: number, fx: number, fy: number): void {
  const c = nearestCell(W, H, cellAt(x, y), 12, k => !block[k]);
  if (block[c]) return;
  goalCell = c;
  field = ff.get(c, 0, tick, () => Int32Array.of(c));
  let cx = 0, cy = 0;
  for (let i = 0; i < N; i++) {
    cx += ux[i];
    cy += uy[i];
  }
  const [gx, gy] = center(c);
  if (fx === 0 && fy === 0) {
    fx = gx - cx / N;
    fy = gy - cy / N;
  }
  const units = Array.from(ucls, k => CLASSES[k]);
  const positions = Array.from({ length: N }, (_, i) => ({ x: ux[i], y: uy[i] }));
  const f = lineFormation(units, gx, gy, fx, fy, positions);
  for (let i = 0; i < N; i++) {
    let sx = f.sx[i], sy = f.sy[i];
    const inside = sx >= 0 && sy >= 0 && sx < W * CELL && sy < H * CELL;
    // Spots off the map or in a wall move to the nearest open cell
    if (!inside || block[cellAt(sx, sy)]) [sx, sy] = center(nearestCell(W, H, inside ? cellAt(sx, sy) : c, 8, k => !block[k]));
    spotX[i] = sx;
    spotY[i] = sy;
  }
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

/** Move unit i to (nx, ny), sliding along one axis when the full move is blocked. */
function tryMove(i: number, nx: number, ny: number): void {
  const from = cellAt(ux[i], uy[i]);
  if (canEnter(from, cellAt(nx, ny))) {
    ux[i] = nx;
    uy[i] = ny;
  } else if (canEnter(from, cellAt(nx, uy[i]))) ux[i] = nx;
  else if (canEnter(from, cellAt(ux[i], ny))) uy[i] = ny;
}

const stuck = (_a: number, b: number): boolean => block[b] !== 0;

/** Advance one fixed step. */
export function step(): void {
  tick++;
  ff.maintain(tick);
  // Requesting the field every step keeps it in use (refreshed after edits, never evicted)
  if (goalCell >= 0) field = ff.get(goalCell, 0, tick, () => Int32Array.of(goalCell));
  buckets.build(N, ux, uy, alive);
  for (let i = 0; i < N; i++) {
    const cls = CLASSES[ucls[i]];
    let wx = spotX[i] - ux[i], wy = spotY[i] - uy[i];
    const d = Math.hypot(wx, wy);
    if (d < 1) continue;
    // Near its spot with a clear line: go straight. Otherwise follow the shared field, or head straight for the spot
    // while the field has not reached this cell yet
    if (field && !(d < 160 && lineReach(ux[i], uy[i], spotX[i], spotY[i], CELL, W, stuck) === 1)) {
      const dir = field.dirs[cellAt(ux[i], uy[i])];
      if (dir !== DIR_NONE && dir !== DIR_HERE) {
        const [cx, cy] = center(cellAt(ux[i], uy[i]) + DIRX[dir] + DIRY[dir] * W);
        wx = cx - ux[i];
        wy = cy - uy[i];
      }
    }
    const l = Math.hypot(wx, wy) || 1;
    const sp = Math.min(cls.speed * (mud[cellAt(ux[i], uy[i])] ? 0.45 : 1), d);
    tryMove(i, ux[i] + (wx / l) * sp, uy[i] + (wy / l) * sp);
  }
  // Push apart overlapping units, looking only at nearby buckets
  for (let i = 0; i < N; i++) {
    const ri = CLASSES[ucls[i]].radius;
    let px = 0, py = 0;
    buckets.forEachNear(ux[i], uy[i], ri + 10, j => {
      if (j === i) return;
      const rr = ri + CLASSES[ucls[j]].radius;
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
      const push = (rr - dd) / 2 / dd;
      px += ox * push;
      py += oy * push;
    });
    if (px || py) tryMove(i, ux[i] + px * 0.5, uy[i] + py * 0.5);
  }
  vis.fill(0);
  stamped.fill(0);
  for (let i = 0; i < N; i++) stampDisc(vis, stamped, W, H, (ux[i] / CELL) | 0, (uy[i] / CELL) | 0, CLASSES[ucls[i]].sight);
}

// ---- Local A* ----
const pathfinder = new LocalPathfinder(2000);

/** The path from cell `start` to cell `goal` within `limit` cells (start first), or null. */
export function localPath(start: number, goal: number, limit: number): number[] | null {
  if (!pathfinder.find(W, H, start, goal, limit, { block, ...rules })) return null;
  return Array.from(pathfinder.path.subarray(0, pathfinder.length)).reverse();
}

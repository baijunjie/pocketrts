/**
 * The demo map: a grid of walls and mud, the movement costs derived from them, and the preset maps. No DOM here.
 */
import { chamferDistance, ringChain, stepCells } from '@pocketrts/grid';
import { RNG } from '@pocketrts/determinism';

export const W = 72, H = 44, CELL = 16;
const COST_PLAIN = 10, COST_MUD = 30;
/**
 * Extra cost of a cell one, two, three, four and five cells from a wall: next to a wall a cell costs five times a
 * plain one. Routes then run down the middle of a way up to ten cells wide and round a wall end in a wide curve,
 * which a formation can follow, instead of scraping along walls and turning on the spot.
 */
const COST_NEAR = [40, 32, 24, 16, 8];

/** Flow-field cost of entering each cell (0 = wall). */
export const cost = new Uint16Array(W * H);
/** The same without mud or the extra cost near walls: a field over it gives the shortest way in cells. */
export const flat = new Uint16Array(W * H);
export const block = new Uint8Array(W * H);
export const mud = new Uint8Array(W * H);

/** The cells every preset keeps open, where the army starts: x0, y0, x1, y1. */
export const SPAWN = [3, 3, 18, 26] as const;

export type CellKind = 'wall' | 'mud' | 'plain';

export const cellAt = (x: number, y: number): number => ((y / CELL) | 0) * W + ((x / CELL) | 0);
export const center = (c: number): [number, number] => [((c % W) + 0.5) * CELL, (((c / W) | 0) + 0.5) * CELL];

/** Set one cell; the outermost ring always stays wall. Call `refreshMap` after a batch of edits. */
export function setCell(x: number, y: number, kind: CellKind): void {
  const c = y * W + x;
  const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
  const k = edge ? 'wall' : kind;
  block[c] = k === 'wall' ? 1 : 0;
  mud[c] = k === 'mud' ? 1 : 0;
}

/** Recompute the costs from walls and mud. */
export function refreshMap(): void {
  const dist = chamferDistance(block, W, H);
  for (let c = 0; c < W * H; c++) {
    flat[c] = block[c] ? 0 : COST_PLAIN;
    cost[c] = block[c] ? 0 : (mud[c] ? COST_MUD : COST_PLAIN) + (COST_NEAR[Math.round(dist[c]) - 1] ?? 0);
  }
}

// ---- Presets ----
function rect(x0: number, y0: number, x1: number, y1: number, kind: CellKind): void {
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) setCell(x, y, kind);
}

function disc(cx: number, cy: number, r: number, kind: CellKind): void {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      if (x > 0 && y > 0 && x < W - 1 && y < H - 1 && (x - cx) ** 2 + (y - cy) ** 2 <= r * r + 1) setCell(x, y, kind);
    }
  }
}

export interface MapPreset {
  id: string;
  name: string;
  paint(): void;
  /** Where the army stands in formation, facing east, when the map is loaded, in cells; else the middle of the starting place. */
  start?: readonly [number, number];
}

export const MAPS: readonly MapPreset[] = [
  {
    id: 'mixed',
    name: 'Walls, gates and mud',
    paint() {
      // Two long walls, each with a narrow gate and an open end: the field picks whichever way is shorter
      rect(24, 1, 25, 32, 'wall');
      rect(24, 12, 25, 14, 'plain');
      rect(46, 14, 47, 42, 'wall');
      rect(46, 34, 47, 35, 'plain');
      rect(8, 30, 20, 31, 'wall');
      rect(30, 18, 40, 26, 'mud');
      // A one-cell diagonal wall: closed, because no step may cut between two diagonal walls (cornerFree)
      setCell(52, 4, 'wall');
      for (const [x, y] of stepCells(52, 4, 60, 12)) setCell(x, y, 'wall');
      // A pocket open to the west: walking straight at a goal behind it leads into a dead end, the field goes round
      rect(56, 20, 65, 20, 'wall');
      rect(65, 20, 65, 30, 'wall');
      rect(56, 30, 65, 30, 'wall');
      for (const [x, y] of [[33, 8], [37, 12], [41, 6], [34, 34], [39, 38], [30, 38]]) setCell(x, y, 'wall');
    },
  },
  {
    id: 'fortress',
    name: 'Fortress',
    paint() {
      // A closed one-cell wall through eight corners, then three gates cut into its straight sides
      const ring = ringChain([32, 8, 54, 8, 62, 16, 62, 28, 54, 36, 32, 36, 26, 30, 26, 14]);
      for (let k = 0; k < ring.length; k += 2) setCell(ring[k], ring[k + 1], 'wall');
      rect(26, 21, 26, 23, 'plain');
      rect(62, 21, 62, 22, 'plain');
      rect(42, 8, 44, 8, 'plain');
      rect(41, 19, 46, 24, 'wall');
      rect(33, 14, 36, 16, 'wall');
      rect(50, 27, 54, 29, 'wall');
      rect(20, 18, 23, 26, 'mud');
    },
  },
  {
    id: 'river',
    name: 'River, bridges and a ford',
    paint() {
      // The river is impassable; it winds as a triangle wave so its banks are diagonal chains
      for (let y = 1; y < H - 1; y++) {
        const xc = 36 + Math.abs(((y + 5) % 20) - 10) - 5;
        rect(xc - 1, y, xc + 1, y, 'wall');
      }
      // A narrow bridge, a wide bridge and a muddy ford in between: slower ground, but a shorter way for some goals
      rect(28, 7, 44, 8, 'plain');
      rect(28, 30, 44, 34, 'plain');
      for (let y = 18; y <= 21; y++) for (let x = 28; x <= 44; x++) if (block[y * W + x]) setCell(x, y, 'mud');
      rect(52, 10, 53, 22, 'wall');
      rect(58, 26, 66, 27, 'wall');
    },
  },
  {
    id: 'rocks',
    name: 'Boulder field',
    paint() {
      const rng = new RNG(7);
      for (let k = 0; k < 4; k++) disc(rng.int(26, 64), rng.int(6, 38), rng.int(3, 4), 'mud');
      for (let k = 0; k < 36; k++) disc(rng.int(23, 67), rng.int(3, 40), rng.int(0, 2), 'wall');
    },
  },
  {
    id: 'corridor',
    name: 'Winding corridor',
    paint() {
      // Walls reaching alternately from the top and the bottom leave one long way through
      rect(22, 1, 23, 34, 'wall');
      rect(34, 9, 35, 42, 'wall');
      rect(46, 1, 47, 36, 'wall');
      rect(58, 7, 59, 42, 'wall');
      rect(36, 24, 41, 25, 'wall');
      rect(48, 14, 57, 20, 'mud');
    },
  },
  {
    id: 'gates',
    name: 'Several gates',
    start: [13, 22],
    paint() {
      // One wall with more gates than a column has use for, two and three cells wide and unevenly spaced: a column
      // wider than a gate folds through the one on its route
      rect(35, 1, 36, 42, 'wall');
      for (const [y0, y1] of [[3, 4], [8, 10], [14, 15], [19, 21], [24, 26], [30, 31], [35, 37], [40, 41]]) rect(35, y0, 36, y1, 'plain');
    },
  },
  {
    id: 'streets',
    name: 'Parallel streets',
    start: [13, 20],
    paint() {
      // A block with four streets through it onto the same ground: a short one where the block is thin, a wide and a
      // narrow one straight through, and one that dips south on its way, twice as long. The ground on either side
      // is deep enough for the army to stand in column
      rect(28, 15, 42, 42, 'wall');
      rect(32, 1, 38, 14, 'wall');
      rect(32, 7, 38, 9, 'plain');
      rect(28, 18, 42, 21, 'plain');
      rect(28, 27, 42, 28, 'plain');
      rect(28, 33, 32, 35, 'plain');
      rect(30, 33, 32, 41, 'plain');
      rect(30, 39, 40, 41, 'plain');
      rect(38, 33, 40, 41, 'plain');
      rect(38, 33, 42, 35, 'plain');
    },
  },
  {
    id: 'pillars',
    name: 'Pillars in the way',
    start: [13, 22],
    paint() {
      // Pillars in open ground, one of them right on the route: a rank's wings pass a small one on either side
      for (const [x, y] of [[31, 15], [31, 28], [35, 21], [39, 13], [39, 26], [43, 18], [43, 31]]) rect(x, y, x + 1, y + 1, 'wall');
    },
  },
  { id: 'open', name: 'Open field', paint() {} },
];

/** Replace the whole map by a preset (an unknown id gives the first one). */
export function paintMap(id: string): void {
  rect(0, 0, W - 1, H - 1, 'plain');
  (MAPS.find(m => m.id === id) ?? MAPS[0]).paint();
  refreshMap();
}

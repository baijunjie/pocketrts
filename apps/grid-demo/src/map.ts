/**
 * The demo map: a grid of walls and mud, the movement costs derived from them, and the preset maps. No DOM here.
 * `GridMap` is one such grid of any size (the scenario lab in `apps/march-lab` builds its own maps with it); the grid
 * demo uses one of 72 × 44 cells, `map`. Showcase terrain changes belong in `MAPS`. The shared grid
 * and cost constants also govern the lab's regression checksums.
 */
import { chamferDistance, cornerFree, DIRX, DIRY } from '@pocketrts/grid';
import { RNG } from '@pocketrts/determinism';

export const CELL = 16;
const COST_PLAIN = 10, COST_MUD = 30;
/**
 * Extra cost one to five cells from a wall. Prefer room to turn where
 * available, but discount clearance that neither side can offer.
 */
const COST_NEAR = [40, 32, 24, 16, 8];

/**
 * Measure how persistently each cell is flanked by walls. A single
 * corner leaves room to swing out. In a long confined stretch, charging
 * full clearance on every step can send a file far out of its way.
 */
function enclosure(block: Uint8Array, w: number, h: number, dist: Float32Array): Float32Array {
  const extent = COST_NEAR.length, n = w * h;
  const across = new Float32Array(n), pressure = new Float32Array(n);
  for (const stride of [1, w]) {
    // The solid outer ring stops both searches before the row or column ends.
    for (let c = 0; c < n; c++) {
      if (block[c]) continue;
      let l = 1, r = 1;
      while (l <= extent && !block[c - stride * l]) l++;
      while (r <= extent && !block[c + stride * r]) r++;
      across[c] = Math.min(1, (COST_NEAR[Math.max(l, r) - 1] ?? 0) / COST_NEAR[2]);
    }
    const step = stride === 1 ? w : 1;
    for (let c = 0; c < n; c++) {
      if (!across[c]) continue;
      const pos = step === 1 ? c % w : Math.floor(c / w), size = step === 1 ? w : h;
      let sum = 0;
      for (let k = Math.max(1 - extent, -pos); k <= Math.min(extent - 1, size - 1 - pos); k++) sum += across[c + k * step];
      pressure[c] = Math.max(pressure[c], sum / (2 * extent - 1));
    }
  }

  measureBends(block, w, dist, pressure);
  return pressure;
}

// A passage can turn before either straight scan sees its full length.
function measureBends(block: Uint8Array, w: number, dist: Float32Array, pressure: Float32Array): void {
  const extent = COST_NEAR.length, n = block.length;
  // Count reachable cells on each side, using the field's diagonal rule.
  // A single open side is enough to swing wide around an isolated corner.
  const span = 2 * extent + 1, half = extent * span;
  const narrow = 0.41, open = 0.6;
  const queue = new Int32Array(span * span), seen = new Int32Array(n);
  cells: for (let c = 0; c < n; c++) {
    if (block[c] || pressure[c] === 1 || Math.round(dist[c]) > extent) continue;
    const x = c % w, y = Math.floor(c / w);
    let head = 0, end = 1, west = 0, east = 0, north = 0, south = 0;
    seen[c] = c;
    queue[0] = c;
    for (let k = 0; k < extent; k++) {
      const stop = end;
      while (head < stop) {
        const from = queue[head++];
        for (let d = 0; d < 8; d++) {
          const to = from + DIRX[d] + DIRY[d] * w;
          if (block[to] || seen[to] === c || ((d & 1) && !cornerFree(block, w, from, to))) continue;
          seen[to] = c;
          queue[end++] = to;
          const tx = to % w, ty = Math.floor(to / w);
          if (tx < x) west++;
          if (tx > x) east++;
          if (ty < y) north++;
          if (ty > y) south++;
          if (Math.max(west, east, north, south) >= open * half) continue cells;
        }
      }
    }
    // Ease the penalty as the best side falls from 60% reachable
    // to 41%. Keep the straight measurement for long, even passages.
    const share = Math.max(west, east, north, south) / half;
    pressure[c] = Math.max(pressure[c], Math.min(1, (open - share) / (open - narrow)));
  }
}

export type CellKind = 'wall' | 'mud' | 'plain';

/** A grid of walls and mud, `w` × `h` cells of `CELL` world units, with its movement costs. */
export class GridMap {
  /** Flow-field cost of entering each cell (0 = wall). */
  readonly cost: Uint16Array;
  /** The same without mud or the extra cost near walls: a field over it gives the shortest way in cells. */
  readonly flat: Uint16Array;
  readonly block: Uint8Array;
  readonly mud: Uint8Array;

  constructor(readonly w: number, readonly h: number) {
    this.cost = new Uint16Array(w * h);
    this.flat = new Uint16Array(w * h);
    this.block = new Uint8Array(w * h);
    this.mud = new Uint8Array(w * h);
  }

  readonly cellAt = (x: number, y: number): number => ((y / CELL) | 0) * this.w + ((x / CELL) | 0);
  readonly center = (c: number): [number, number] => [((c % this.w) + 0.5) * CELL, (((c / this.w) | 0) + 0.5) * CELL];

  /** Set one cell; the outermost ring always stays wall. Call `refresh` after a batch of edits. */
  readonly setCell = (x: number, y: number, kind: CellKind): void => {
    const c = y * this.w + x;
    const edge = x === 0 || y === 0 || x === this.w - 1 || y === this.h - 1;
    const k = edge ? 'wall' : kind;
    this.block[c] = k === 'wall' ? 1 : 0;
    this.mud[c] = k === 'mud' ? 1 : 0;
  };

  /** Recompute the costs from walls and mud. */
  readonly refresh = (): void => {
    const { w, h, block, mud, flat, cost } = this;
    const dist = chamferDistance(block, w, h), pressure = enclosure(block, w, h, dist);
    for (let c = 0; c < w * h; c++) {
      flat[c] = block[c] ? 0 : COST_PLAIN;
      const margin = COST_NEAR[Math.round(dist[c]) - 1] ?? 0;
      // A brief squeeze earns little discount. Keep a tenth of the
      // margin even at full pressure so paths still favour the middle.
      const p = pressure[c] * pressure[c];
      cost[c] = block[c] ? 0 : (mud[c] ? COST_MUD : COST_PLAIN) + Math.round(margin * (1 - 0.9 * p * p));
    }
  };

  /** Set every cell of a rectangle, corners included. */
  rect(x0: number, y0: number, x1: number, y1: number, kind: CellKind): void {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) this.setCell(x, y, kind);
  }

  /** Set every cell of a disc of radius r cells, inside the outer ring. */
  disc(cx: number, cy: number, r: number, kind: CellKind): void {
    for (let y = cy - r; y <= cy + r; y++) {
      for (let x = cx - r; x <= cx + r; x++) {
        if (x > 0 && y > 0 && x < this.w - 1 && y < this.h - 1 && (x - cx) ** 2 + (y - cy) ** 2 <= r * r + 1) this.setCell(x, y, kind);
      }
    }
  }
}

/** The cells every preset keeps open, where the army starts: x0, y0, x1, y1. */
export const SPAWN = [3, 3, 18, 26] as const;

export interface MapPreset {
  id: string;
  name: string;
  paint(m: GridMap): void;
  /** Where the army stands in formation, facing east, when the map is loaded, in cells; else the middle of the starting place. */
  start?: readonly [number, number];
}

/** Starting centre in cells, shared by the interactive demo and its scripted replays. */
export function presetStart(preset: MapPreset): readonly [number, number] {
  return preset.start ?? [(SPAWN[0] + SPAWN[2] + 1) / 2, (SPAWN[1] + SPAWN[3] + 1) / 2];
}

/** Inclusive rows of the openings in Several gates. */
export const GATE_ROWS = [[3, 4], [8, 10], [14, 15], [19, 21], [24, 26], [30, 31], [35, 37], [40, 41]] as const;

interface DemoPreset extends MapPreset {
  demoGoal: {
    cell: readonly [column: number, row: number];
    facing: readonly [x: number, y: number];
  };
}

export const MAPS: readonly DemoPreset[] = [
  {
    id: 'gates',
    name: 'Several gates',
    demoGoal: { cell: [56, 23], facing: [1, 0] },
    start: [13, 22],
    paint(m) {
      // One wall with many gates two and three cells wide, two or three cells of wall between them: the short pieces
      // of wall lie under the column's lane like trees, and the column goes through the gates within its width side
      // by side
      m.rect(35, 1, 36, 42, 'wall');
      for (const [y0, y1] of GATE_ROWS) m.rect(35, y0, 36, y1, 'plain');
    },
  },
  {
    id: 'streets',
    name: 'Parallel streets',
    demoGoal: { cell: [58, 18], facing: [1, 0] },
    start: [13, 20],
    paint(m) {
      // A block with four streets through it onto the same ground: a short one where the block is thin, a wide and a
      // narrow one straight through, and one that dips south on its way, twice as long. The ground on either side
      // is deep enough for the army to stand in column
      m.rect(28, 15, 42, 42, 'wall');
      m.rect(32, 1, 38, 14, 'wall');
      m.rect(32, 7, 38, 9, 'plain');
      m.rect(28, 18, 42, 21, 'plain');
      m.rect(28, 27, 42, 28, 'plain');
      m.rect(28, 33, 32, 35, 'plain');
      m.rect(30, 33, 32, 41, 'plain');
      m.rect(30, 39, 40, 41, 'plain');
      m.rect(38, 33, 40, 41, 'plain');
      m.rect(38, 33, 42, 35, 'plain');
    },
  },
  {
    id: 'river',
    name: 'River, bridges and a ford',
    demoGoal: { cell: [57, 32], facing: [1, 0] },
    paint(m) {
      // The river is impassable; it winds as a triangle wave so its banks are diagonal chains
      for (let y = 1; y < m.h - 1; y++) {
        const xc = 36 + Math.abs(((y + 5) % 20) - 10) - 5;
        m.rect(xc - 1, y, xc + 1, y, 'wall');
      }
      // A narrow bridge, a wide bridge and a muddy ford in between: slower ground, but a shorter way for some goals
      m.rect(28, 7, 44, 8, 'plain');
      m.rect(28, 30, 44, 34, 'plain');
      for (let y = 18; y <= 21; y++) for (let x = 28; x <= 44; x++) if (m.block[y * m.w + x]) m.setCell(x, y, 'mud');
    },
  },
  {
    id: 'corridor',
    name: 'Winding corridor',
    demoGoal: { cell: [35, 25], facing: [1, 0] },
    paint(m) {
      // Leave 27 cells west of the first wall for the full column. The four walls alternate
      // from the top and bottom to leave one winding way through.
      m.rect(28, 1, 29, 34, 'wall');
      m.rect(40, 9, 41, 42, 'wall');
      m.rect(52, 1, 53, 36, 'wall');
      m.rect(64, 7, 65, 42, 'wall');
      m.rect(54, 14, 63, 20, 'mud');
    },
  },
  {
    id: 'rocks',
    name: 'Boulder field',
    demoGoal: { cell: [58, 14], facing: [1, 0] },
    paint(m) {
      const rng = new RNG(7);
      for (let k = 0; k < 4; k++) m.disc(rng.int(26, 64), rng.int(6, 38), rng.int(3, 4), 'mud');
      for (let k = 0; k < 36; k++) m.disc(rng.int(23, 67), rng.int(3, 40), rng.int(0, 2), 'wall');
      m.rect(24, 25, 25, 26, 'wall');
    },
  },
];

/** Replace the whole map by a preset. */
export function paintMap(m: GridMap, preset: MapPreset): void {
  m.rect(0, 0, m.w - 1, m.h - 1, 'plain');
  preset.paint(m);
  m.refresh();
}

/** The preset with this id; an unknown id gives the first one. */
export const presetOf = (id: string): DemoPreset => MAPS.find(m => m.id === id) ?? MAPS[0];

// ---- The grid demo's own map ----
export const W = 72, H = 44;
export const map = new GridMap(W, H);
export const { block, mud, cellAt, center, setCell } = map;

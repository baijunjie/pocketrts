import { fbm, RNG, vnoise } from '@pocketrts/determinism';
import { CostPathfinder } from './costpath.js';
import { gridRegions } from './regions.js';

export interface MapSize { w: number; h: number }

function size({ w, h }: MapSize): number {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 || w * h > 0x7fffffff) {
    throw new RangeError('w and h must be positive integers fitting signed 32-bit cell indices');
  }
  return w * h;
}

function checkCell(cell: number, n: number): void {
  if (!Number.isInteger(cell) || cell < 0 || cell >= n) throw new RangeError('cell must be inside the map');
}

/** Noise wavelength in cells. Use independent seeds for elevation, moisture and other layers. */
export function terrainLayer(map: MapSize, seed: number, wavelength: number, octaves = 4): Float32Array {
  const n = size(map), { w } = map;
  if (!(wavelength > 0 && Number.isFinite(wavelength)) || !Number.isInteger(octaves) || octaves < 1 || octaves > 32) {
    throw new RangeError('wavelength must be positive and finite and octaves an integer from 1 to 32');
  }
  return Float32Array.from({ length: n }, (_, i) => fbm(i % w / wavelength, Math.floor(i / w) / wavelength, seed, octaves));
}

export interface RiverOptions {
  along: 'x' | 'y';
  /** Integer half-width in cells. The centre line is one cell wide. */
  radius: number;
  /** Maximum lateral deflection in cells. */
  meander: number;
  wavelength: number;
  /** Cross sections to mark shallow, by longitudinal coordinate. Default none. */
  fords?: readonly number[];
  /** Both dry bank cells must qualify for a bridge. Default accepts any. */
  bank?: (cell: number) => boolean;
}

export interface River {
  /** Disjoint deep and shallow cell masks. */
  deep: Uint8Array;
  shallow: Uint8Array;
  /** Each candidate crosses deep water and includes both dry endpoints. */
  bridges: number[][];
}

/** An edge-to-edge channel. Join consecutive sections so a steep bend leaves no dry gap. */
export function riverChannel(map: MapSize, seed: number, options: RiverOptions): River {
  const n = size(map), { w, h } = map;
  const { along, radius, meander, wavelength, fords = [], bank = () => true } = options;
  const length = along === 'x' ? w : h, span = along === 'x' ? h : w;
  if (!Number.isInteger(radius) || radius < 0 || 2 * radius + 3 > span || !Number.isFinite(meander) || meander < 0
      || !Number.isFinite(wavelength) || wavelength <= 0) {
    throw new RangeError('radius must leave two banks, meander must be nonnegative and wavelength positive and finite');
  }
  for (const t of fords) checkCell(t, length);
  const shallowAt = new Set(fords);
  const deep = new Uint8Array(n), shallow = new Uint8Array(n), bridges: number[][] = [];
  let last = -1;
  for (let t = 0; t < length; t++) {
    const bend = (2 * vnoise(t / wavelength, 0, seed) - 1) * meander;
    const centre = Math.max(radius + 1, Math.min(span - radius - 2, Math.round((span - 1) / 2 + bend)));
    if (last < 0) last = centre;
    const lo = Math.min(last, centre) - radius, hi = Math.max(last, centre) + radius;
    const ford = shallowAt.has(t), water = ford ? shallow : deep;
    const cell = (u: number) => along === 'x' ? u * w + t : t * w + u;
    for (let u = lo; u <= hi; u++) water[cell(u)] = 1;
    if (!ford && bank(cell(lo - 1)) && bank(cell(hi + 1))) {
      bridges.push(Array.from({ length: hi - lo + 3 }, (_, i) => cell(lo - 1 + i)));
    }
    last = centre;
  }
  return { deep, shallow, bridges };
}

/** Greedy seeded sampling without replacement. Returns fewer cells when space runs out.
 * Existing sites constrain spacing but are never returned. Distances are Euclidean in cells. */
export function scatterCells(map: MapSize, seed: number, count: number, spacing: number,
  accept: (cell: number) => boolean, existing: readonly number[] = []): number[] {
  const n = size(map), { w, h } = map;
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(spacing) || spacing < 0) {
    throw new RangeError('count must be a nonnegative integer and spacing finite and nonnegative');
  }
  const rng = new RNG(seed), taken = new Uint8Array(n), result: number[] = [];
  function reserve(c: number): void {
    checkCell(c, n);
    taken[c] = 1;
    const x = c % w, y = Math.floor(c / w), r = Math.ceil(spacing);
    for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) {
      for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) {
        if ((i - x) ** 2 + (j - y) ** 2 < spacing * spacing) taken[j * w + i] = 1;
      }
    }
  }
  for (const c of existing) reserve(c);
  const cells = Int32Array.from({ length: n }, (_, i) => i);
  for (let left = n; left && result.length < count;) {
    const k = rng.int(0, --left), c = cells[k];
    cells[k] = cells[left];
    if (taken[c] || !accept(c)) continue;
    result.push(c);
    reserve(c);
  }
  return result;
}

/** Empty lists are connected. A single blocked site is not. */
export function sitesConnected(map: MapSize, sites: readonly number[], passable: (cell: number) => boolean): boolean {
  const n = size(map);
  for (const c of sites) checkCell(c, n);
  const { region } = gridRegions(map.w, map.h, passable);
  return sites.every(c => region[c] >= 0 && region[c] === region[sites[0]]);
}

/** Route in edge order. Costs are finite and nonnegative, zero blocks either endpoint or a step.
 * Reprice paved cells for later connections. Unreachable edges yield null and pave nothing. */
export function roadNetwork(map: MapSize, edges: readonly (readonly [number, number])[],
  cost: (cell: number, paved: boolean) => number): { paved: Uint8Array; paths: (number[] | null)[] } {
  const n = size(map), { w, h } = map;
  const finder = new CostPathfinder(), paved = new Uint8Array(n);
  const area = { x0: 0, y0: 0, x1: w - 1, y1: h - 1 };
  let min = Infinity;
  function price(c: number): number {
    const v = cost(c, !!paved[c]);
    if (!Number.isFinite(v) || v < 0) throw new RangeError('cost must be finite and nonnegative');
    if (v > 0) min = Math.min(min, v);
    return v;
  }
  const costs = Float64Array.from({ length: n }, (_, c) => price(c));
  const paths = edges.map(([a, b]) => {
    checkCell(a, n);
    checkCell(b, n);
    if (!costs[a] || !costs[b] || !finder.find(w, h, a, b, area, costs, min)) return null;
    const path = Array.from(finder.path.subarray(0, finder.length)).reverse();
    for (const c of path) {
      if (paved[c]) continue;
      paved[c] = 1;
      costs[c] = price(c);
    }
    return path;
  });
  return { paved, paths };
}

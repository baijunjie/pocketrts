/**
 * Geometry on a scenario's map as the lab measures it, independent of how the units' motion judges it: bodies and
 * lines against obstacles, the shortest ways over open cells, and how densely discs file through a way. No DOM here.
 */
import { CELL, type GridMap } from '@pocketrts/grid-demo/map';

/** Whether a body of radius r walking straight from one point to the other touches no obstacle (sampled every quarter cell). */
export function bodyClear(map: GridMap, ax: number, ay: number, bx: number, by: number, r: number): boolean {
  const { w, h, block } = map, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 4)));
  for (let k = 0; k <= n; k++) {
    const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n;
    for (let cy = Math.floor((y - r) / CELL); cy <= Math.floor((y + r) / CELL); cy++) {
      for (let cx = Math.floor((x - r) / CELL); cx <= Math.floor((x + r) / CELL); cx++) {
        if (cx >= 0 && cy >= 0 && cx < w && cy < h && !block[cy * w + cx]) continue;
        const nx = Math.min(Math.max(x, cx * CELL), (cx + 1) * CELL), ny = Math.min(Math.max(y, cy * CELL), (cy + 1) * CELL);
        if ((x - nx) * (x - nx) + (y - ny) * (y - ny) < r * r) return false;
      }
    }
  }
  return true;
}

/** Whether a body of radius r standing at (x, y) reaches into an obstacle: eight points on its rim. */
export function bodyOver(map: GridMap, x: number, y: number, r: number): boolean {
  const d = r * Math.SQRT1_2;
  return blockedAt(map, x + r, y) || blockedAt(map, x - r, y) || blockedAt(map, x, y + r) || blockedAt(map, x, y - r)
    || blockedAt(map, x + d, y + d) || blockedAt(map, x + d, y - d) || blockedAt(map, x - d, y + d) || blockedAt(map, x - d, y - d);
}

/** Whether (x, y) is in an obstacle or off the map. */
export function blockedAt(map: GridMap, x: number, y: number): boolean {
  const { w, h, block } = map, cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  return cx < 0 || cy < 0 || cx >= w || cy >= h || block[cy * w + cx] !== 0;
}

/** Whether an obstacle stands on the straight line between two points (sampled every quarter cell). */
export function between(map: GridMap, ax: number, ay: number, bx: number, by: number): boolean {
  const { w, h, block } = map, n = Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 4));
  for (let k = 1; k < n; k++) {
    const cx = Math.floor((ax + ((bx - ax) * k) / n) / CELL), cy = Math.floor((ay + ((by - ay) * k) / n) / CELL);
    if (cx >= 0 && cy >= 0 && cx < w && cy < h && block[cy * w + cx]) return true;
  }
  return false;
}

/**
 * Per cell, the length of the shortest way to it over open cells from cell `from` (Infinity: none). A diagonal step
 * passes two open cells. The cell a unit stands in may be blocked (it was placed there, or its body reaches over the
 * cell's edge): the way starts from `from` whatever it is, and a blocked cell is given the way to it but nothing leads
 * on through it.
 */
export function wayFrom(map: GridMap, from: number): Float32Array {
  const { w, h, block } = map;
  const cost = new Float32Array(w * h).fill(Infinity);
  const heap: number[] = [], key: number[] = [];
  const push = (c: number, k: number): void => {
    let at = heap.length;
    heap.push(c);
    key.push(k);
    while (at > 0) {
      const up = (at - 1) >> 1;
      if (key[up] <= k) break;
      heap[at] = heap[up];
      key[at] = key[up];
      at = up;
    }
    heap[at] = c;
    key[at] = k;
  };
  const pop = (): number => {
    const top = heap[0], c = heap.pop()!, k = key.pop()!, n = heap.length;
    if (n) {
      let at = 0;
      for (;;) {
        let kid = at * 2 + 1;
        if (kid >= n) break;
        if (kid + 1 < n && key[kid + 1] < key[kid]) kid++;
        if (key[kid] >= k) break;
        heap[at] = heap[kid];
        key[at] = key[kid];
        at = kid;
      }
      heap[at] = c;
      key[at] = k;
    }
    return top;
  };
  cost[from] = 0;
  push(from, 0);
  while (heap.length) {
    const k0 = key[0], c = pop();
    if (k0 > cost[c] || (block[c] && c !== from)) continue;
    const cx = c % w, cy = (c / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy;
        if (!(dx || dy) || x < 0 || y < 0 || x >= w || y >= h) continue;
        if (dx && dy && (block[cy * w + x] || block[y * w + cx])) continue;
        const n = y * w + x, g = Math.fround(k0 + (dx && dy ? Math.SQRT2 : 1) * CELL);
        if (cost[n] <= g) continue;
        cost[n] = g;
        push(n, g);
      }
    }
  }
  return cost;
}

/**
 * The most discs a spacing `d` apart (centre to centre) that file through a way with `room` for their centres across
 * it, per unit of its length: as many lanes side by side as fit, or one more lane staggered between them where that
 * is denser (two lanes less than a spacing apart, their discs alternating).
 */
export function fileDensity(room: number, d: number): number {
  if (room <= 0) return 1 / d;
  const side = 1 + Math.floor(room / d + 1e-9), p = room / side;
  // (staggered lanes `p` apart: neighbours √(d² − p²) apart along the way, and no nearer than half a spacing, which
  // is where the lanes two apart come level; they must be a spacing apart themselves unless there are only two)
  const along = Math.max(Math.sqrt(Math.max(0, d * d - p * p)), d / 2);
  const zig = side === 1 || 2 * p >= d ? (side + 1) / (2 * along) : 0;
  return Math.max(side / d, zig);
}

/** Small cell-grid queries: straight-line reach, nearest acceptable cell, distance field. */
import { dmath } from '@pocketrts/determinism';

/**
 * How far along the straight line from (ax, ay) to (bx, by), in world units, a unit gets before it is stopped: the
 * fraction of the whole line that is clear (1 = all of it). The line is sampled every `sample` world units; at each
 * new cell `stuck(fromCell, toCell)` decides whether the move is blocked. When the line crosses a corner diagonally,
 * it is blocked only if both ways around the corner (via either orthogonal neighbour) are. On a block the result is
 * the last clear sample, so the unit stops less than one sample short of the obstacle.
 * @param cellSize World units per cell.
 * @param w Grid width in cells.
 */
export function lineReach(ax: number, ay: number, bx: number, by: number, cellSize: number, w: number,
  stuck: (from: number, to: number) => boolean, sample = 16): number {
  const dx = bx - ax, dy = by - ay;
  const steps = Math.ceil(dmath.hypot(dx, dy) / sample);
  // Keep the sample coordinates for corner checks. Outside the grid a point can wrap
  // into another row, so recover its coordinates from the cell seen by the callback.
  let px = (ax / cellSize) | 0, py = (ay / cellSize) | 0, prev = py * w + px;
  if (px < 0 || px >= w || py < 0) {
    px = prev % w;
    py = (prev / w) | 0;
  }
  for (let k = 1; k <= steps; k++) {
    const t = k / steps;
    let x = ((ax + dx * t) / cellSize) | 0, y = ((ay + dy * t) / cellSize) | 0;
    const c = y * w + x;
    if (c === prev) continue;
    if (stuck(prev, c)) return (k - 1) / steps;
    if (x < 0 || x >= w || y < 0) {
      x = c % w;
      y = (c / w) | 0;
    }
    if (x !== px && y !== py) {
      const c1 = prev + (x - px), c2 = prev + (y - py) * w;
      if ((stuck(prev, c1) || stuck(c1, c)) && (stuck(prev, c2) || stuck(c2, c))) return (k - 1) / steps;
    }
    px = x;
    py = y;
    prev = c;
  }
  return 1;
}

/**
 * The cell closest to `cell` (by Euclidean distance) that `ok` accepts, searching square rings of radius 1 to `maxR`;
 * `cell` itself when it is accepted, and also when nothing within `maxR` is. Within a ring, ties go to the first cell
 * in row order.
 */
export function nearestCell(w: number, h: number, cell: number, maxR: number, ok: (c: number) => boolean): number {
  if (ok(cell)) return cell;
  const cx = cell % w, cy = (cell / w) | 0;
  let best = cell, bestD = Infinity;
  function consider(x: number, y: number): void {
    const c = y * w + x;
    if (!ok(c)) return;
    const d = (x - cx) ** 2 + (y - cy) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  // Visit just the perimeter in row order. Clip each edge separately for long, narrow maps.
  const last = Math.min(maxR, Math.max(cx, w - 1 - cx, cy, h - 1 - cy));
  for (let r = 1; r <= last && r * r < bestD; r++) {
    const left = cx - r, right = cx + r, top = cy - r, bottom = cy + r;
    const firstX = Math.max(0, left), lastX = Math.min(w - 1, right);
    if (top >= 0) for (let x = firstX; x <= lastX; x++) consider(x, top);
    if (left >= 0 || right < w) {
      for (let y = Math.max(0, top + 1); y < Math.min(h, bottom); y++) {
        if (left >= 0) consider(left, y);
        if (right < w) consider(right, y);
      }
    }
    if (bottom < h) for (let x = firstX; x <= lastX; x++) consider(x, bottom);
  }
  return best;
}

/**
 * Approximate distance (in cells) from every cell to the nearest non-zero cell of `src`, by a two-pass chamfer
 * transform (straight steps 1, diagonal √2). Cells with no source at all read 1e9.
 */
export function chamferDistance(src: ArrayLike<number>, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = src[i] ? 0 : 1e9;
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = d[i];
      if (x > 0) v = Math.min(v, d[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, d[i - w] + 1);
        if (x > 0) v = Math.min(v, d[i - w - 1] + D);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + D);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      let v = d[i];
      if (x < w - 1) v = Math.min(v, d[i + 1] + 1);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + 1);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + D);
        if (x > 0) v = Math.min(v, d[i + w - 1] + D);
      }
      d[i] = v;
    }
  }
  return d;
}

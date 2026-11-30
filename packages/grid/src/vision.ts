/**
 * Field of view on a cell raster: each viewer reveals a disc of cells. A per-cell record of the largest radius already
 * stamped there lets many viewers standing in the same cell cost one stamp.
 */

/**
 * Mark the disc of radius `r` cells around cell (cx, cy) in `vis` (set to 1), clipped to the `w` × `h` raster.
 * Row dy spans ⌊√(r² + r − dy²)⌋ cells to each side, a slightly fuller disc than r² would give. `stamped` holds, per
 * cell, the largest radius stamped from it since it was last cleared; a disc no larger than that is skipped. Clear
 * `vis` and `stamped` together (fill with 0) before each recomputation.
 */
export function stampDisc(vis: Uint8Array, stamped: Uint8Array | Uint16Array, w: number, h: number, cx: number, cy: number, r: number): void {
  const c = cy * w + cx;
  if (stamped[c] >= r) return;
  stamped[c] = r;
  for (let dy = -r; dy <= r; dy++) {
    const yy = cy + dy;
    if (yy < 0 || yy >= h) continue;
    const span = Math.floor(Math.sqrt(r * r + r - dy * dy));
    let xa = cx - span, xb = cx + span;
    if (xa < 0) xa = 0;
    if (xb >= w) xb = w - 1;
    const row = yy * w;
    for (let xx = xa; xx <= xb; xx++) vis[row + xx] = 1;
  }
}

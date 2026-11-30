/** Closed polygons given as flat vertex lists (x0, y0, x1, y1, …); the last vertex connects back to the first. */
import { dmath } from '@pocketrts/determinism';

/** Whether (x, y) is inside the polygon (even–odd ray casting; points exactly on an edge may go either way). */
export function inPolygon(o: ArrayLike<number>, x: number, y: number): boolean {
  let inside = false;
  const n = o.length;
  for (let a = 0, b = n - 2; a < n; b = a, a += 2) {
    const ay = o[a + 1], by = o[b + 1];
    if ((ay > y) !== (by > y) && x < o[a] + ((y - ay) * (o[b] - o[a])) / (by - ay)) inside = !inside;
  }
  return inside;
}

/** Distance from (x, y) to the nearest point of the polygon's outline (whether inside or outside). */
export function polygonDist(o: ArrayLike<number>, x: number, y: number): number {
  let best = Infinity;
  const n = o.length;
  for (let a = 0, b = n - 2; a < n; b = a, a += 2) {
    const ax = o[b], ay = o[b + 1], ex = o[a] - ax, ey = o[a + 1] - ay;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
    best = Math.min(best, dmath.hypot(x - ax - ex * t, y - ay - ey * t));
  }
  return best;
}

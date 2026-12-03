import type { Point } from './point.js';

/**
 * Where to point the camera to show a group of units: the centroid of the densest cluster, not of the whole group. A
 * group split between two places has its overall centroid on the empty ground between them, with none of its units
 * in view.
 *
 * `xs`, `ys` hold positions by slot and `list` the slots of the group. The unit with the most others within `radius`
 * is found (on a sample of at most `cap` units for large groups; ties go to the unit nearest the overall centroid, so
 * a long even column centres on its middle, whatever the list order), and the result is the centroid of every unit
 * within `radius` of it. `null` for an empty list.
 */
export function clusterCenter(xs: ArrayLike<number>, ys: ArrayLike<number>, list: ArrayLike<number>, radius: number,
  cap = 256): Point | null {
  const n = list.length;
  if (!n) return null;
  const step = Math.max(1, Math.ceil(n / cap)), r2 = radius * radius;
  let gx = 0, gy = 0;
  for (let i = 0; i < n; i++) {
    gx += xs[list[i]];
    gy += ys[list[i]];
  }
  gx /= n;
  gy /= n;
  let best = list[0], most = -1, bestD = Infinity;
  for (let i = 0; i < n; i += step) {
    const a = list[i];
    let near = 0;
    for (let j = 0; j < n; j += step) {
      const dx = xs[list[j]] - xs[a], dy = ys[list[j]] - ys[a];
      if (dx * dx + dy * dy <= r2) near++;
    }
    const d = (xs[a] - gx) ** 2 + (ys[a] - gy) ** 2;
    if (near > most || (near === most && d < bestD)) {
      most = near;
      best = a;
      bestD = d;
    }
  }
  let cx = 0, cy = 0, k = 0;
  for (let i = 0; i < n; i++) {
    const s = list[i], dx = xs[s] - xs[best], dy = ys[s] - ys[best];
    if (dx * dx + dy * dy > r2) continue;
    cx += xs[s];
    cy += ys[s];
    k++;
  }
  return { x: cx / k, y: cy / k };
}

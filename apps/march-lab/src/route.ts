/**
 * The length of the shortest walk between two cells (eight directions, no cutting between diagonal walls), for the
 * ideal time of an order. No DOM here.
 */
import { cornerFree, DIRX, DIRY } from '@pocketrts/grid';
import type { GridMap } from '@pocketrts/grid-demo/map';

/**
 * Shortest walk from cell `from` to cell `to` in cells (Infinity: no way), by Dijkstra over a binary heap. It sums in
 * Float64 for the ideal time (`Metrics.idealS`); `wayFrom` in `geometry.ts` is a like walk in world units with
 * Float32 costs that also reaches into blocked cells, so the two are kept apart rather than shared, to keep the
 * recorded ideal times as they are.
 */
export function walkLength(m: GridMap, from: number, to: number): number {
  const { w, h, block } = m;
  const dist = new Float64Array(w * h).fill(Infinity);
  const heap: number[] = [];
  const keys: number[] = [];
  const push = (c: number, d: number): void => {
    let k = heap.length;
    heap.push(c);
    keys.push(d);
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (keys[p] <= d) break;
      heap[k] = heap[p];
      keys[k] = keys[p];
      k = p;
    }
    heap[k] = c;
    keys[k] = d;
  };
  const pop = (): number => {
    const top = heap[0];
    const c = heap.pop()!, d = keys.pop()!;
    if (heap.length) {
      let k = 0;
      for (;;) {
        let s = 2 * k + 1;
        if (s >= heap.length) break;
        if (s + 1 < heap.length && keys[s + 1] < keys[s]) s++;
        if (keys[s] >= d) break;
        heap[k] = heap[s];
        keys[k] = keys[s];
        k = s;
      }
      heap[k] = c;
      keys[k] = d;
    }
    return top;
  };
  dist[from] = 0;
  push(from, 0);
  while (heap.length) {
    const c = pop();
    if (c === to) return dist[c];
    const dc = dist[c];
    for (let d = 0; d < 8; d++) {
      const nx = (c % w) + DIRX[d], n = c + DIRX[d] + DIRY[d] * w;
      if (nx < 0 || nx >= w || n < 0 || n >= w * h || block[n] || (d & 1 && !cornerFree(block, w, c, n))) continue;
      const nd = dc + (d & 1 ? Math.SQRT2 : 1);
      if (nd < dist[n]) {
        dist[n] = nd;
        push(n, nd);
      }
    }
  }
  return Infinity;
}

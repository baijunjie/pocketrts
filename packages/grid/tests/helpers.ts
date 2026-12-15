import { cornerFree, type FlowLayer, type March } from '../src/index.js';

/** Rank r's stretch of trail, from its places: how far behind the probe its foremost and rearmost places stand, its middle, and its length (one row spacing more). */
export function rankSpan(g: March, r: number): { head: number; rear: number; mid: number; len: number } {
  let head = Infinity, rear = -Infinity;
  for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) {
    if (g.mB[i] < head) head = g.mB[i];
    if (g.mB[i] > rear) rear = g.mB[i];
  }
  return { head, rear, mid: (head + rear) / 2, len: rear - head + g.rowD[r] };
}

/** The slowest and the fastest any place of rank r moved along its heading over the last step. */
export function rankSpeeds(g: March, r: number): { slow: number; fast: number } {
  let slow = Infinity, fast = -Infinity;
  for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) {
    const v = g.mVx[i] * g.mHx[i] + g.mVy[i] * g.mHy[i];
    if (v < slow) slow = v;
    if (v > fast) fast = v;
  }
  return { slow, fast };
}

/** An n × n plain (cost 10) with the listed cells blocked; the outermost ring is always blocked. */
export interface TestGrid extends FlowLayer {
  readonly n: number;
  readonly cost: Uint16Array;
  readonly block: Uint8Array;
  cell(x: number, y: number): number;
  setBlocked(x: number, y: number, blocked: boolean): void;
}

export function plain(n: number, blocked: number[][] = []): TestGrid {
  const cost = new Uint16Array(n * n), block = new Uint8Array(n * n);
  const g: TestGrid = {
    n, cost, block,
    cell: (x, y) => y * n + x,
    setBlocked(x, y, b) {
      const c = y * n + x;
      const edge = x === 0 || y === 0 || x === n - 1 || y === n - 1;
      block[c] = b || edge ? 1 : 0;
      cost[c] = block[c] ? 0 : 10;
    },
    canStep: () => true,
    canStepDiag: (a, b) => cornerFree(block, n, a, b),
  };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) g.setBlocked(x, y, false);
  for (const [x, y] of blocked) g.setBlocked(x, y, true);
  return g;
}

/** Fixed pseudo-random obstacles: about a fifth of the inner cells, outside the rectangle `keep` ([x0, y0, x1, y1]). */
export function rockyCells(n: number, keep: number[] = [0, 0, -1, -1], seed = 12345): number[][] {
  let s = seed;
  const rnd = (): number => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const out: number[][] = [];
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      if (rnd() < 0.2 && !(x >= keep[0] && x <= keep[2] && y >= keep[1] && y <= keep[3])) out.push([x, y]);
    }
  }
  return out;
}

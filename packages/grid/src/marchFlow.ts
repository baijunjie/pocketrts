/**
 * Column march: the flow order. The column's places are taken in runs (a rank's stretch of one unit class) and the
 * runs in blocks, each block row after row of the files it marches in; the flow order is the order the layout lays
 * the places out along the trail. Also how deep the column stands at the marching width, and where each run stands in
 * it.
 */
import type { March } from './marchTypes.js';

/**
 * How far a place of rank r keeps from the edge of the way: the largest radius and half the gap between members
 * (members trail their places a little, and the outermost would brush the edge).
 */
export function edge(g: March, r: number): number {
  return g.rowRad[r] + (g.rowSp[r] - 2 * g.rowRad[r]) / 2;
}

/** How many files of a run of `n` places of rank r fit side by side at the marching width, in the open: at least one, at most the run. */
function marchFiles(g: March, r: number, n: number): number {
  const f = Math.floor((g.width + 2 * (g.open - g.wide) - 2 * edge(g, r)) / g.rowSp[r] + 1 + 1e-9);
  if (f >= n) return n;
  // A count that halves evenly again and again (a power of two, or three times one): where the way narrows, the
  // files then run together two by two with none left over, and the column is no longer than its places need
  let k = 1;
  while (k << 1 <= f) k <<= 1;
  return k >= 2 && k + (k >> 1) <= f ? k + (k >> 1) : k;
}

/**
 * The zip order of n files, as the index in it of file c. The files are taken in groups: n is an odd number of
 * groups of a power of two of files each (twelve files are three groups of four, sixteen one group, seven are seven
 * groups of one). The groups are halved again and again (the left half the larger by one where a part is odd), and
 * so are the files of a group, and the files of two halves are taken alternately, the left one first; the index
 * counts the groups first and the files within a group above them. So the first m files of the order, m a size of
 * line (`lineOver`), are spread evenly over the width: one file of each group, then every fourth, every other file,
 * and every file. Two neighbouring files are then the two halves of a line, and run together into one file as the
 * way narrows, the count of files halving evenly down to the number of groups.
 */
export function zip(c: number, n: number): number {
  let w = 1;
  while (!((n / w) & 1)) w <<= 1;
  const o = n / w;
  return halves(Math.floor(c / w), o) + o * halves(c % w, w);
}

/** For `zip`: the index of part c of n, the parts halved again and again and the halves taken alternately. */
function halves(c: number, n: number): number {
  let t = 0;
  for (let lo = 0, size = n, bit = 1; size > 1; bit <<= 1) {
    const half = (size + 1) >> 1;
    if (c - lo < half) size = half;
    else {
      lo += half;
      size -= half;
      t |= bit;
    }
  }
  return t;
}

/** The number of groups a row of n files is taken in (see `zip`): n less its factors of two. */
export function groups(n: number): number {
  while (n > 1 && !(n & 1)) n >>= 1;
  return n;
}

/**
 * The size of line above one of `lo` files in a row of o groups (`groups`): the sizes are 1, 2, 4, … below the
 * number of groups, that number, and its doubles up to the row. A line is two lines of the size below, one for each
 * file of a pair of neighbours, except the line of all the groups where they are not a power of two: its second part
 * is the files left over.
 */
export function lineOver(lo: number, o: number): number {
  return lo < o && lo << 1 >= o ? o : lo << 1;
}

/** Which of n files file c is counting from the outside in, the two sides in turn (0: the leftmost, 1: the rightmost, …). */
function wing(c: number, n: number): number {
  const o = n - 1 - c;
  return c < o ? 2 * c : c === o ? n - 1 : 2 * o + 1;
}

/** Whether ranks a and b are of one kind: the same spacing, row depth and largest radius, so their places fit each other's rows. */
function alike(g: March, a: number, b: number): boolean {
  const e = 1e-9 * g.rowSp[a];
  return Math.abs(g.rowSp[a] - g.rowSp[b]) <= e && Math.abs(g.rowD[a] - g.rowD[b]) <= e && Math.abs(g.rowRad[a] - g.rowRad[b]) <= e;
}

/**
 * The runs of the march, into `g.runAt`, `g.runN` and `g.mRun`, from the places' unit classes (`g.mKind`): each rank's
 * stretches of one unit class, in marching order. The ranks of one rank class are taken together: unit class by unit
 * class, the lowest first, and of each its stretch in every rank, front to back. So the unit classes that share
 * ranks march one behind the other, each on its own. Where every rank of a rank class fits the way unfolded, each of
 * them is one run instead, whatever its unit classes: it marches as it stands in the formation.
 */
function marchRuns(g: March): void {
  let runs = 0;
  for (let a = 0, b = 0; a < g.rows; a = b) {
    for (b = a + 1; b < g.rows && g.rowClass[b] === g.rowClass[a]; b++);
    // Ranks that all fit the way as they stand march as they stand, each a run: nothing is folded, so nothing has to
    // be taken apart
    let whole = true;
    for (let r = a; r < b && whole; r++) whole = marchFiles(g, r, g.rowStart[r + 1] - g.rowStart[r]) >= g.rowStart[r + 1] - g.rowStart[r];
    if (whole) {
      for (let r = a; r < b; r++, runs++) {
        g.runAt[runs] = g.rowStart[r];
        g.runN[runs] = g.rowStart[r + 1] - g.rowStart[r];
        g.mRun.fill(runs, g.rowStart[r], g.rowStart[r + 1]);
      }
      continue;
    }
    // The unit classes of this rank class, one after the other from the lowest
    for (let kind = -Infinity; ;) {
      let next = Infinity;
      for (let i = g.rowStart[a]; i < g.rowStart[b]; i++) if (g.mKind[i] > kind && g.mKind[i] < next) next = g.mKind[i];
      if (next === Infinity) break;
      kind = next;
      for (let r = a; r < b; r++) {
        for (let i = g.rowStart[r], to = g.rowStart[r + 1]; i < to; i++) {
          if (g.mKind[i] !== kind) continue;
          g.runAt[runs] = i;
          for (; i < to && g.mKind[i] === kind; i++) g.mRun[i] = runs;
          g.runN[runs] = i - g.runAt[runs];
          runs++;
          i--;
        }
      }
    }
  }
  g.runs = runs;
}

/** The slowest run of the column, the rearmost of several equally slow. */
export function slowRun(g: March): number {
  let u = 0;
  for (let q = 1; q < g.runs; q++) if (g.runRun[q] <= g.runRun[u]) u = q;
  return u;
}

/**
 * The flow order of the march's places, into `g.order`, `g.flowAt` and `g.flowFile`, with the runs (`marchRuns`) and
 * the blocks they march in (`g.blockRun`, `g.blockK`, `g.blockAt`). Called once the march's widths are known, and
 * again when the places of its ranks are mirrored (the runs stay the same and in the same order, each where its
 * members now are).
 *
 * The runs march in blocks. A run that is its whole rank, with no more places than its files, marches unfolded, a
 * block by itself; a folded one, or one that shares its rank with another unit class, takes the runs behind it along
 * that are of its rank class and unit class and of its kind (`alike`), so that they fill whole rows between them: a
 * unit class marches as one solid block.
 *
 * The N places of a block stand in K files (`marchFiles`), row after row, every row full but the last. Counting the
 * places row by row, and within a row through the files from the outside in (`wing`), a run takes the places from
 * where the run before it stopped: it takes up the row that run left unfinished, the run ahead in the outer files of
 * that row and the run behind in the inner ones. Each file holds of each run a stretch of neighbours, one behind the
 * other, the stretches of the files in the files' order across the run: where the block deploys each file only has
 * to fan out over its own stretch of each run, every place keeping its side of its neighbours, so the places of two
 * runs in one row do not cross.
 *
 * The last row, where it is not full, has its places in the innermost files, so it stands closed up in the middle of
 * the column instead of strewn over its width.
 *
 * The flow order runs row by row, and within a row through its files in zip order; `flowAt` is the row times K plus
 * the file's index in the zip order, `flowFile` the file.
 */
export function flowOrder(g: March): void {
  marchRuns(g);
  let blocks = 0, base = 0;
  for (let u0 = 0, u1 = 0; u0 < g.runs; u0 = u1, blocks++) {
    const r0 = g.mRank[g.runAt[u0]];
    let N = g.runN[u0], K = marchFiles(g, r0, N);
    u1 = u0 + 1;
    // (a run that shares its rank with another unit class has left its rank anyway: it joins its own unit class)
    if (K < N || N < g.rowStart[r0 + 1] - g.rowStart[r0]) {
      for (; u1 < g.runs; u1++) {
        const r = g.mRank[g.runAt[u1]];
        if (g.rowClass[r] !== g.rowClass[r0] || g.mKind[g.runAt[u1]] !== g.mKind[g.runAt[u0]] || !alike(g, r0, r)) break;
        N += g.runN[u1];
      }
      K = marchFiles(g, r0, N);
    }
    g.blockRun[blocks] = u0;
    g.blockK[blocks] = K;
    g.blockAt[blocks] = base;
    const full = Math.floor(N / K), more = N - full * K;
    const slots = (full + (more > 0 ? 1 : 0)) * K;
    if (ZIP.length < K) {
      ZIP = new Int32Array(K * 2);
      WING = new Int32Array(K * 2);
    }
    if (SLOT_PLACE.length < slots) {
      SLOT_PLACE = new Int32Array(slots * 2);
      SLOT_FILE = new Int32Array(slots * 2);
    }
    SLOT_PLACE.fill(-1, 0, slots);
    for (let f = 0; f < K; f++) {
      ZIP[f] = zip(f, K);
      WING[f] = wing(f, K);
    }
    // Which place of the block, counting row by row and within a row from the outside in, stands in row q of file f
    // (−1: none, in the last row's outer files)
    const rows = full + (more > 0 ? 1 : 0), spare = K - more;
    const at = (q: number, f: number): number => (q < full ? q * K + WING[f] : WING[f] < spare ? -1 : q * K + WING[f] - spare);
    for (let u = u0, T = 0; u < u1; u++) {
      const to = T + g.runN[u], q0 = Math.floor(T / K), q1 = Math.min(Math.floor((to - 1) / K), rows - 1);
      for (let f = 0, i = g.runAt[u]; f < K; f++) {
        for (let q = q0; q <= q1; q++) {
          const t = at(q, f);
          if (t >= T && t < to) put(q, f, i++, K);
        }
      }
      T = to;
    }
    for (let slot = 0, j = base; slot < slots; slot++) {
      if (SLOT_PLACE[slot] < 0) continue;
      g.order[j] = SLOT_PLACE[slot];
      g.flowAt[j] = slot;
      g.flowFile[j] = SLOT_FILE[slot];
      j++;
    }
    base += N;
  }
  g.blocks = blocks;
  g.blockRun[blocks] = g.runs;
  g.blockAt[blocks] = base;
}

/** For `flowOrder`: place i takes row q of file f of a block of K files. */
function put(q: number, f: number, i: number, K: number): void {
  const slot = q * K + ZIP[f];
  SLOT_PLACE[slot] = i;
  SLOT_FILE[slot] = f;
}

/** Scratch for `flowOrder`: per file of a block its index in the zip order and its count from the outside in (`wing`); per row and index in the row's zip order, the place and its file. */
let ZIP = new Int32Array(16), WING = new Int32Array(16), SLOT_PLACE = new Int32Array(64), SLOT_FILE = new Int32Array(64);

/**
 * How long a stretch of trail the column takes at the marching width, as `layout` lays it out there: each block its
 * rows a spacing apart, and a spacing from one block to the next.
 */
export function marchDepth(g: March): number {
  let depth = blockD(g, 0) / 2;
  for (let k = 0; k < g.blocks; k++) {
    const d = blockD(g, k);
    depth += (Math.ceil((g.blockAt[k + 1] - g.blockAt[k]) / g.blockK[k]) - 1) * d + (k + 1 < g.blocks ? (d + blockD(g, k + 1)) / 2 : d / 2);
  }
  return depth;
}

/** The rank of the first run of block k, whose spacing, row depth and largest radius are the block's. */
export function blockRank(g: March, k: number): number {
  return g.mRank[g.runAt[g.blockRun[k]]];
}

/** The row spacing of block k. */
function blockD(g: March, k: number): number {
  return g.rowD[blockRank(g, k)];
}

/**
 * How far behind the front rank's first row the middle of run u stands: with the column at the marching width
 * (`folded`, as `marchDepth` counts it), or in its formation.
 */
export function runBehind(g: March, u: number, folded: boolean): number {
  if (!folded) return -g.rowA[g.mRank[g.runAt[u]]];
  let b = 0;
  for (let k = 0; k < g.blocks; k++) {
    const d = blockD(g, k), K = g.blockK[k];
    if (u < g.blockRun[k + 1]) {
      // (the rows of the block that hold places of the run)
      let first = 0;
      for (let q = g.blockRun[k]; q < u; q++) first += g.runN[q];
      return b + ((Math.floor(first / K) + Math.ceil((first + g.runN[u]) / K) - 1) * d) / 2;
    }
    b += (Math.ceil((g.blockAt[k + 1] - g.blockAt[k]) / K) - 1) * d + (d + blockD(g, k + 1)) / 2;
  }
  return b;
}

/** `runBehind` for rank r: of its run that marches furthest ahead. */
export function rankBehind(g: March, r: number, folded: boolean): number {
  if (!folded) return -g.rowA[r];
  let u = 0;
  while (u < g.runs - 1 && g.mRank[g.runAt[u]] !== r) u++;
  return runBehind(g, u, true);
}

/**
 * How far the front rank keeps marching past the goal centre while the column winds up. A long
 * column whose front settles there starts pulling its rear ranks straight to their goal spots
 * while they are still between obstacles. Carry the front forward by its offset in the formation,
 * projected onto the approach. Ease in from a square formation towards full reach as the files
 * get deeper. Leave one width after forming up to settle into the march before counting any
 * advance, so an order to re-form close to the goal does not lead the front out past it.
 */
export function frontReach(g: March): number {
  const run = g.odo - g.depth - g.wide;
  if (run <= 0 || g.depth <= g.wide) return 0;
  const front = (g.depth - g.rowD[0]) / 2, aligned = Math.max(0, Math.min(1, g.fx * g.phx + g.fy * g.phy));
  return Math.min(run, front * (1 - (g.wide / g.depth) ** 2)) * aligned;
}

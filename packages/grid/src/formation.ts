/** Formations: arrange a group of units in ranks facing a direction, as a line, a column, a wedge or a loose line. */
import { dmath } from '@pocketrts/determinism';

/** What `lineFormation` needs to know about one member. */
export interface FormationUnit {
  /** Rank class: lower classes stand further forward; one rank only ever holds one class. */
  row: number;
  /**
   * Unit class, for members that share a rank class (pikemen and swordsmen, say): the members of one unit class stand
   * together, each class taking one stretch of every rank of the rank class, lower numbers further left, and march
   * one behind the other, lower numbers first (see `lineFormation`). Default 0.
   */
  kind?: number;
  radius: number;
  /** Running speed, for each rank's slowest speed. */
  speed: number;
}

export interface FormationOptions {
  /** Spacing added to each unit's diameter, side by side and front to back. Default 3. */
  gap: number;
  /** Narrowest frontage. Default 48. */
  minWidth: number;
  /** Frontage = √(total footprint area × aspect), so the block is about `aspect` times wider than deep. Default 2.6. */
  aspect: number;
  /**
   * Wedge: how much wider each rank may be than the one before it, per unit of rank depth; the front rank may be
   * half that times its own depth wide. With 2 and members of one size the ranks hold 1, 3, 5, … members, up to the
   * frontage. Default 0: every rank may be as wide as the frontage.
   */
  taper: number;
}

export const DEFAULT_FORMATION_OPTIONS: Readonly<FormationOptions> = Object.freeze({ gap: 3, minWidth: 48, aspect: 2.6, taper: 0 });

/** The shapes `formationShape` knows. */
export type FormationShape = 'line' | 'column' | 'wedge' | 'loose';
export const FORMATION_SHAPES: readonly FormationShape[] = ['line', 'column', 'wedge', 'loose'];

/**
 * The options of a named shape, for `lineFormation`:
 * - `line`: the defaults, a block about 2.6 times wider than deep;
 * - `column`: a block about three times deeper than wide, for the march;
 * - `wedge`: a point in front, each rank one member wider on each side than the one before;
 * - `loose`: a line with a member's width of room between neighbours.
 *
 * Whatever its shape, a formation is ranks, so a march carries it the same way (see `createMarch`).
 * @param scale The size of the world relative to the one the defaults were made for (members about 12 across): the
 *   options that are lengths are multiplied by it, as `marchRules` does for the march.
 */
export function formationShape(shape: FormationShape, scale = 1): FormationOptions {
  const o: FormationOptions = { ...DEFAULT_FORMATION_OPTIONS };
  if (shape === 'column') o.aspect = 0.3;
  else if (shape === 'wedge') {
    o.aspect = 4;
    o.taper = 2;
  } else if (shape === 'loose') o.gap = 12;
  o.gap *= scale;
  o.minWidth *= scale;
  return o;
}

/** The result of `lineFormation`, per member (in input order) and per rank (front to back). */
export interface Formation {
  /** Each member's spot. */
  sx: Float32Array;
  sy: Float32Array;
  /** Each member's offset from the centre along the facing direction and across it. */
  fa: Float32Array;
  fl: Float32Array;
  /** Each member's rank (0 = front) and place in the rank (0 = leftmost, i.e. smallest lateral offset). */
  row: Int16Array;
  col: Int16Array;
  /** Each member's unit class (`FormationUnit.kind`) and speed, as given. */
  kind: Int32Array;
  speed: Float64Array;
  /** Per rank: the rank class of its members. */
  rowClass: number[];
  /** Per rank: total width (sum of spacings), depth (largest spacing), members, offset along the facing direction, largest radius, slowest speed. */
  rowW: number[];
  rowD: number[];
  rowN: number[];
  rowFa: number[];
  rowRad: number[];
  rowRun: number[];
  /** Radius of the circle around the whole block. */
  radius: number;
  width: number;
  depth: number;
}

/**
 * Ranks centred on (cx, cy) facing (dx, dy) (any length; a zero vector faces −y). Members are sorted by rank class,
 * then front to back by their current position when `positions` is given, then by input order, and poured into ranks
 * no wider than the frontage (with `taper`, the ranks in front narrower still: a wedge), a new rank starting at each
 * class change. Within a rank, members keep that order, or
 * with `positions` are placed left to right by current lateral position, which keeps paths from crossing. Facing east
 * (+x), the left-to-right axis is +y.
 *
 * Unit classes (`FormationUnit.kind`) that share a rank class share its ranks, and each stands together: the members
 * of each unit class are taken in that order (front to back, then input order) and dealt out evenly over the ranks
 * of the rank class (the j-th of a unit class's n members is poured at (j + ½) ÷ n of the way through), so every
 * rank holds about the same share of each. Within a rank the unit classes stand side by side, each one stretch, the
 * lowest `kind` on the left; with `positions` the members of a unit class are placed left to right within its stretch.
 * The stretches of a unit class in the ranks behind each other make one band from the front of the rank class to its
 * rear, so a unit class is one patch in the formation, as it is one block on the march.
 * @param positions Each member's current position, in input order.
 */
export function lineFormation(units: readonly FormationUnit[], cx: number, cy: number, dx: number, dy: number,
  positions: readonly { x: number; y: number }[] | null = null, options: Partial<FormationOptions> = {}): Formation {
  const { gap, minWidth, aspect, taper } = { ...DEFAULT_FORMATION_OPTIONS, ...options };
  const n = units.length;
  const sx = new Float32Array(n), sy = new Float32Array(n), fa = new Float32Array(n), fl = new Float32Array(n);
  const row = new Int16Array(n), col = new Int16Array(n);
  const dl = dmath.hypot(dx, dy);
  if (dl < 1e-4) {
    dx = 0;
    dy = -1;
  } else {
    dx /= dl;
    dy /= dl;
  }
  const lx = -dy, ly = dx;
  const along = new Float32Array(n), lat = new Float32Array(n);
  if (positions) {
    for (let m = 0; m < n; m++) {
      const p = positions[m];
      along[m] = p.x * dx + p.y * dy;
      lat[m] = p.x * lx + p.y * ly;
    }
  }
  const kind = new Int32Array(n);
  for (let m = 0; m < n; m++) kind[m] = units[m].kind ?? 0;
  const idx = Array.from({ length: n }, (_, i) => i);
  idx.sort((a, b) => units[a].row - units[b].row || kind[a] - kind[b] || along[b] - along[a] || a - b);
  // Each unit class of a rank class is dealt out evenly over the ranks of the rank class: `share` is how far through
  // its own unit class a member is. With one unit class in a rank class this is the order as sorted above
  const share = new Float64Array(n);
  for (let a = 0, b = 0; a < n; a = b) {
    while (b < n && units[idx[b]].row === units[idx[a]].row && kind[idx[b]] === kind[idx[a]]) b++;
    for (let j = a; j < b; j++) share[idx[j]] = (j - a + 0.5) / (b - a);
  }
  const place = new Int32Array(n);
  for (let j = 0; j < n; j++) place[idx[j]] = j;
  idx.sort((a, b) => units[a].row - units[b].row || share[a] - share[b] || place[a] - place[b]);
  let area = 0;
  for (let m = 0; m < n; m++) {
    const sp = units[m].radius * 2 + gap;
    area += sp * sp;
  }
  const width = Math.max(minWidth, Math.sqrt(area * aspect));
  const rows: number[][] = [];
  let cur: number[] = [], curW = 0, curRow = -1;
  // For a wedge: the depth of the ranks poured so far, the depth of the rank being poured, and how wide it may be
  let before = 0, curD = 0, limit = width;
  for (const m of idx) {
    const u = units[m];
    const sp = u.radius * 2 + gap;
    if (taper > 0 && !cur.length) limit = Math.min(width, taper * (before + sp / 2));
    if (cur.length && (curW + sp > limit || u.row !== curRow)) {
      rows.push(cur);
      cur = [];
      curW = 0;
      if (taper > 0) {
        before += curD;
        curD = 0;
        limit = Math.min(width, taper * (before + sp / 2));
      }
    }
    curRow = u.row;
    cur.push(m);
    curW += sp;
    if (sp > curD) curD = sp;
  }
  if (cur.length) rows.push(cur);
  let depth = 0;
  const rowDepth: number[] = [];
  for (const r of rows) {
    let mx = 0;
    for (const m of r) mx = Math.max(mx, units[m].radius * 2 + gap);
    rowDepth.push(mx);
    depth += mx;
  }
  const rowW: number[] = [], rowN: number[] = [], rowFa: number[] = [], rowRad: number[] = [], rowRun: number[] = [], rowClass: number[] = [];
  let dAcc = 0;
  for (let ri = 0; ri < rows.length; ri++) {
    const r = rows[ri];
    // (the unit classes side by side, each one stretch; the sort is stable, so without positions a unit class keeps
    // the order it was poured in)
    r.sort((a, b) => kind[a] - kind[b] || (positions ? lat[a] - lat[b] : 0));
    let w = 0, rad = 0, run = Infinity;
    for (const m of r) {
      const u = units[m];
      w += u.radius * 2 + gap;
      if (u.radius > rad) rad = u.radius;
      if (u.speed < run) run = u.speed;
    }
    let xo = -w / 2;
    const fwd = depth / 2 - dAcc - rowDepth[ri] / 2;
    for (let k = 0; k < r.length; k++) {
      const m = r[k];
      const sp = units[m].radius * 2 + gap;
      const l = xo + sp / 2;
      fa[m] = fwd;
      fl[m] = l;
      row[m] = ri;
      col[m] = k;
      sx[m] = cx + lx * l + dx * fwd;
      sy[m] = cy + ly * l + dy * fwd;
      xo += sp;
    }
    rowW.push(w);
    rowN.push(r.length);
    rowFa.push(fwd);
    rowRad.push(rad);
    rowRun.push(run);
    rowClass.push(units[r[0]].row);
    dAcc += rowDepth[ri];
  }
  return { sx, sy, fa, fl, row, col, kind, speed: Float64Array.from(units, u => u.speed), rowClass, rowW, rowD: rowDepth, rowN, rowFa, rowRad, rowRun, radius: dmath.hypot(width, depth) / 2, width, depth };
}

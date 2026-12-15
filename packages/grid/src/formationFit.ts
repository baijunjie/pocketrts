/**
 * A formation laid over ground that holds only part of it (walls across it, a room too small for it): where most of
 * it fits, the members whose spots can be stood on keep them, and only the others move, each to the nearest free
 * place of the formation's own grid; where it does not, the army gathers about the goal instead, each unit class a
 * block.
 */
import { dmath } from '@pocketrts/determinism';
import type { Formation, FormationOptions, FormationUnit } from './formation.js';
import { DEFAULT_FORMATION_OPTIONS } from './formation.js';

export interface FitOptions extends Pick<FormationOptions, 'gap'> {
  /** How far a moved spot may go, in its member's own spacings along the facing and across it. Default 80. */
  reach: number;
  /**
   * How far the point is from (x, y) by the way a unit walks there. With it, a moved spot takes a place within
   * `ring` of (x, y) by that measure while there is one, then within twice `ring`, and so on: without it, a place
   * a wall's thickness away counts as near although the way there is long. Default: none, places are taken in grid
   * order alone.
   */
  walk: ((x: number, y: number) => number) | null;
  /** The step of `walk` distance by which the search widens. Give about half the formation's breadth. */
  ring: number;
  /**
   * With `walk`: a spot that can be stood on is still given up where the way to it is a long way round, more than
   * this many times its straight distance from (x, y) and two of the largest spacings further at the least: its
   * member takes a place beside its own unit class instead of walking round what lies between, and no moved spot
   * goes to such a place. Default 1.5.
   */
  detour: number;
  /**
   * Whether a body of the given radius about (x, y) is clear of everything solid, exactly. Without it the body is
   * judged from `fits` (while gathering, from `walk`) at eight points round its edge, between which the corner of an
   * obstacle can still reach a little into the body. Default: none.
   */
  body: ((x: number, y: number, radius: number) => boolean) | null;
  /**
   * With `walk`: where more than this share of the spots cannot be kept, the formation does not fit the ground and
   * its members gather about (x, y) instead (see `fitFormation`). Default 0.25; 1 never gathers.
   */
  gather: number;
}

/** The result of `fitFormation`, per member in input order. */
export interface FormationFit {
  /** Each member's spot; NaN where no place was found within reach. */
  sx: Float32Array;
  sy: Float32Array;
  /** Whether the member's spot was moved (1) or is the formation's own (0). */
  moved: Uint8Array;
  /** How many spots were moved, and how many members found no place. */
  count: number;
  left: number;
}

/** Two spots count as apart at this share of their spacings. */
const APART = 0.98;
/** The eight points round a body's edge lie this many times its radius out: the corners of the octagon about the body (1 ÷ cos 22.5°), so a wall's straight face cannot reach the body between two of them. */
const EDGE_OUT = 1.0824;
/** Eight directions round a body's edge, as (along the facing, across it) pairs: the four sides at even places, the diagonals at odd ones. */
const EDGE = [1, 0, 1, 1, 0, 1, -1, 1, -1, 0, -1, -1, 0, -1, 1, -1];
/** A moved spot stands beside its own unit class where a member of that class stands within this many times their spacing of it. */
const BESIDE = 1.5;
/** The search for a place widens by `FitOptions.ring` this many times before it takes any place within reach. */
const RINGS = 6;
/**
 * The steps of a grid out to `reach` each way (along the facing, across it), in the order a moved spot tries them:
 * its own file first, the nearest place behind or ahead (behind first where both are as near), then the files next
 * to it on either side, and so on outwards. So the members of a rank that move together still stand in a rank, and
 * the ranks that move into the same files stand one behind the other.
 */
function steps(reach: number): Int16Array {
  const all: [number, number][] = [];
  for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) if (i || j) all.push([i, j]);
  all.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]) || Math.abs(a[0]) - Math.abs(b[0]) || a[0] - b[0] || a[1] - b[1]);
  return Int16Array.from(all.flat());
}
const STEPS = new Map<number, Int16Array>();

/**
 * Fit the spots of formation `f` (about (x, y), facing (dx, dy)) to the ground. Where most of it fits, the formation
 * stays as it is laid out, exactly where the game put it: every member whose body is clear on its spot (its middle and the edge of its
 * body round it can be stood on, `fits`) keeps it, whatever the formation's shape, and nothing moves a spot that is
 * kept. Only the members whose spots cannot be stood on like that (in a wall, right beside one so that the body
 * would reach into it, or on ground that is not on the goal's side of the walls, as the game judges it) step aside,
 * each on its own:
 *
 * - A spot whose body is clear is given up all the same where the way to it is a long way round (`FitOptions.detour`,
 *   with `FitOptions.walk`): its member steps aside like one whose spot is blocked.
 * - A moved spot goes to the nearest free place of the formation's own grid: whole spacings of its member from the
 *   spot it had, along the facing and across it, so the moved members stand in straight rows with the formation's
 *   facing and spacing. It stays in its own file where there is a place in it, behind or ahead, and only then takes
 *   one in the files beside it (nearest the goal first by the way there, see `FitOptions.walk`). In that order it
 *   takes the first free place right beside its own unit class (a member of that class standing within `BESIDE`
 *   spacings), so a class whose spots are partly taken still stands in one piece; only without such a place, the
 *   first free place of any. A place is free when the member's body is clear of what cannot be stood on and no
 *   other spot is nearer than the two members' spacings.
 * - The members are moved rank class by rank class from the front, and within a rank class unit class by unit class
 *   (`FormationUnit.kind`), each from the member nearest the goal outwards: the front ranks take the places nearest
 *   their own, the ranks behind the next, and a unit class stays together.
 *
 * Where more than `FitOptions.gather` of the spots cannot be kept (and the game gives `FitOptions.walk`), moving them
 * one by one leaves the army in strips and scattered pieces along the walls. The formation is given up then, and
 * the whole army gathers about (x, y), as near it as the ground lets everybody stand by the way there (inside a room
 * and outside its door alike: gathering does not ask `fits`, only whether a body is clear by `FitOptions.body`, or
 * without it whether its middle and the points round its edge have a way there by `walk`):
 *
 * - The members stand within the least distance of (x, y) by `walk` that takes them all.
 * - The rank classes keep their order along the facing: each in turn takes the frontmost free places there, on a grid
 *   of its own (the spacing of its largest members), from the row the rank class before it came back to.
 * - A rank class's places are cut from the left into its unit classes as they stand side by side in the formation:
 *   each unit class is a block, parted only where a wall parts the ground.
 * - The gathered army faces as the formation does (the facing given with the order, or else the direction the army
 *   arrives in). Ordered to face against the way it comes in, its rear ranks pass through the front ranks to their
 *   places: that is the facing asked for, not a fault.
 * @param units The members `f` was made from, in the same order.
 * @param fits Whether the point can be stood on: open ground on the goal's side of the walls.
 */
export function fitFormation(f: Pick<Formation, 'sx' | 'sy'>, units: readonly FormationUnit[], x: number, y: number, dx: number, dy: number,
  fits: (x: number, y: number) => boolean, options: Partial<FitOptions> = {}): FormationFit {
  const gap = options.gap ?? DEFAULT_FORMATION_OPTIONS.gap, reach = options.reach ?? 80, walk = options.walk ?? null, ring = options.ring ?? Infinity, body = options.body ?? null, detour = options.detour ?? 1.5, clumpAt = options.gather ?? 0.25;
  const n = units.length;
  const dl = dmath.hypot(dx, dy);
  if (dl < 1e-4) {
    dx = 0;
    dy = -1;
  } else {
    dx /= dl;
    dy /= dl;
  }
  const lx = -dy, ly = dx;
  const out: FormationFit = { sx: Float32Array.from(f.sx), sy: Float32Array.from(f.sy), moved: new Uint8Array(n), count: 0, left: 0 };
  const sp = (m: number): number => units[m].radius * 2 + gap;
  const kind = (m: number): number => units[m].kind ?? 0;

  // The spots that stand, in squares as large as the largest spacing: a spot's neighbours are in the squares round it
  let cell = 0;
  for (let m = 0; m < n; m++) cell = Math.max(cell, sp(m));
  const at = new Map<number, number[]>();
  const key = (px: number, py: number): number => Math.floor(px / cell) * 0x10000 + Math.floor(py / cell);
  const put = (m: number): void => {
    const k = key(out.sx[m], out.sy[m]), list = at.get(k);
    if (list) list.push(m);
    else at.set(k, [m]);
  };
  /** Over the spots that stand within `far` of a point, until `each` returns true; returns whether it did. */
  const near = (px: number, py: number, far: number, each: (j: number, d: number) => boolean): boolean => {
    const x0 = Math.floor((px - far) / cell), x1 = Math.floor((px + far) / cell), y0 = Math.floor((py - far) / cell), y1 = Math.floor((py + far) / cell);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const list = at.get(cx * 0x10000 + cy);
        if (!list) continue;
        for (const j of list) if (each(j, dmath.hypot(out.sx[j] - px, out.sy[j] - py))) return true;
      }
    }
    return false;
  };

  /** Whether member m's body at a point is clear by `open`, at its middle and at eight points round its edge. */
  const edges = (m: number, px: number, py: number, open: (x: number, y: number) => boolean): boolean => {
    if (!open(px, py)) return false;
    // (the eight points a little outside the body)
    const b = units[m].radius * EDGE_OUT, c = b * Math.SQRT1_2;
    for (let k = 0; k < 8; k++) {
      const a = k & 1 ? c : b;
      if (!open(px + (EDGE[k * 2] * dx + EDGE[k * 2 + 1] * lx) * a, py + (EDGE[k * 2] * dy + EDGE[k * 2 + 1] * ly) * a)) return false;
    }
    return true;
  };
  /** Whether member m's body is clear of what cannot be stood on at a point: its middle, and its body by `FitOptions.body` or else at eight points round its edge. */
  const clear = (m: number, px: number, py: number): boolean => {
    if (body) return fits(px, py) && body(px, py, units[m].radius);
    return edges(m, px, py, fits);
  };
  const todo: number[] = [];
  /** Whether the way to a point is a long way round (see `FitOptions.detour`). */
  const round = (px: number, py: number): boolean => {
    if (!walk) return false;
    const straight = dmath.hypot(px - x, py - y), way = walk(px, py);
    return way > detour * straight && way > straight + 2 * cell;
  };
  for (let m = 0; m < n; m++) {
    if (clear(m, f.sx[m], f.sy[m]) && !round(f.sx[m], f.sy[m])) put(m);
    else todo.push(m);
  }
  /**
   * The formation does not fit: its members gather about (x, y) on the ground that is nearest by the way there
   * (see `fitFormation`). Returns false, leaving the spots as they were, where they cannot all be placed.
   */
  const gathered = (): boolean => {
    // The rank classes from the front, each with its members by where they stand in the formation: from the front
    // row back, and of a row from the left
    const fwd = (m: number): number => (f.sx[m] - x) * dx + (f.sy[m] - y) * dy, lat = (m: number): number => (f.sx[m] - x) * lx + (f.sy[m] - y) * ly;
    const ranks = new Map<number, number[]>();
    for (let m = 0; m < n; m++) {
      const list = ranks.get(units[m].row);
      if (list) list.push(m);
      else ranks.set(units[m].row, [m]);
    }
    const order = [...ranks.keys()].sort((a, b) => a - b);
    // Gathering goes by the way there, not by the goal's side of the walls (`fits`): ground through a door and
    // outside the room is as good as ground inside. A body stands where `body` finds it clear, or without `body`,
    // where its middle and the points round its edge all have a way there
    const open = (px: number, py: number): boolean => walk!(px, py) < Infinity;
    const standable = (m: number, px: number, py: number): boolean => (body ? body(px, py, units[m].radius) : edges(m, px, py, open));
    const was = { sx: out.sx.slice(), sy: out.sy.slice() };
    // (the gathered army faces as the formation does, whichever way it comes in)
    const ex = dx, ey = dy, kx = lx, ky = ly;
    /** Places everybody within `most` of (x, y) by the way there; false where they do not all find a place. */
    const within = (most: number): boolean => {
      at.clear();
      // (how far along the facing the rank class before came back to: the next one stands from there on back, and does
      // not fill the odd places left free among the ranks ahead)
      let back = Infinity;
      for (const row of order) {
        const list = ranks.get(row)!;
        // (a rank class stands on one grid, at the spacing of its largest members)
        let s = 0;
        for (const m of list) s = Math.max(s, sp(m));
        const big = list.reduce((a, m) => (units[m].radius > units[a].radius ? m : a), list[0]);
        const far = Math.ceil(most / s), places: number[] = [];
        for (let i = Math.min(far, Math.floor(back / s + 0.5)); i >= -far; i--) {
          for (let j = -far; j <= far; j++) {
            const px = x + (ex * i + kx * j) * s, py = y + (ey * i + ky * j) * s;
            if (!(walk!(px, py) <= most) || !standable(big, px, py)) continue;
            if (near(px, py, (s + cell) / 2, (k, d) => d < ((s + sp(k)) / 2) * APART)) continue;
            places.push(i, j);
            if (places.length === 2 * list.length) break;
          }
          if (places.length === 2 * list.length) break;
        }
        if (places.length < 2 * list.length) return false;
        // The frontmost places there are, cut from the left into the unit classes as they stand side by side in the
        // formation, each class a block; in its block every member takes the place that answers its own
        const cut = Array.from({ length: list.length }, (_, k) => k).sort((a, b) => places[2 * a + 1] - places[2 * b + 1] || places[2 * b] - places[2 * a]);
        const kinds = new Map<number, number[]>();
        for (const m of list) {
          const k = kinds.get(kind(m));
          if (k) k.push(m);
          else kinds.set(kind(m), [m]);
        }
        const mean = (ms: number[]): number => ms.reduce((a, m) => a + lat(m), 0) / ms.length;
        const blocks = [...kinds.entries()].sort((a, b) => mean(a[1]) - mean(b[1]) || a[0] - b[0]);
        let next = 0;
        for (const [, ms] of blocks) {
          const mine = cut.slice(next, next + ms.length).sort((a, b) => places[2 * b] - places[2 * a] || places[2 * a + 1] - places[2 * b + 1]);
          next += ms.length;
          ms.sort((a, b) => fwd(b) - fwd(a) || lat(a) - lat(b) || a - b);
          // (row by row of the block: the members that take a row stand in it in their order from the left)
          for (let k = 0; k < mine.length;) {
            let e = k;
            while (e < mine.length && places[2 * mine[e]] === places[2 * mine[k]]) e++;
            const row = ms.slice(k, e).sort((a, b) => lat(a) - lat(b) || a - b);
            for (let q = k; q < e; q++) {
              const m = row[q - k], i = places[2 * mine[q]], j = places[2 * mine[q] + 1];
              out.sx[m] = x + (ex * i + kx * j) * s;
              out.sy[m] = y + (ey * i + ky * j) * s;
            }
            k = e;
          }
        }
        for (const m of list) put(m);
        back = places[places.length - 2] * s;
      }
      return true;
    };
    // The least distance by the way that takes everybody: doubled from the breadth of a square they would fill, then
    // narrowed down to half a spacing
    const top = reach * cell;
    const least = (): number => {
      let lo = 0, hi = Math.sqrt(n) * cell * 0.5;
      while (!within(hi)) {
        lo = hi;
        hi *= 2;
        if (lo > top) return -1;
      }
      while (hi - lo > cell / 2) {
        const mid = (lo + hi) / 2;
        if (within(mid)) hi = mid;
        else lo = mid;
      }
      within(hi);
      return hi;
    };
    const fail = (): boolean => {
      out.sx.set(was.sx);
      out.sy.set(was.sy);
      at.clear();
      for (let m = 0; m < n; m++) if (!todo.includes(m)) put(m);
      return false;
    };
    if (least() < 0) return fail();
    out.moved.fill(1);
    out.count = n;
    return true;
  };
  if (!todo.length) return out;
  if (walk && todo.length > clumpAt * n && gathered()) return out;
  const far = (m: number): number => (f.sx[m] - x) ** 2 + (f.sy[m] - y) ** 2;
  todo.sort((a, b) => units[a].row - units[b].row || kind(a) - kind(b) || far(a) - far(b) || a - b);
  let grid = STEPS.get(reach);
  if (!grid) STEPS.set(reach, grid = steps(reach));

  for (const m of todo) {
    const s = sp(m);
    /** Whether the member can stand at a point: its body is clear there, and no spot is too near. */
    const free = (px: number, py: number): boolean => clear(m, px, py) && !near(px, py, (s + cell) / 2, (j, d) => d < ((s + sp(j)) / 2) * APART);
    /** Whether a member of its own unit class stands right beside a point: within a spacing and a half. */
    const beside = (px: number, py: number): boolean => near(px, py, BESIDE * cell, (j, d) => kind(j) === kind(m) && d < ((s + sp(j)) / 2) * BESIDE);
    let px = NaN, py = NaN;
    // First a place right beside its own unit class, so that the class stands in one piece, then any place; either
    // way the places within one ring of the goal by the way there first, then within two, ...; at last any
    for (let own = 1; own >= 0 && Number.isNaN(px); own--) {
      for (let pass = 1; pass <= RINGS + 1 && Number.isNaN(px); pass++) {
        const most = walk && ring < Infinity && pass <= RINGS ? ring * pass : Infinity;
        for (let c = 0; c < grid.length; c += 2) {
          const qx = f.sx[m] + (dx * grid[c] + lx * grid[c + 1]) * s, qy = f.sy[m] + (dy * grid[c] + ly * grid[c + 1]) * s;
          if (most < Infinity && !(walk!(qx, qy) <= most)) continue;
          if (round(qx, qy)) continue;
          if (own && !beside(qx, qy)) continue;
          if (!free(qx, qy)) continue;
          px = qx;
          py = qy;
          break;
        }
        if (most === Infinity) break;
      }
    }
    out.sx[m] = px;
    out.sy[m] = py;
    out.moved[m] = 1;
    out.count++;
    if (Number.isNaN(px)) out.left++;
    else put(m);
  }
  return out;
}

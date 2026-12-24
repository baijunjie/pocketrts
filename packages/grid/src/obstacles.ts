/**
 * Contacts between unit bodies and static obstacles: walls drawn along chains of cells, and blocked cells.
 *
 * Every obstacle is a convex piece with the same rounded-box geometry as a unit, so `bodyContact` measures them all. A
 * joined wall cell contributes one band per link, from its centre to the border with the neighbour, a lone one a round
 * post, and a blocked cell a square. Walls join other walls and the blocked cells they touch, so no slit stays open.
 *
 * To separate a body, each piece in the way gives a few straight lines that clear it (its own faces and the body's).
 * The nearest clear place lies on one line or where two meet. Each candidate is checked against all pieces nearby, and
 * one that hits a new piece adds the lines of that piece.
 */
import { type Body, bodyContact, type BodyContact } from './body.js';
import { chainLinks } from './chain.js';
import { DIRX, DIRY } from './dirs.js';

/** The outside of the map is open. Block its outer ring if bodies must stay on it. */
export interface ObstacleMap {
  w: number;
  h: number;
  /** Side of a cell in world units. */
  cellSize: number;
  /**
   * Half the wall's thickness per cell in world units, 0 where there is none. Counts as at most half a cell. Walls join
   * neighbouring walls as in `chainLinks`, and neighbouring blocked cells unless tested alone: diagonal ones only where
   * neither cell in between has a wall or is blocked.
   */
  walls?: ArrayLike<number>;
  /** Nonzero for cells solid from edge to edge. A cell that also has a wall counts as the wall only. */
  blocked?: ArrayLike<number>;
}

/** Test the walls alone, for places where the game itself manages the blocked cells (a bridge). */
export type ObstacleLayers = 'all' | 'walls';

/** `clear`: nothing overlapped. `moved`: separated. `stuck`: found no clear place nearby. */
export type SettleResult = 'clear' | 'moved' | 'stuck';

interface Piece {
  readonly shape: { -readonly [K in keyof Body]: Body[K] };
  /** The centre. */
  x: number;
  y: number;
  square: boolean;
  /** Square: a bit per open side in DIRX / DIRY numbering. Band or post: `THROUGH`, `END` or `CORNER` at its cell's centre. */
  open: number;
  /** How often its lines were added to the candidates. */
  tries: number;
}

/** Overlap still counted as touching, as a share of a cell. Leaves room for positions kept in single precision. */
const SLOP = 1e-4;
/** More lines than a body meets in practice. Bounds the work for one that fits nowhere. */
const MAX_LINES = 64;
/** A rounded piece gives another line when a candidate meets it elsewhere. Once more is enough on ordinary maps. */
const MAX_TRIES = 2;

/** Whether a wall goes on past a cell's centre, stops there or turns there. */
const THROUGH = 0, END = 1, CORNER = 2;

/** Reads the map's arrays on every call, so edits apply at once. Keep one per map: the working storage is reused. */
export class ObstacleContacts {
  private readonly pieces: Piece[] = [];
  private count = 0;
  /** Lines a pivot must be beyond: nx * x + ny * y >= at. */
  private readonly nx = new Float64Array(MAX_LINES);
  private readonly ny = new Float64Array(MAX_LINES);
  private readonly at = new Float64Array(MAX_LINES);
  private lines = 0;
  /** Squared distance to the nearest clear place found. */
  private best = 0;
  private readonly contact: BodyContact = { gap: 0, x: 0, y: 0 };
  private readonly linked = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < this.map.w && y < this.map.h && this.map.walls![y * this.map.w + x] > 0;

  constructor(private readonly map: ObstacleMap) {
    if (!(map.cellSize > 0 && Number.isFinite(map.cellSize))) throw new RangeError('cellSize must be positive and finite');
  }

  /** Whether a body with its pivot at (x, y) overlaps no obstacle. Touching is clear. */
  isClear(body: Body, x: number, y: number, layers: ObstacleLayers = 'all'): boolean {
    this.gather(body, x, y, 0, layers);
    for (let i = 0; i < this.count; i++) if (this.overlaps(body, this.pieces[i], x, y)) return false;
    return true;
  }

  /**
   * Write the nearest clear pivot position to `out`. The heading stays as it is. The pivot moves in a straight line that
   * crosses no wall and no blocked cell, except out of the one it stands in, so a nose that swung through a wall comes
   * back to the pivot's side. When `stuck`, `out` is the given position. The search ends `body.bound` plus one cell away.
   * Keep the pivot inside the body: a `forwardOffset` beyond `halfLength` lets the body lie across a wall from it.
   *
   * `maxPush`, in world units, ends the search earlier: only places nearer than that count, and `stuck` means there is
   * none. Pass it when moving a unit step by step. Without it one call can move a body several cells, and a pivot
   * already inside a blocked cell may leave on the far side.
   */
  settle(body: Body, x: number, y: number, out: { x: number; y: number }, layers: ObstacleLayers = 'all', maxPush = Infinity): SettleResult {
    if (!(maxPush >= 0)) throw new RangeError('maxPush must be at least 0');
    out.x = x;
    out.y = y;
    if (this.isClear(body, x, y, layers)) return 'clear';
    const full = body.bound + this.map.cellSize, reach = Math.min(full, maxPush);
    // Walls in the pivot's way count too, also where it lies outside the body
    const outside = Math.max(0, Math.abs(body.offsetX) - body.extentX, Math.abs(body.offsetY) - body.extentY);
    this.gather(body, x, y, Math.min(full, reach + outside), layers);
    this.lines = 0;
    for (let i = 0; i < this.count; i++) {
      const piece = this.pieces[i];
      if (this.overlaps(body, piece, x, y)) this.addLines(body, piece, x, y);
    }
    this.best = reach * reach;
    let found = false;
    const { nx, ny, at } = this;
    // `lines` can grow while the candidates are checked
    for (let i = 0; i < this.lines; i++) {
      const push = at[i] - nx[i] * x - ny[i] * y;
      if (push > 0 && this.consider(body, x, y, x + nx[i] * push, y + ny[i] * push, out)) found = true;
      for (let j = 0; j < i; j++) {
        const det = nx[i] * ny[j] - ny[i] * nx[j];
        if (Math.abs(det) > 1e-6 && this.consider(body, x, y,
          (at[i] * ny[j] - ny[i] * at[j]) / det, (nx[i] * at[j] - at[i] * nx[j]) / det, out)) found = true;
      }
    }
    return found ? 'moved' : 'stuck';
  }

  /** Take (px, py) if it is clear, within reach of (x, y) and nearer to it than the best so far. */
  private consider(body: Body, x: number, y: number, px: number, py: number, out: { x: number; y: number }): boolean {
    const dx = px - x, dy = py - y, d2 = dx * dx + dy * dy;
    if (d2 >= this.best || !this.reachable(x, y, px, py)) return false;
    for (let i = 0; i < this.count; i++) {
      const piece = this.pieces[i];
      if (!this.overlaps(body, piece, px, py)) continue;
      if (piece.tries < MAX_TRIES) this.addLines(body, piece, px, py);
      return false;
    }
    this.best = d2;
    out.x = px;
    out.y = py;
    return true;
  }

  /** Collect the pieces a body can touch when its pivot is within `reach` of (x, y). */
  private gather(body: Body, x: number, y: number, reach: number, layers: ObstacleLayers): void {
    const { w, h, cellSize: T, walls } = this.map, blocked = layers === 'all' ? this.map.blocked : undefined;
    const mx = x + body.offsetX, my = y + body.offsetY, ex = body.extentX + reach, ey = body.extentY + reach;
    this.count = 0;
    // A wall can stick out of its cell by up to half a cell
    const x0 = Math.max(0, Math.floor((mx - ex) / T - 0.5)), x1 = Math.min(w - 1, Math.floor((mx + ex) / T + 0.5));
    const y0 = Math.max(0, Math.floor((my - ey) / T - 0.5)), y1 = Math.min(h - 1, Math.floor((my + ey) / T + 0.5));
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const c = cy * w + cx, wall = walls ? walls[c] : 0;
        if (!(wall > 0) && !blocked?.[c]) continue;
        const half = Math.min(wall, T / 2), px = (cx + 0.5) * T, py = (cy + 0.5) * T;
        if (Math.abs(px - mx) >= ex + T / 2 + half || Math.abs(py - my) >= ey + T / 2 + half) continue;
        if (!(wall > 0)) {
          let open = 0;
          for (let d = 0; d < 8; d += 2) if (!this.solid(blocked!, cx + DIRX[d], cy + DIRY[d])) open |= 1 << d;
          this.add(px, py, 1, 0, T / 2, T / 2, 0, true, open);
          continue;
        }
        const links = chainLinks(this.linked, cx, cy) | (blocked ? this.buildingLinks(blocked, cx, cy) : 0);
        if (!links) {
          this.add(px, py, 1, 0, 0, 0, half, false, END);
          continue;
        }
        const centre = !(links & (links - 1)) ? END : turns(links) ? CORNER : THROUGH;
        for (let d = 0; d < 8; d++) {
          if (!(links & (1 << d))) continue;
          const unit = d & 1 ? Math.SQRT1_2 : 1;
          this.add((cx + 0.5 + DIRX[d] / 4) * T, (cy + 0.5 + DIRY[d] / 4) * T, DIRX[d] * unit, DIRY[d] * unit,
            T / 4 / unit, 0, half, false, centre);
        }
      }
    }
  }

  /** The blocked neighbours a wall joins, in the numbering of `chainLinks` and by the same rule for diagonals. */
  private buildingLinks(blocked: ArrayLike<number>, cx: number, cy: number): number {
    let mask = 0;
    for (let d = 0; d < 8; d++) {
      const x = cx + DIRX[d], y = cy + DIRY[d];
      if (!this.solid(blocked, x, y)) continue;
      if (d & 1 && (this.solid(blocked, x, cy) || this.solid(blocked, cx, y) || this.linked(x, cy) || this.linked(cx, y))) continue;
      mask |= 1 << d;
    }
    return mask;
  }

  private solid(blocked: ArrayLike<number>, cx: number, cy: number): boolean {
    const { w, h, walls } = this.map, c = cy * w + cx;
    return cx >= 0 && cy >= 0 && cx < w && cy < h && !!blocked[c] && !(walls && walls[c] > 0);
  }

  private add(x: number, y: number, fx: number, fy: number, length: number, width: number, rounding: number,
    square: boolean, open: number): void {
    let piece = this.pieces[this.count];
    if (!piece) {
      piece = {
        shape: { fx: 1, fy: 0, offsetX: 0, offsetY: 0, lengthRadius: 0, widthRadius: 0, rounding: 0, extentX: 0, extentY: 0, bound: 0 },
        x: 0, y: 0, square: false, open: 0, tries: 0,
      };
      this.pieces.push(piece);
    }
    this.count++;
    const { shape } = piece;
    shape.fx = fx;
    shape.fy = fy;
    shape.lengthRadius = length;
    shape.widthRadius = width;
    shape.rounding = rounding;
    piece.x = x;
    piece.y = y;
    piece.square = square;
    piece.open = open;
    piece.tries = 0;
  }

  /** Leaves the contact in `this.contact`. */
  private overlaps(body: Body, piece: Piece, x: number, y: number): boolean {
    return bodyContact(body, piece.shape, x - piece.x, y - piece.y, 'separate', this.contact).gap < -SLOP * this.map.cellSize;
  }

  /** Add the lines that clear a piece the body overlaps with its pivot at (x, y), from the contact just measured. */
  private addLines(body: Body, piece: Piece, x: number, y: number): void {
    piece.tries++;
    const { shape, open } = piece, { contact } = this;
    // Only the roundings overlap: the nearest points give the one direction that matters
    if (contact.gap + body.rounding + shape.rounding > SLOP * this.map.cellSize) {
      this.addLine(contact.x, contact.y, contact.x * x + contact.y * y - contact.gap);
      return;
    }
    for (let k = 0; k < 8; k++) {
      const of = k < 4 ? shape : body, sign = k & 1 ? -1 : 1;
      const dx = sign * (k & 2 ? -of.fy : of.fx), dy = sign * (k & 2 ? of.fx : of.fy);
      // Where the obstacle goes on, a way out along it only leads into the next piece
      if (piece.square) {
        if ((dx > 0 && !(open & 1)) || (dy > 0 && !(open & 4)) || (dx < 0 && !(open & 16)) || (dy < 0 && !(open & 64))) continue;
      } else if (!(k === 2 || k === 3 || (open === CORNER && k >= 4)
        || (open === END && (!shape.lengthRadius || dx * shape.fx + dy * shape.fy <= 0)))) continue;
      const depth = body.rounding + shape.rounding
        + Math.abs(dx * body.fx + dy * body.fy) * body.lengthRadius + Math.abs(dy * body.fx - dx * body.fy) * body.widthRadius
        + Math.abs(dx * shape.fx + dy * shape.fy) * shape.lengthRadius + Math.abs(dy * shape.fx - dx * shape.fy) * shape.widthRadius;
      this.addLine(dx, dy, dx * (piece.x - body.offsetX) + dy * (piece.y - body.offsetY) + depth);
    }
  }

  private addLine(nx: number, ny: number, at: number): void {
    if (this.lines === MAX_LINES) return;
    this.nx[this.lines] = nx;
    this.ny[this.lines] = ny;
    this.at[this.lines++] = at;
  }

  /** Whether the straight way from (ax, ay) to (bx, by) crosses no wall and no blocked cell but the one it starts in. */
  private reachable(ax: number, ay: number, bx: number, by: number): boolean {
    const dx = bx - ax, dy = by - ay, slop = SLOP * this.map.cellSize;
    for (let i = 0; i < this.count; i++) {
      const { shape, x, y, square, open } = this.pieces[i], l = shape.lengthRadius;
      if (square) {
        // A side shared with another blocked cell belongs to both, or a way along it would lead between them
        if (!misses(open, l, slop, ax - x, ay - y, ax - x, ay - y) || misses(open, l, slop, ax - x, ay - y, bx - x, by - y)) continue;
        if (Math.abs(dx * (y - ay) - dy * (x - ax)) <= (Math.abs(dx) + Math.abs(dy)) * (l + slop)) return false;
        continue;
      }
      const sa = shape.fx * (ay - y) - shape.fy * (ax - x), sb = shape.fx * (by - y) - shape.fy * (bx - x);
      if (!((sa > 0 && sb < 0) || (sa < 0 && sb > 0))) continue;
      const mid = dx * (y - ay) - dy * (x - ax), end = (dx * shape.fy - dy * shape.fx) * l;
      if (Math.abs(mid) <= Math.abs(end)) return false;
    }
    return true;
  }
}

/** Whether all links lie within 135 degrees, which leaves an outer corner on the other side. */
function turns(links: number): boolean {
  for (let d = 0; d < 8; d++) if (!(((links | links << 8) >> d) & 0xf0)) return true;
  return false;
}

/**
 * Whether both points, relative to the centre of a square, lie beyond the same side of it. An open side may be touched. A
 * closed one reaches `slop` into its neighbour, as rounding could otherwise put a point on the line between them in neither.
 */
function misses(open: number, l: number, slop: number, ax: number, ay: number, bx: number, by: number): boolean {
  return Math.min(ax, bx) > (open & 1 ? l - slop : l + slop) || Math.min(ay, by) > (open & 4 ? l - slop : l + slop)
    || -Math.max(ax, bx) > (open & 16 ? l - slop : l + slop) || -Math.max(ay, by) > (open & 64 ? l - slop : l + slop);
}

/** A moving rank must not pull files back through a passage entrance. */
import { dmath } from '@pocketrts/determinism';
import { DIR_HERE, DIRX, DIRY } from './dirs.js';
import type { March, MarchGround, MarchCrossSection } from './marchTypes.js';
import { flowDirection, type FlowField } from './flowfield.js';

/** A straight reach between two walls, up to the first opening on either side. */
export interface Passage {
  dx: number;
  dy: number;
  entry: number;
  exit: number;
  left: number;
  right: number;
  /** The far end opens sideways with a wall across the way ahead. */
  bend: boolean;
  outward: Map<number, boolean>;
  outwardField?: FlowField;
  outwardVersion?: number;
}

export function occupies(gr: MarchGround, p: Passage, cell: number): boolean {
  const x = (cell % gr.w + 0.5) * gr.cellSize, y = (Math.floor(cell / gr.w) + 0.5) * gr.cellSize;
  const along = x * p.dx + y * p.dy, across = y * p.dx - x * p.dy;
  return along >= p.entry && along < p.exit && across >= p.left && across < p.right;
}

/** The two ends of the same passage can lead to different shortest
 * routes. Trace the field from the cell each member actually enters. */
export function leadsOn(gr: MarchGround, p: Passage, field: FlowField, start: number): boolean {
  if (field.dead || gr.stale?.(field)) return false;
  // The field and cache are cell-based. Trace from the cell centre so
  // a member on the west or north grid line gets the same result.
  const T = gr.cellSize, x = (start % gr.w + 0.5) * T, y = (Math.floor(start / gr.w) + 0.5) * T;
  if (p.outwardField !== field || p.outwardVersion !== field.version) {
    p.outward.clear();
    p.outwardField = field;
    p.outwardVersion = field.version;
  }
  const known = p.outward.get(start);
  if (known !== undefined) return known;
  if (field.pending) gr.finish(field);
  let cell = start, along = x * p.dx + y * p.dy, across = y * p.dx - x * p.dy;
  const limit = (p.exit - p.entry + p.right - p.left) / T;
  for (let k = 0; k < limit && along >= p.entry && across >= p.left && across < p.right; k++) {
    const dir = flowDirection(field, cell);
    if (dir >= DIR_HERE) break;
    along += T * (DIRX[dir] * p.dx + DIRY[dir] * p.dy);
    across += T * (DIRY[dir] * p.dx - DIRX[dir] * p.dy);
    if (along >= p.exit) break;
    cell += DIRX[dir] + DIRY[dir] * gr.w;
  }
  const forward = along >= p.exit;
  p.outward.set(start, forward);
  return forward;
}

function passageAt(gr: MarchGround, g: March, x: number, y: number): Passage | undefined {
  const T = gr.cellSize, start = gr.cellAt(x, y);
  const cx = start % gr.w, cy = Math.floor(start / gr.w);
  const wall = (u: number, v: number) => u >= 0 && v >= 0 && u < gr.w && v < gr.h && gr.blocked(v * gr.w + u);
  const limit = Math.ceil(g.width / T);
  // The front can already be facing across the exit while the rear
  // still walks along the street. During deployment use the bearing
  // from this file to the stopped front to identify the occupied axis.
  const distance = g.tail ? dmath.hypot(g.x - x, g.y - y) : 0;
  const hx = distance > T ? (g.x - x) / distance : g.hx;
  const hy = distance > T ? (g.y - y) / distance : g.hy;
  for (let axis = 0; axis < 2; axis++) {
    const dx = axis ? 0 : Math.sign(hx), dy = axis ? Math.sign(hy) : 0;
    if (dx * hx + dy * hy < 0.5) continue;
    let l = 1, r = 1;
    while (l <= limit && !wall(cx + dy * l, cy - dx * l)) l++;
    while (r <= limit && !wall(cx - dy * r, cy + dx * r)) r++;
    if (l + r - 1 > limit) continue;
    // The whole cross-section must stay open. Checking only the file's
    // own lane lets an outer pair of walls hide a narrower street inside.
    const enclosed = (n: number) => {
      const u = cx + dx * n, v = cy + dy * n;
      if (!wall(u + dy * l, v - dx * l) || !wall(u - dy * r, v + dx * r)) return false;
      for (let j = 1 - l; j < r; j++) if (wall(u - dy * j, v + dx * j)) return false;
      return true;
    };
    let n = 1;
    while (enclosed(n)) n++;
    if (gr.lineBlocked(x, y, x + dx * n * T, y + dy * n * T)) continue;
    let back = 0;
    while (enclosed(-back - 1)) back++;
    // Two unrelated rocks or steps in a riverbank can bracket an open
    // field for a cell. Only a sustained channel constrains direction.
    const width = l + r - 1;
    // A short mouth can also lead directly into an elbow: the opposite
    // wall keeps the file in the channel through the turn.
    const u = cx + dx * (n + width), v = cy + dy * (n + width);
    let bend = true;
    for (let j = 1 - l; j < r; j++) {
      if (!wall(u - dy * j, v + dx * j)) { bend = false; break; }
    }
    if (bend && gr.lineBlocked(x, y, x + dx * (n + width - 1) * T, y + dy * (n + width - 1) * T)) bend = false;
    if (n + back < width && !bend) continue;
    const a = (cx + 0.5) * dx + (cy + 0.5) * dy, b = (cy + 0.5) * dx - (cx + 0.5) * dy;
    return { dx, dy, bend, entry: (a - back - 0.5) * T, exit: (a + n - 0.5) * T,
      left: (b - l + 0.5) * T, right: (b + r - 0.5) * T, outward: new Map() };
  }
  return undefined;
}

/** Find the street the member entered, not the one its moving place
 * happens to be in. The place can disappear behind a wall after the
 * member has already passed the mouth, inside the turn itself. */
export function onwardPassage(gr: MarchGround, g: March, field: FlowField, x: number, y: number): Passage | undefined {
  const here = passageAt(gr, g, x, y);
  if (here) return leadsOn(gr, here, field, gr.cellAt(x, y)) ? here : undefined;

  // A turn fits within one channel width of the facing wall. Stop at
  // the first enclosed section behind us and test the field there.
  const T = gr.cellSize, limit = Math.ceil(g.width / T);
  for (let axis = 0; axis < 2; axis++) {
    const dx = axis ? 0 : Math.sign(g.hx), dy = axis ? Math.sign(g.hy) : 0;
    if (dx * g.hx + dy * g.hy < 0.5) continue;
    let ahead = 1;
    while (ahead <= limit && gr.standable(x + dx * ahead * T, y + dy * ahead * T)) ahead++;
    for (let back = 1; back + ahead - 1 <= limit; back++) {
      const u = x - dx * back * T, v = y - dy * back * T;
      if (!gr.standable(u, v)) break;
      const p = passageAt(gr, g, u, v);
      if (!p || p.dx !== dx || p.dy !== dy) continue;
      const past = x * dx + y * dy - p.exit;
      if (p.bend && past >= 0 && past < p.right - p.left && leadsOn(gr, p, field, gr.cellAt(u, v))) return p;
      break;
    }
  }
  return undefined;
}

/** The files that are still arriving at an occupied entrance can follow
 * their neighbours. Do not choose a passage for anyone outside it. */
export function occupiedPassages(gr: MarchGround, g: March, units: ArrayLike<number>,
  x: Float32Array, y: Float32Array, radius: Float32Array): Passage[] {
  const passages: Passage[] = [];
  for (let k = 0; k < units.length; k++) {
    const i = units[k];
    const cell = gr.cellAt(x[i], y[i]);
    if (passages.some(p => occupies(gr, p, cell))) continue;
    const p = passageAt(gr, g, x[i], y[i]);
    // A file still straddling the entrance can turn on the approach.
    // Wait for one whole body inside before anchoring the entire army.
    if (p && x[i] * p.dx + y[i] * p.dy >= p.entry + radius[i]) passages.push(p);
  }
  return passages;
}

/** Files already between two walls can only form up inside that street.
 * Adjacent streets count towards the frontage again on the approach. */
export function occupiedSection(passages: Passage[], x: number, y: number): MarchCrossSection | undefined {
  for (const p of passages) {
    const along = x * p.dx + y * p.dy, across = y * p.dx - x * p.dy;
    if (along >= p.entry && along < p.exit && across >= p.left && across < p.right) {
      return { axisX: -p.dy, axisY: p.dx, positive: p.right - across, negative: across - p.left };
    }
  }
  return undefined;
}

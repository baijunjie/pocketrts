/** A fixed oblique passage between two banks. Geometry is in cells, so the same map can be drawn and measured. */
import { GridGround, type GridGroundOptions, type MarchGround } from '@pocketrts/grid';

export type CrossingMode = 'cells' | 'movement' | 'section';
export let dx = 1, dy = 0;

export function setCrossingAngle(degrees: number): void {
  const angle = degrees * Math.PI / 180;
  dx = Math.cos(angle);
  dy = Math.sin(angle);
}
export const cx = 36.4023, cy = 22.3020, halfWidth = 1.55, halfLength = 6.25;
export const along = (x: number, y: number): number => (x - cx) * dx + (y - cy) * dy;
export const across = (x: number, y: number): number => -(x - cx) * dy + (y - cy) * dx;

export function onBankOrDeck(x: number, y: number): boolean {
  return Math.abs(along(x, y)) >= halfLength || Math.abs(across(x, y)) <= halfWidth;
}

/** First contact with water. Clip the segment to the river, then test its two ends against the deck edges. */
function waterReach(a: number, b: number, u: number, v: number, radius: number): number {
  const length = halfLength + radius, width = halfWidth - radius;
  const da = b - a, du = v - u;
  let enter = 0, leave = 1;
  if (da === 0) {
    if (Math.abs(a) >= length) return 1;
  } else {
    const t0 = (-length - a) / da, t1 = (length - a) / da;
    enter = Math.max(0, Math.min(t0, t1));
    leave = Math.min(1, Math.max(t0, t1));
    if (leave <= enter) return 1;
  }
  if (Math.abs(u + du * enter) > width) return enter;
  const end = u + du * leave;
  return Math.abs(end) <= width ? 1 : (Math.sign(end) * width - u) / du;
}

/** Fraction of a segment inside the map's open interior along one coordinate. */
function edgeReach(a: number, b: number, lo: number, hi: number): number {
  if (a < lo || a > hi) return 0;
  return b < lo ? (lo - a) / (b - a) : b > hi ? (hi - a) / (b - a) : 1;
}

export class CrossingGround extends GridGround {
  readonly crossSection?: MarchGround['crossSection'];

  constructor(options: GridGroundOptions, mode: 'movement' | 'section') {
    super(options);
    if (mode === 'section') this.crossSection = (x, y) => {
      const u = across(x / this.cellSize, y / this.cellSize);
      if (Math.abs(along(x / this.cellSize, y / this.cellSize)) > halfLength || Math.abs(u) > halfWidth) return;
      return { axisX: -dy, axisY: dx, negative: (halfWidth + u) * this.cellSize, positive: (halfWidth - u) * this.cellSize };
    };
  }

  override standable(x: number, y: number): boolean {
    return this.lineReach(x, y, x, y) === 1;
  }

  override lineReach(ax: number, ay: number, bx: number, by: number, radius = 0): number {
    const cell = this.cellSize;
    ax /= cell;
    ay /= cell;
    bx /= cell;
    by /= cell;
    const r = radius / cell;
    return Math.min(edgeReach(ax, bx, 1 + r, this.w - 1 - r), edgeReach(ay, by, 1 + r, this.h - 1 - r),
      waterReach(along(ax, ay), along(bx, by), across(ax, ay), across(bx, by), r));
  }

  probeBlocked(ax: number, ay: number, bx: number, by: number): boolean {
    return this.lineBlocked(ax, ay, bx, by);
  }
}

import { dmath } from '@pocketrts/determinism';

export type BodyShape = { radius: number } | {
  halfLength: number;
  halfWidth: number;
  /** Both default to zero. Positive offset moves the centre along the heading. */
  forwardOffset?: number;
  cornerRadius?: number;
};

/** A box core swept by a disc. Coordinates are relative to the unit's pivot. */
export interface Body {
  readonly fx: number;
  readonly fy: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly lengthRadius: number;
  readonly widthRadius: number;
  readonly rounding: number;
  /** Half extents about the centre and a bounding radius about the pivot. */
  readonly extentX: number;
  readonly extentY: number;
  readonly bound: number;
}

/** Prepare once per heading change. Radians from +x towards +y, default zero. */
export function orientBody(shape: BodyShape, radians = 0): Body {
  const round = 'radius' in shape ? shape.radius : shape.cornerRadius ?? 0;
  const l = 'radius' in shape ? 0 : shape.halfLength - round;
  const w = 'radius' in shape ? 0 : shape.halfWidth - round;
  const offset = 'radius' in shape ? 0 : shape.forwardOffset ?? 0;
  if (![round, l, w, offset, radians].every(Number.isFinite) || round < 0 || l < 0 || w < 0) {
    throw new RangeError('body dimensions must be finite and nonnegative, rounding must fit, offset and radians must be finite');
  }
  const fx = dmath.cos(radians), fy = dmath.sin(radians);
  return {
    fx, fy, offsetX: fx * offset, offsetY: fy * offset, lengthRadius: l, widthRadius: w, rounding: round,
    extentX: Math.abs(fx) * l + Math.abs(fy) * w + round,
    extentY: Math.abs(fy) * l + Math.abs(fx) * w + round,
    bound: dmath.hypot(l + Math.abs(offset), w) + round,
  };
}

export interface BodyContact {
  /** Negative on overlap. Move the first body along (x, y) by -gap to separate. */
  gap: number;
  x: number;
  y: number;
}

function project(b: Body, dx: number, dy: number, x: number, y: number, extent: number, out: BodyContact): void {
  const along = dx * x + dy * y;
  const gap = Math.abs(along) - extent - Math.abs(b.fx * x + b.fy * y) * b.lengthRadius
    - Math.abs(b.fx * y - b.fy * x) * b.widthRadius;
  if (gap <= out.gap) return;
  out.gap = gap;
  out.x = along < 0 ? -x : x;
  out.y = along < 0 ? -y : y;
}

// For disjoint convex boxes a closest pair includes a vertex. In the reverse pass negate
// the second box's points, so every candidate still points from the second to the first.
function corners(a: Body, b: Body, dx: number, dy: number, nearest: number, out: BodyContact): number {
  for (let i = a.lengthRadius ? -1 : 1; i <= 1; i += 2) {
    for (let j = a.widthRadius ? -1 : 1; j <= 1; j += 2) {
      const x = dx + a.fx * i * a.lengthRadius - a.fy * j * a.widthRadius;
      const y = dy + a.fy * i * a.lengthRadius + a.fx * j * a.widthRadius;
      const u = x * b.fx + y * b.fy, v = y * b.fx - x * b.fy;
      const du = u - Math.max(-b.lengthRadius, Math.min(b.lengthRadius, u));
      const dv = v - Math.max(-b.widthRadius, Math.min(b.widthRadius, v));
      const d2 = du * du + dv * dv;
      if (d2 >= nearest) continue;
      if (d2 === 0) return 0;
      nearest = d2;
      out.x = du * b.fx - dv * b.fy;
      out.y = du * b.fy + dv * b.fx;
    }
  }
  return nearest;
}

/** Pivot difference a − b. In 'separate' mode positive gaps are lower bounds.
 * Default 'exact' gives signed surface distance. Supply out to reuse storage. */
export function bodyContact(a: Body, b: Body, dx: number, dy: number, mode: 'exact' | 'separate' = 'exact',
  out: BodyContact = { gap: 0, x: 0, y: 0 }): BodyContact {
  dx += a.offsetX - b.offsetX;
  dy += a.offsetY - b.offsetY;
  const radius = a.rounding + b.rounding;
  out.gap = -Infinity;
  project(b, dx, dy, a.fx, a.fy, a.lengthRadius, out);
  project(b, dx, dy, -a.fy, a.fx, a.widthRadius, out);
  project(a, dx, dy, b.fx, b.fy, b.lengthRadius, out);
  project(a, dx, dy, -b.fy, b.fx, b.widthRadius, out);
  if (out.gap > 0 && (mode === 'exact' || out.gap <= radius)) {
    const nx = out.x, ny = out.y;
    const first = corners(a, b, dx, dy, Infinity, out);
    out.gap = Math.sqrt(corners(b, a, dx, dy, first, out));
    // At touching cores normalization can amplify projection roundoff into an arbitrary direction.
    const tolerance = 16 * Number.EPSILON * Math.max(Math.abs(dx), Math.abs(dy),
      a.lengthRadius, a.widthRadius, b.lengthRadius, b.widthRadius);
    if (out.gap > tolerance) {
      out.x /= out.gap;
      out.y /= out.gap;
    } else {
      out.x = nx;
      out.y = ny;
    }
  }
  out.gap -= radius;
  return out;
}

const RECT = { fx: 1, fy: 0, offsetX: 0, offsetY: 0, lengthRadius: 0, widthRadius: 0, rounding: 0, extentX: 0, extentY: 0, bound: 0 };
const RECT_CONTACT: BodyContact = { gap: 0, x: 0, y: 0 };

/** Distance from the surface of a body with its pivot at (x, y) to an axis-aligned rectangle, such as a building.
 * Negative on overlap. */
export function bodyRectGap(body: Body, x: number, y: number, minX: number, minY: number, maxX: number, maxY: number): number {
  RECT.lengthRadius = (maxX - minX) / 2;
  RECT.widthRadius = (maxY - minY) / 2;
  return bodyContact(body, RECT, x - (minX + maxX) / 2, y - (minY + maxY) / 2, 'exact', RECT_CONTACT).gap;
}

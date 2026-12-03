import type { Point } from './point.js';

/**
 * Position, 0 (farthest) to 1 (nearest), of `zoom` on a zoom slider spanning `min` to `max`. The slider is
 * logarithmic: every equal stretch of it multiplies the zoom by the same factor. Out-of-range zooms clamp to the ends.
 */
export function zoomToFraction(zoom: number, min: number, max: number): number {
  const f = Math.log(zoom / min) / Math.log(max / min);
  return Math.max(0, Math.min(1, f));
}

/** The inverse of `zoomToFraction`; fractions outside 0 to 1 clamp to the ends. */
export function fractionToZoom(f: number, min: number, max: number): number {
  return min * (max / min) ** Math.max(0, Math.min(1, f));
}

/** Share of a joystick's radius near its centre that reads as no push: a thumb never lands exactly in the middle. */
export const STICK_DEAD = 0.12;
/** Power applied to a joystick's push beyond the dead zone: above 1, the middle of the range is slower, for fine moves. */
export const STICK_CURVE = 1.5;

/**
 * A joystick's reading for a thumb `dx`, `dy` from its centre, with a stick `radius`: a vector in the thumb's
 * direction, 0 inside the dead zone, 1 long at the rim and beyond, rising as the `curve` power in between.
 */
export function stickVector(dx: number, dy: number, radius: number, dead = STICK_DEAD, curve = STICK_CURVE): Point {
  const d = Math.hypot(dx, dy);
  const m = radius > 0 ? d / radius : 0;
  if (m <= dead) return { x: 0, y: 0 };
  const k = Math.min(1, (m - dead) / (1 - dead)) ** curve / d;
  return { x: dx * k, y: dy * k };
}

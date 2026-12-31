import type { Point } from './point.js';

/**
 * How two pointers moved from one position to the next: the change in their spacing, the angle their connecting line
 * turned through and where their midpoint was before and after.
 */
export interface PinchStep {
  /** New spacing over old spacing; 1 when the pointers are too close together to measure. */
  scale: number;
  /**
   * Angle in radians, in (−π, π], that the line from the first pointer to the second turned through. Positive is
   * clockwise on a screen whose y axis points down; 0 when the pointers are too close together to measure.
   */
  rotation: number;
  /** Spacing before a measurable step in screen units. Supplied by `pinchStep` when both spans meet the minimum. */
  span0?: number;
  /** Signed change in spacing in screen units, or zero below the minimum span. Supplied by `pinchStep`. */
  spanDelta?: number;
  /** Which pointer moved if only one did. Undefined for simultaneous moves and unchanged pairs. */
  singlePointer?: 'a' | 'b';
  /** First pointer's screen displacement when both moved or neither did. Supplied by `pinchStep` in place of `singlePointer`. */
  deltaA?: Point;
  /** Midpoint before the step. */
  x0: number;
  y0: number;
  /** Midpoint after the step. */
  x1: number;
  y1: number;
}

/** Below this spacing, in coordinate units, two pointers are treated as one point: no scale and no rotation. */
export const MIN_PINCH_SPAN = 1;

/**
 * The step two pointers made from `a0`, `b0` to `a1`, `b1`. When either spacing is below `minSpan` the direction and
 * length of their connecting line are noise, so the step neither scales nor rotates; the midpoints still move.
 */
export function pinchStep(a0: Point, b0: Point, a1: Point, b1: Point, minSpan = MIN_PINCH_SPAN): PinchStep {
  const x0 = (a0.x + b0.x) / 2, y0 = (a0.y + b0.y) / 2, x1 = (a1.x + b1.x) / 2, y1 = (a1.y + b1.y) / 2;
  const d0 = Math.hypot(b0.x - a0.x, b0.y - a0.y), d1 = Math.hypot(b1.x - a1.x, b1.y - a1.y);
  const movedA = a0.x !== a1.x || a0.y !== a1.y, movedB = b0.x !== b1.x || b0.y !== b1.y;
  const singlePointer = movedA === movedB ? undefined : movedA ? 'a' : 'b';
  const deltaA = singlePointer ? undefined : { x: a1.x - a0.x, y: a1.y - a0.y };
  if (!(d0 >= minSpan && d1 >= minSpan)) return { scale: 1, rotation: 0, x0, y0, x1, y1, spanDelta: 0, singlePointer, deltaA };
  let rotation = Math.atan2(b1.y - a1.y, b1.x - a1.x) - Math.atan2(b0.y - a0.y, b0.x - a0.x);
  // Fold into (−π, π]: a line crossing the ±π boundary has turned a little, not almost a full circle
  if (rotation > Math.PI) rotation -= 2 * Math.PI;
  else if (rotation <= -Math.PI) rotation += 2 * Math.PI;
  return { scale: d1 / d0, rotation, x0, y0, x1, y1, span0: d0, spanDelta: d1 - d0, singlePointer, deltaA };
}

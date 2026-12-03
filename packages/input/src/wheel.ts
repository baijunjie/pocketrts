/** The fields of a `wheel` event that classify it. `wheelDeltaY` is non-standard (Chrome and Safari have it). */
export interface WheelSample {
  deltaX: number;
  deltaY: number;
  /** 0 pixels, 1 lines, 2 pages, as in `WheelEvent.deltaMode`. */
  deltaMode: number;
  wheelDeltaY?: number;
}

/** Pixels per line when a wheel event counts in lines (`deltaMode` 1, Firefox's mouse wheel). */
export const WHEEL_LINE = 33;

/** A wheel event's deltas in pixels; a page (`deltaMode` 2) counts as `pageSize` pixels. */
export function wheelPixels(e: WheelSample, pageSize: number): { dx: number; dy: number } {
  const unit = e.deltaMode === 1 ? WHEEL_LINE : e.deltaMode === 2 ? pageSize : 1;
  return { dx: e.deltaX * unit, dy: e.deltaY * unit };
}

/**
 * Whether a single wheel event looks like it came from a trackpad. A page cannot learn the device, so this goes by
 * the event's traits:
 * - counting in lines or pages (`deltaMode` ≠ 0, Firefox's mouse wheel) is a mouse;
 * - a horizontal component is a trackpad (a mouse wheel scrolls vertically only; Shift+wheel, which browsers turn
 *   horizontal, is taken for a trackpad too, which only makes it pan);
 * - on Chrome and Safari a trackpad's `wheelDeltaY` is exactly −3 × `deltaY`, a mouse wheel's is not (±120 a notch);
 * - without `wheelDeltaY`, a small fractional delta is a trackpad: a wheel notch moves tens of pixels or more.
 */
export function looksLikeTrackpad(e: WheelSample): boolean {
  if (e.deltaMode !== 0) return false;
  if (e.deltaX !== 0) return true;
  if (e.deltaY === 0) return false;
  if (e.wheelDeltaY !== undefined && e.wheelDeltaY !== 0) return e.wheelDeltaY === -3 * e.deltaY;
  return !Number.isInteger(e.deltaY) && Math.abs(e.deltaY) < 50;
}

/** Seconds between two wheel events beyond which the second starts a new burst (one swipe and its inertia is one). */
export const WHEEL_BURST_GAP = 0.3;

/**
 * Tells a mouse wheel from a trackpad over a burst of wheel events. The burst takes the kind of its first event and
 * turns into a trackpad if a later event looks like one, never back into a mouse: the tail of an inertial scroll looks
 * like a wheel, and a burst flipping between panning and zooming is worse than either.
 */
export class WheelClassifier {
  private last = -Infinity;
  private pad = false;

  constructor(private readonly gap = WHEEL_BURST_GAP) {}

  /** `now` is in seconds. */
  classify(e: WheelSample, now: number): 'trackpad' | 'mouse' {
    const fresh = now - this.last > this.gap;
    this.last = now;
    const pad = looksLikeTrackpad(e);
    if (fresh) this.pad = pad;
    else if (pad) this.pad = true;
    return this.pad ? 'trackpad' : 'mouse';
  }
}

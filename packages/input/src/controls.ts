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

/** What presses a control: a pointer id, or any string for a key. */
export type PressId = number | string;

/**
 * Who presses one on-screen control. The newest press always takes over, because an interrupted touch may never
 * report its end, and whatever the replaced press sends later is ignored. Use it as is for a button that acts while held.
 */
export class ControlInput {
  private owner: PressId | null = null;

  get press(): PressId | null { return this.owner; }

  down(id: PressId): void { this.owner = id; }

  /** Returns whether `id` was the current press, which has now ended. */
  up(id: PressId): boolean {
    return id === this.owner && this.release();
  }

  /** End the current press, if any, without completing it. Returns whether there was one. */
  release(): boolean {
    const held = this.owner !== null;
    this.owner = null;
    return held;
  }
}

/** Offsets are from the joystick's centre, in the units of `radius`, with y down the screen. */
export class JoystickInput extends ControlInput {
  private stick: Point = { x: 0, y: 0 };
  private thumb: Point = { x: 0, y: 0 };

  constructor(private readonly dead = STICK_DEAD, private readonly curve = STICK_CURVE) {
    super();
  }

  /** The reading of `stickVector`, ready for `CameraController.holdPan`. */
  get value(): Readonly<Point> { return this.stick; }
  /** Where to draw the knob, from the centre. */
  get knob(): Readonly<Point> { return this.thumb; }

  /** Reads the thumb at `dx`, `dy`. The knob stays within `reach` of the centre. */
  move(id: PressId, dx: number, dy: number, radius: number, reach = radius): void {
    if (id !== this.press) return;
    const k = Math.min(1, reach / (Math.hypot(dx, dy) || 1));
    this.stick = stickVector(dx, dy, radius, this.dead, this.curve);
    this.thumb = { x: dx * k, y: dy * k };
  }

  override release(): boolean {
    this.stick = { x: 0, y: 0 };
    this.thumb = { x: 0, y: 0 };
    return super.release();
  }
}

/**
 * Position, 0 to 1, that centres a handle on `at` along a track, or null when the track has no room to move it.
 * `reversed` puts 0 at the far end, as in right-to-left text or on a vertical track.
 */
export function trackFraction(at: number, length: number, handle = 0, reversed = false): number | null {
  const room = length - handle;
  if (!(room > 0)) return null;
  const f = Math.max(0, Math.min(1, (at - handle / 2) / room));
  return reversed ? 1 - f : f;
}

export class SliderInput extends ControlInput {
  private position = 0;

  /** `keyStep` is what an arrow key adds or removes. */
  constructor(value = 0, private readonly keyStep = 0.125) {
    super();
    this.set(value);
  }

  /** 0 to 1. */
  get value(): number { return this.position; }

  /** Values out of range clamp to the ends, and `NaN` (a zoom range with no extent) to 0. */
  set(value: number): void {
    this.position = value > 0 ? Math.min(1, value) : 0;
  }

  /** Follow a value changed elsewhere. The press wins while there is one. */
  sync(value: number): void {
    if (this.press === null) this.set(value);
  }

  move(id: PressId, value: number): void {
    if (id === this.press) this.set(value);
  }

  /** Apply an arrow key, Home or End. Returns false for any other key. `rtl` swaps the left and right arrows. */
  key(key: string, rtl = false): boolean {
    const forward = rtl ? 'ArrowLeft' : 'ArrowRight', back = rtl ? 'ArrowRight' : 'ArrowLeft';
    if (key === 'ArrowUp' || key === forward) this.set(this.position + this.keyStep);
    else if (key === 'ArrowDown' || key === back) this.set(this.position - this.keyStep);
    else if (key === 'Home') this.set(0);
    else if (key === 'End') this.set(1);
    else return false;
    return true;
  }
}

/** A tap, or a hold when `holdMs` is given. Times are monotonic milliseconds. */
export class PressInput extends ControlInput {
  private from: Point = { x: 0, y: 0 };
  private since = 0;

  /** Omit `holdMs` to report a tap however long the press lasts. */
  constructor(private readonly holdMs = Infinity, private readonly tapSlop = 8) {
    super();
  }

  override down(id: PressId, at: Point = { x: 0, y: 0 }, nowMs = 0): void {
    super.down(id);
    this.from = { x: at.x, y: at.y };
    this.since = nowMs;
  }

  /** Moving farther than the slop ends the press for good. */
  move(id: PressId, at: Point): void {
    if (id === this.press && Math.hypot(at.x - this.from.x, at.y - this.from.y) > this.tapSlop) this.release();
  }

  /** Poll while pressed. Returns true once, when the hold is due, which ends the press. */
  held(nowMs: number): boolean {
    return this.press !== null && nowMs - this.since >= this.holdMs && this.release();
  }

  /** Complete the press. Call `move` first when the release has a position of its own. */
  finish(id: PressId, nowMs: number): 'tap' | 'hold' | undefined {
    if (id !== this.press) return undefined;
    if (this.held(nowMs)) return 'hold';
    this.release();
    return 'tap';
  }
}

/** Clockwise degrees to turn a compass needle that points up when the camera's yaw is `northYaw`. */
export function needleDegrees(yaw: number, northYaw = 0): number {
  // Finer steps than a tenth of a degree would restyle the page without a visible change.
  return Math.round((yaw - northYaw) * 1800 / Math.PI) / 10;
}

import { clusterCenter } from './focus.js';
import { edgeSpeed, exitDirection, EDGE_ZONE, EXIT_BAND } from './edge.js';
import { fractionToZoom, zoomToFraction } from './controls.js';
import type { PinchStep } from './pinch.js';
import type { Point } from './point.js';
import { WheelClassifier, wheelPixels, WHEEL_BURST_GAP, type WheelSample } from './wheel.js';

/**
 * The game's camera as the controller drives it. The controller reads and writes these fields and calls `clamp` after
 * every change; it never projects anything itself.
 *
 * - `x`, `y` place the camera on the ground: adding `dx`, `dy` to them must shift every `toWorld` result by `dx`,
 *   `dy` (a look-at point, usually). The controller keeps its anchors itself, so the rig may zoom, turn and tilt
 *   about any pivot.
 * - `zoom` grows as the camera moves in; the controller keeps it within its `minZoom` and `maxZoom` options.
 * - `yaw` and `pitch` are written only when the `rotate` and `tilt` options enable them (they are read once, for the
 *   default home orientation). Adding to `yaw` must turn the ground on screen clockwise (on a y-down screen), as two
 *   fingers twisting clockwise do.
 */
export interface CameraRig {
  x: number;
  y: number;
  zoom: number;
  yaw?: number;
  pitch?: number;
  /** View size in screen units (the coordinates every screen position passed to the controller is in). */
  readonly width: number;
  readonly height: number;
  /**
   * The ground point under screen position `sx`, `sy`, for the camera as it is now.
   *
   * The controller moves the camera by differences between results (or between a target and a result), so the result
   * must vary smoothly with the screen position and shift with `x`, `y` as described above. Do not plug in a picking
   * function that returns the first surface hit along the view ray: walls, roofs or bridge decks under the view give
   * two nearby points on the same steep face (the camera barely moves) or one on a deck and one under it (the camera
   * moves backwards). A horizontal plane through the camera's look-at point is the usual choice.
   */
  toWorld(sx: number, sy: number): Point;
  /** Bring the camera back within the game's bounds (position, pitch range); called after every change. */
  clamp?(): void;
}

/** Why following ended: the player moved the camera, the target is gone, or `stopFollow()` was called. */
export type FollowEnd = 'moved' | 'lost' | 'stopped';

/** What a wheel event did. */
export type WheelAction = 'pinch' | 'zoom' | 'pan' | 'orbit' | 'ignored';

/** A wheel event as `wheel()` takes it: the sample plus the modifier keys. */
export interface WheelInput extends WheelSample {
  /** Set on trackpad pinches by every browser, and on Ctrl+wheel. */
  ctrlKey?: boolean;
  altKey?: boolean;
}

/**
 * How fast held pans and edge scrolling move at full push, in screen units a second: a fixed number, or a function of
 * the view's size, read each `update`, so the speed follows the view as it is resized (`(w, h) => 1.5 * h` crosses
 * one and a half view heights a second whatever the window size or pixel ratio).
 */
export type PanSpeed = number | ((width: number, height: number) => number);

export interface CameraOptions {
  /** Whether the camera turns (`yaw`): turn keys, twisting fingers, orbit drags. Default false. */
  rotate?: boolean;
  /** Whether the camera tilts (`pitch`): orbit drags. Default false. */
  tilt?: boolean;
  /** Zoom range. Defaults 0.25 and 4. */
  minZoom?: number;
  maxZoom?: number;
  /** Held pans' and edge scrolling's speed at full push; see `PanSpeed`. Default one view height a second. */
  panSpeed?: PanSpeed;
  /** Wheel zoom: the zoom is multiplied by `exp(-deltaY × wheelZoomRate)`. Default 0.0015 per pixel. */
  wheelZoomRate?: number;
  /** Ctrl+wheel (trackpad pinch) zoom, per pixel, with each event's delta capped at ±50. Default 0.01. */
  pinchWheelRate?: number;
  /** Finger pinches pan and zoom together (default) or lock to one action until the pair breaks. */
  pinchMode?: 'combined' | 'exclusive';
  /** Screen units of midpoint or per-finger radial travel before an exclusive pinch locks. Default 6. */
  pinchSlop?: number;
  /** Held zoom (`holdZoom`) speed: the zoom is multiplied by `exp(zoomSpeed)` per second. Default 1.5. */
  zoomSpeed?: number;
  /** Turn keys' speed in radians per second. Default 1.5. */
  turnSpeed?: number;
  /** A turn key released within `turnTapTime` seconds completes a turn of `turnStep` radians. Defaults 0.25 and π/4. */
  turnTapTime?: number;
  turnStep?: number;
  /** Orbit drags: radians of turn and of tilt per screen unit dragged. Defaults 0.006 and 0.004. */
  orbitTurn?: number;
  orbitTilt?: number;
  /** How fast following closes in: the gap shrinks by `1 − exp(−followRate × dt)` each update. Default 4. */
  followRate?: number;
  /**
   * How far, in screen units, a pinch's midpoint must drift from where the pinch began to count as panning, which ends
   * following. Default 10.
   */
  followBreak?: number;
  /** Edge scrolling's zone and exit band, see `EDGE_ZONE` and `EXIT_BAND`. */
  edgeZone?: number;
  exitBand?: number;
  /** See `WHEEL_BURST_GAP`, in seconds. */
  wheelBurstGap?: number;
  /** The orientation `reset()` returns to. Defaults to the rig's `yaw` and `pitch` when the controller is made. */
  homeYaw?: number;
  homePitch?: number;
  /**
   * Whether fingers are on the screen (`GestureRecognizer.active`, say). Safari reports a finger pinch as gesture
   * events as well as pointer events; trackpad pinches and Ctrl+wheel are ignored while this is true. Default: only
   * while a pinch from `pinchStart` is in progress.
   */
  fingersDown?(): boolean;
  /** Following ended. */
  onFollowEnd?(reason: FollowEnd): void;
}

/** Ignore about two degrees of initial angular jitter without requiring a pan or zoom for a pure twist. */
const TWIST_SLOP = 0.04;

/** Filter finger motion before the camera accounts for pan drift or applies an anchor. */
class ExclusivePinch {
  private mode: 'pan' | 'zoom' | null = null;
  private scale = 1;
  private spanDelta: number | null = 0;
  private rotation = 0;
  private readonly travel = { a: { x: 0, y: 0 }, b: { x: 0, y: 0 } };
  private soloReports = 0;
  private twisting = false;

  constructor(private readonly x: number, private readonly y: number) {}

  filter(step: PinchStep, slop: number, twist: boolean): PinchStep | null {
    let { x0, y0, scale, rotation } = step;
    if (!this.mode) {
      x0 = this.x;
      y0 = this.y;
      this.scale *= scale;
      scale = this.scale;
      this.spanDelta = this.spanDelta === null || step.spanDelta === undefined ? null : this.spanDelta + step.spanDelta;
      this.rotation = twist ? this.rotation + rotation : 0;

      const pan = Math.hypot(step.x1 - x0, step.y1 - y0);
      // Half the span change is each finger's radial travel. Hand-built steps without spacing use
      // a nominal radius of 100 screen units (one unit per percent of zoom).
      const zoom = this.spanDelta === null ? 100 * Math.abs(scale - 1) : Math.abs(this.spanDelta) / 2;
      const moving = Math.max(pan, zoom) > slop;
      const turning = this.twisting || Math.abs(this.rotation) >= TWIST_SLOP;

      if (step.singlePointer) {
        // Only one finger moved, so it travelled twice as far as the midpoint. A jitter report
        // from its partner must not count as the other half of a simultaneous move.
        const finger = this.travel[step.singlePointer];
        finger.x += 2 * (step.x1 - step.x0);
        finger.y += 2 * (step.y1 - step.y0);
        const { a, b } = this.travel;
        const paired = Math.min(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)) > slop;
        // Allow two staggered updates before treating sustained motion as a stationary-finger pinch.
        if (paired || (!moving && !turning)) this.soloReports = 0;
        else if (++this.soloReports <= 2) return null;
      } else this.soloReports = 0;
      if (moving) {
        // With one finger fixed, even a slight deviation from a radial spread makes pan larger.
        const radial = this.soloReports > 0 && zoom > slop && pan - zoom <= slop;
        this.mode = zoom >= pan || radial ? 'zoom' : 'pan';
      } else if (!turning) return null;
      this.twisting = true;
      rotation = this.rotation;
      this.rotation = 0;
    }
    if (this.mode === 'pan') return { x0, y0, x1: step.x1, y1: step.y1, scale: 1, rotation };
    return { x0: this.x, y0: this.y, x1: this.x, y1: this.y, scale: this.mode ? scale : 1, rotation };
  }
}

/** A held turn key or button: which way, how long it has been held, how far it has turned. */
interface TurnHold {
  dir: 1 | -1;
  time: number;
  turned: number;
  /** What was left of an easing turn when this one began: two quick taps make two steps. */
  carry: number;
}

/**
 * Maps input from every device to the same camera actions: pan, zoom about an anchor, turn, tilt, reset, focus and
 * follow. It holds no camera state of its own beyond what is in progress (held keys, the pinch, following); the
 * camera lives in the game's `CameraRig`.
 *
 * Call `update(dt)` once a frame to apply held input, easing and following.
 */
export class CameraController {
  /** Whether the mouse at the edge of the view scrolls (the player's setting). */
  edgeScroll = true;
  /**
   * Whether twisting two fingers turns the camera, when `rotate` is on. A touch control scheme with a joystick for
   * panning may twist; a desktop one where fingers only pan and zoom may not.
   */
  twist = true;
  /**
   * Held pans' and edge scrolling's speed at full push (the `panSpeed` option, or the player's scroll speed setting).
   * Keys, joystick and edge all move at it, so the game passes `holdPan` directions as they are, without scaling.
   */
  panSpeed: PanSpeed;

  private readonly o: Required<Omit<CameraOptions, 'homeYaw' | 'homePitch' | 'fingersDown' | 'onFollowEnd' | 'panSpeed'>>;
  private readonly home: { yaw: number; pitch: number };
  private readonly wheels: WheelClassifier;
  private readonly fingersDown: () => boolean;
  private readonly onFollowEnd?: (reason: FollowEnd) => void;
  private readonly pans = new Map<string, Point>();
  private zoomHold = 0;
  private readonly turns: TurnHold[] = [];
  /** A tap targets an absolute yaw so consecutive taps can add up to more than half a turn. */
  private spinTo: number | 'home' | null = null;
  private hover: { x: number; y: number; pressed: boolean } | null = null;
  private out: { dx: number; dy: number } | null = null;
  private touchPinch = false;
  private exclusive: ExclusivePinch | null = null;
  /** How far the finger pinch's midpoint has drifted since it began. */
  private drift = { x: 0, y: 0 };
  private gesture: { zoom: number; live: boolean } | null = null;
  private target: (() => Point | null) | null = null;

  constructor(readonly rig: CameraRig, options: CameraOptions = {}) {
    this.o = {
      rotate: options.rotate ?? false,
      tilt: options.tilt ?? false,
      minZoom: options.minZoom ?? 0.25,
      maxZoom: options.maxZoom ?? 4,
      wheelZoomRate: options.wheelZoomRate ?? 0.0015,
      pinchWheelRate: options.pinchWheelRate ?? 0.01,
      pinchMode: options.pinchMode ?? 'combined',
      pinchSlop: options.pinchSlop ?? 6,
      zoomSpeed: options.zoomSpeed ?? 1.5,
      turnSpeed: options.turnSpeed ?? 1.5,
      turnTapTime: options.turnTapTime ?? 0.25,
      turnStep: options.turnStep ?? Math.PI / 4,
      orbitTurn: options.orbitTurn ?? 0.006,
      orbitTilt: options.orbitTilt ?? 0.004,
      followRate: options.followRate ?? 4,
      followBreak: options.followBreak ?? 10,
      edgeZone: options.edgeZone ?? EDGE_ZONE,
      exitBand: options.exitBand ?? EXIT_BAND,
      wheelBurstGap: options.wheelBurstGap ?? WHEEL_BURST_GAP,
    };
    this.panSpeed = options.panSpeed ?? ((_w, h) => h);
    this.home = { yaw: options.homeYaw ?? rig.yaw ?? 0, pitch: options.homePitch ?? rig.pitch ?? 0 };
    this.wheels = new WheelClassifier(this.o.wheelBurstGap);
    this.fingersDown = options.fingersDown ?? (() => this.touchPinch);
    this.onFollowEnd = options.onFollowEnd;
  }

  /** Whether the camera turns, as set by the `rotate` option. */
  get rotates(): boolean {
    return this.o.rotate;
  }

  /** Whether the camera tilts, as set by the `tilt` option. */
  get tilts(): boolean {
    return this.o.tilt;
  }

  get minZoom(): number {
    return this.o.minZoom;
  }

  get maxZoom(): number {
    return this.o.maxZoom;
  }

  // ---- Pan ----

  /**
   * Move the view by `dx`, `dy` screen units, as scrolling a page does: the ground that was at the centre plus
   * `dx`, `dy` comes to the centre. Ends following.
   */
  pan(dx: number, dy: number): void {
    const cx = this.rig.width / 2, cy = this.rig.height / 2;
    this.shift(this.rig.toWorld(cx + dx, cy + dy), this.rig.toWorld(cx, cy));
  }

  /** Drag the ground: the point under `x0`, `y0` comes under `x1`, `y1`. Ends following. */
  grab(x0: number, y0: number, x1: number, y1: number): void {
    this.shift(this.rig.toWorld(x0, y0), this.rig.toWorld(x1, y1));
  }

  /** Move the camera by `to − from` in world units; a real move ends following. */
  private shift(to: Point, from: Point): void {
    const dx = to.x - from.x, dy = to.y - from.y;
    if (!dx && !dy) return;
    this.endFollow('moved');
    this.moveBy(dx, dy);
  }

  private moveBy(dx: number, dy: number): void {
    this.rig.x += dx;
    this.rig.y += dy;
    this.rig.clamp?.();
  }

  private center(): Point {
    return { x: this.rig.width / 2, y: this.rig.height / 2 };
  }

  /**
   * Apply `change` (to zoom, yaw or pitch) so that the ground under screen `a` ends up under screen `b`: the anchor
   * of zooms, turns and tilts, whatever the rig pivots about. Bounds may stop it.
   */
  private anchored(a: Point, b: Point, change: () => void): void {
    const r = this.rig, before = r.toWorld(a.x, a.y);
    change();
    r.clamp?.();
    const after = r.toWorld(b.x, b.y);
    this.moveBy(before.x - after.x, before.y - after.y);
  }

  // ---- Zoom ----

  /**
   * Multiply the zoom by `factor` about screen position `x`, `y`: the ground under it stays under it, unless the
   * camera's bounds stop it. While following, the camera zooms about the centre instead and keeps following.
   */
  zoomAt(x: number, y: number, factor: number): void {
    const p = this.target ? this.center() : { x, y };
    this.anchored(p, p, () => (this.rig.zoom = this.clampZoom(this.rig.zoom * factor)));
  }

  /** Multiply the zoom by `factor` about the centre of the view. */
  zoomCenter(factor: number): void {
    const c = this.center();
    this.zoomAt(c.x, c.y, factor);
  }

  /** The zoom's position on a logarithmic slider, 0 (farthest) to 1 (nearest); see `zoomToFraction`. */
  get zoomFraction(): number {
    return zoomToFraction(this.rig.zoom, this.o.minZoom, this.o.maxZoom);
  }

  /** Zoom to a slider position about the centre of the view. */
  setZoomFraction(f: number): void {
    this.zoomCenter(fractionToZoom(f, this.o.minZoom, this.o.maxZoom) / this.rig.zoom);
  }

  private clampZoom(z: number): number {
    return Math.max(this.o.minZoom, Math.min(this.o.maxZoom, z));
  }

  // ---- Turn and tilt ----

  /** Turn by `rad` (positive turns the ground clockwise on screen) about the centre of the view. No-op without `rotate`. */
  turn(rad: number): void {
    if (!this.o.rotate || !rad) return;
    this.spinTo = null;
    this.setOrientation((this.rig.yaw ?? 0) + rad);
  }

  /** Add `rad` to the pitch, keeping the ground at the centre of the view. No-op without `tilt`. */
  tilt(rad: number): void {
    if (!this.o.tilt || !rad) return;
    if (this.spinTo === 'home') this.spinTo = null;
    this.setOrientation(undefined, (this.rig.pitch ?? 0) + rad);
  }

  private setOrientation(yaw?: number, pitch?: number): void {
    const c = this.center();
    this.anchored(c, c, () => {
      if (yaw !== undefined) this.rig.yaw = yaw;
      if (pitch !== undefined) this.rig.pitch = pitch;
    });
  }

  /**
   * An orbit drag (the middle mouse button, say) moved `dx`, `dy` screen units: dragging right turns by
   * `−dx × orbitTurn` (the camera swings right, the ground turns anticlockwise), dragging down tilts by
   * `dy × orbitTilt`. Each part applies only when enabled.
   */
  orbit(dx: number, dy: number): void {
    this.turn(-dx * this.o.orbitTurn);
    this.tilt(dy * this.o.orbitTilt);
  }

  /**
   * Restore the enabled axes about the view centre, dropping held and easing turns. Immediate by default.
   * Pass `true` to ease in `update(dt)` along the shortest turn to an equivalent home yaw.
   */
  reset(smooth = false): void {
    this.turns.length = 0;
    this.spinTo = null;
    if (smooth) {
      if (this.o.rotate || this.o.tilt) this.spinTo = 'home';
    } else {
      this.setOrientation(this.o.rotate ? this.home.yaw : undefined, this.o.tilt ? this.home.pitch : undefined);
    }
  }

  /**
   * A turn key or button went down (`dir` 1 turns the ground clockwise). While held it turns at `turnSpeed` in
   * `update`; released within `turnTapTime` it completes a `turnStep` turn, easing in.
   */
  pressTurn(dir: 1 | -1): void {
    if (!this.o.rotate || this.turns.some(t => t.dir === dir)) return;
    if (this.spinTo === 'home') this.spinTo = null;
    const carry = this.spinTo === null ? 0 : this.spinTo - (this.rig.yaw ?? 0);
    this.turns.push({ dir, time: 0, turned: 0, carry });
  }

  releaseTurn(dir: 1 | -1): void {
    const i = this.turns.findIndex(t => t.dir === dir);
    if (i < 0) return;
    const [t] = this.turns.splice(i, 1);
    if (t.time >= this.o.turnTapTime) return;
    const rest = dir * Math.max(0, this.o.turnStep - Math.abs(t.turned));
    if (rest || t.carry) this.spinTo = (this.rig.yaw ?? 0) + rest + t.carry;
  }

  // ---- Pinches ----

  /** Fingers formed a pinch pair (`GestureHandlers.pinchStart`). A trackpad pinch in progress stops driving. */
  pinchStart(): void {
    this.touchPinch = true;
    this.exclusive = null;
    this.drift = { x: 0, y: 0 };
    if (this.gesture) this.gesture.live = false;
  }

  /**
   * A finger pinch step (`GestureHandlers.pinch`), between `pinchStart` and `pinchEnd`: zoom by `scale` and turn by
   * `rotation` (when `rotate` and `twist`) about the midpoint, and pan by the midpoint's move, so the ground under the
   * fingers stays under them. In exclusive mode only the chosen motion applies. Zoom keeps the initial midpoint
   * fixed, so incidental drift cannot end following. Twist remains independent.
   *
   * While following, the camera zooms and turns about the centre and keeps following, until the midpoint has drifted
   * more than `followBreak` from where the pinch began: that is panning, and ends following. The drift is counted
   * over the whole pinch, because the recognizer reports one finger's move at a time: spreading the fingers moves the
   * midpoint back and forth, and a slow pan moves it a little each step.
   */
  pinch(step: PinchStep): void {
    if (this.o.pinchMode === 'exclusive') {
      this.exclusive ??= new ExclusivePinch(step.x0, step.y0);
      const motion = this.exclusive.filter(step, this.o.pinchSlop, this.o.rotate && this.twist);
      if (!motion) return;
      step = motion;
    }
    const r = this.rig;
    this.drift.x += step.x1 - step.x0;
    this.drift.y += step.y1 - step.y0;
    if (Math.hypot(this.drift.x, this.drift.y) > this.o.followBreak) this.endFollow('moved');
    const follow = this.target !== null, c = this.center();
    this.anchored(follow ? c : { x: step.x0, y: step.y0 }, follow ? c : { x: step.x1, y: step.y1 }, () => {
      r.zoom = this.clampZoom(r.zoom * step.scale);
      if (this.o.rotate && this.twist && step.rotation) {
        this.spinTo = null;
        r.yaw = (r.yaw ?? 0) + step.rotation;
      }
    });
  }

  /** The finger pinch ended (`GestureHandlers.pinchEnd`). */
  pinchEnd(): void {
    this.touchPinch = false;
    this.exclusive = null;
  }

  /**
   * A trackpad pinch reported as Safari's gesture events began (`gesturestart`). It is ignored while fingers are down
   * or a finger pinch is in progress, as are its changes.
   */
  trackpadPinchStart(): void {
    this.gesture = { zoom: this.rig.zoom, live: !this.touchPinch && !this.fingersDown() };
  }

  /** Safari's `gesturechange`: `scale` is relative to the start; zoom about `x`, `y` (the mouse). */
  trackpadPinchChange(scale: number, x: number, y: number): void {
    const g = this.gesture;
    if (!g || !g.live || !(scale > 0)) return;
    if (this.touchPinch || this.fingersDown()) {
      g.live = false;
      return;
    }
    this.zoomAt(x, y, (g.zoom * scale) / this.rig.zoom);
  }

  /** Safari's `gestureend`. */
  trackpadPinchEnd(): void {
    this.gesture = null;
  }

  // ---- Wheel ----

  /**
   * A wheel event at screen position `x`, `y`, `now` in seconds:
   * - with Ctrl (a trackpad pinch): zoom about `x`, `y`, unless fingers are down or a finger or Safari trackpad
   *   pinch is in progress, which drives this pinch alone;
   * - a mouse wheel (see `WheelClassifier`): zoom about `x`, `y`;
   * - a trackpad's two-finger scroll: pan like scrolling a page, or with Alt orbit as dragging the fingers would.
   */
  wheel(e: WheelInput, x: number, y: number, now: number, motion?: (dx: number, dy: number) => Point): WheelAction {
    const { dx, dy } = wheelPixels(e, this.rig.height);
    if (e.ctrlKey) {
      if (this.touchPinch || this.gesture || this.fingersDown()) return 'ignored';
      this.zoomAt(x, y, Math.exp(-Math.max(-50, Math.min(50, dy)) * this.o.pinchWheelRate));
      return 'pinch';
    }
    if (this.wheels.classify(e, now) === 'mouse') {
      this.zoomAt(x, y, Math.exp(-dy * this.o.wheelZoomRate));
      return 'zoom';
    }
    // Only trackpad motion needs conversion from CSS pixels to rig units.
    const delta = motion ? motion(dx, dy) : { x: dx, y: dy };
    if (e.altKey) {
      // The deltas run against the fingers (natural scrolling): orbit as the fingers moved
      this.orbit(-delta.x, -delta.y);
      return 'orbit';
    }
    this.pan(delta.x, delta.y);
    return 'pan';
  }

  // ---- Edge scrolling ----

  /**
   * The mouse is at `x`, `y` in the view (a panel over the view included). `pressed`: a button is down, so a drag (a
   * selection box, say) does not scroll the view away. Only mouse pointers should be passed: a finger lifted at the
   * edge must not keep scrolling.
   */
  hoverAt(x: number, y: number, pressed = false): void {
    this.hover = { x, y, pressed };
    this.out = null;
  }

  /**
   * The mouse left the page, last seen at `x`, `y` moving `mx`, `my`: keep scrolling the way it left (see
   * `exitDirection`) until it comes back (`hoverAt`) or `release()`.
   */
  leave(x: number, y: number, mx: number, my: number): void {
    const pressed = this.hover?.pressed ?? false;
    this.hover = null;
    this.out = pressed ? null
      : exitDirection(x, y, mx, my, this.rig.width, this.rig.height, this.o.exitBand, this.o.edgeZone);
  }

  /** Forget the mouse (it turned into a finger, or the game no longer wants edge scrolling from it). */
  hoverEnd(): void {
    this.hover = null;
    this.out = null;
  }

  // ---- Held input ----

  /**
   * Set a held pan from one `source` ('keys', 'stick', …): a direction in screen axes, 1 long at full push (longer
   * is faster). Sources add up; `0, 0` releases one.
   */
  holdPan(source: string, x: number, y: number): void {
    if (x || y) this.pans.set(source, { x, y });
    else this.pans.delete(source);
  }

  /** Held zoom about the centre (zoom keys): 1 in, −1 out, 0 stop. */
  holdZoom(dir: number): void {
    this.zoomHold = dir;
  }

  // ---- Focus and follow ----

  /** Bring world point `x`, `y` to the centre of the view. Ends following. */
  focus(x: number, y: number): void {
    const c = this.center(), g = this.rig.toWorld(c.x, c.y);
    this.endFollow('moved');
    this.moveBy(x - g.x, y - g.y);
  }

  /**
   * Focus on a group of units: the centroid of its densest cluster (see `clusterCenter`, with `radius` in world
   * units). Returns false, leaving the camera, for an empty list.
   */
  focusOn(xs: ArrayLike<number>, ys: ArrayLike<number>, list: ArrayLike<number>, radius: number): boolean {
    const p = clusterCenter(xs, ys, list, radius);
    if (!p) return false;
    this.focus(p.x, p.y);
    return true;
  }

  /**
   * Follow a target: each `update` the centre of the view closes in on the point it returns. Zooming and turning keep
   * following, the target staying at the centre; panning, focusing and edge scrolling end it, and so does the target
   * returning `null` (everyone followed is gone). Following something else replaces the current target without
   * ending it.
   */
  follow(target: () => Point | null): void {
    this.target = target;
  }

  /** Stop following; `onFollowEnd('stopped')` if something was followed. */
  stopFollow(): void {
    this.endFollow('stopped');
  }

  get following(): boolean {
    return this.target !== null;
  }

  private endFollow(reason: FollowEnd): void {
    if (!this.target) return;
    this.target = null;
    this.onFollowEnd?.(reason);
  }

  // ---- Frame ----

  /**
   * Apply held input, easing and following for `dt` seconds. `edge: false` pauses edge scrolling this frame (a dialog is
   * open, the page is not focused, the game is dragging something).
   */
  update(dt: number, opts: { edge?: boolean } = {}): void {
    let px = 0, py = 0;
    for (const p of this.pans.values()) {
      px += p.x;
      py += p.y;
    }
    if (this.edgeScroll && opts.edge !== false) {
      if (this.out) {
        px += this.out.dx;
        py += this.out.dy;
      } else if (this.hover && !this.hover.pressed) {
        const { x, y } = this.hover, w = this.rig.width, h = this.rig.height, z = this.o.edgeZone;
        px += edgeSpeed(w - 1 - x, z) - edgeSpeed(x, z);
        py += edgeSpeed(h - 1 - y, z) - edgeSpeed(y, z);
      }
    }
    if (px || py) {
      const s = this.panSpeed, v = typeof s === 'number' ? s : s(this.rig.width, this.rig.height);
      this.pan(px * v * dt, py * v * dt);
    }
    this.followStep(dt);
    this.turnStep(dt);
    if (this.zoomHold) this.zoomCenter(Math.exp(this.zoomHold * this.o.zoomSpeed * dt));
  }

  private followStep(dt: number): void {
    if (!this.target) return;
    const p = this.target();
    if (!p) {
      this.endFollow('lost');
      return;
    }
    const c = this.center(), g = this.rig.toWorld(c.x, c.y), k = 1 - Math.exp(-dt * this.o.followRate);
    this.moveBy((p.x - g.x) * k, (p.y - g.y) * k);
  }

  private turnStep(dt: number): void {
    if (this.spinTo === 'home') {
      this.resetStep(dt);
      return;
    }
    if (!this.turns.length && this.spinTo === null) return;
    const r = this.rig;
    const dir = Math.sign(this.turns.reduce((s, t) => s + t.dir, 0));
    for (const t of this.turns) t.time += dt;
    if (dir) {
      const a = dir * this.o.turnSpeed * dt;
      for (const t of this.turns) t.turned += a * t.dir;
      this.turn(a);
    } else if (this.spinTo !== null) {
      const yaw = r.yaw ?? 0, left = this.spinTo - yaw;
      if (Math.abs(left) < 0.002) {
        this.setOrientation(this.spinTo);
        this.spinTo = null;
      } else this.setOrientation(yaw + left * Math.min(1, dt * 12));
    }
  }

  private resetStep(dt: number): void {
    const yaw = this.o.rotate ? this.rig.yaw ?? 0 : 0;
    const pitch = this.o.tilt ? this.rig.pitch ?? 0 : 0;
    // Choose the closest equivalent each frame, even if the rig wraps yaw in clamp().
    const circle = 2 * Math.PI;
    const targetYaw = this.o.rotate ? this.home.yaw + circle * Math.round((yaw - this.home.yaw) / circle) : undefined;
    const targetPitch = this.o.tilt ? this.home.pitch : undefined;
    const yawLeft = (targetYaw ?? yaw) - yaw, pitchLeft = (targetPitch ?? pitch) - pitch;
    if (Math.max(Math.abs(yawLeft), Math.abs(pitchLeft)) < 0.002) {
      this.setOrientation(targetYaw, targetPitch);
      this.spinTo = null;
      return;
    }
    const step = -Math.expm1(-12 * dt);
    this.setOrientation(
      this.o.rotate ? yaw + yawLeft * step : undefined,
      this.o.tilt ? pitch + pitchLeft * step : undefined,
    );
    // A pitch limit can make home unreachable. Finish once only the blocked tilt remains.
    if (dt > 0 && Math.abs(yawLeft) < 0.002 && this.rig.pitch === pitch) {
      if (yawLeft) this.setOrientation(targetYaw);
      this.spinTo = null;
    }
  }

  /**
   * Drop every input in progress (the window lost focus, the layout changed): held pans, zoom and turns, the mouse's
   * edge state and any pinch. Following and the camera are kept, so the next input starts from the camera as it is.
   */
  release(): void {
    this.pans.clear();
    this.zoomHold = 0;
    this.turns.length = 0;
    this.spinTo = null;
    this.hover = null;
    this.out = null;
    this.pinchEnd();
    this.gesture = null;
  }
}

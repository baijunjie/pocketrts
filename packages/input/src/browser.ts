import type { CameraController } from './camera.js';
import { InputKindTracker } from './devices.js';
import type { Point } from './point.js';

/**
 * Optional browser wiring for `CameraController`: wheel and trackpad, Safari's gesture events, the mouse for edge
 * scrolling (its buttons included), middle-button orbit and pan drags, and dropping held input when the window loses
 * focus. Keys, on-screen controls, finger gestures (through `GestureRecognizer`) and the minimap stay with the game,
 * which calls the controller for them.
 *
 * Only the members used are typed here, so the package builds without the DOM library; pass real DOM objects.
 */

// `any`, not a narrower type: the DOM's own `addEventListener` must be assignable to these signatures
type Listener = (e: any) => void;

interface Listenable {
  addEventListener(type: string, fn: Listener, options?: { passive?: boolean; capture?: boolean }): void;
  removeEventListener(type: string, fn: Listener, options?: { capture?: boolean }): void;
}

/** The element the battlefield is drawn in (a canvas). */
export interface ViewElement extends Listenable {
  getBoundingClientRect(): { left: number; top: number; width: number; height: number };
  setPointerCapture?(id: number): void;
  /** Whether an event target is the element or inside it; without it, only the element itself counts. */
  contains?(node: unknown): boolean;
}

interface MouseLike {
  target?: unknown;
  clientX: number;
  clientY: number;
  shiftKey?: boolean;
  preventDefault(): void;
}

interface PointerLike extends MouseLike {
  pointerId: number;
  pointerType: string;
  button: number;
  buttons: number;
  movementX?: number;
  movementY?: number;
  relatedTarget?: unknown;
}

export interface WheelLike extends MouseLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  wheelDeltaY?: number;
  ctrlKey?: boolean;
  altKey?: boolean;
}

export interface GestureLike {
  target?: unknown;
  scale?: number;
  preventDefault(): void;
}

export interface BrowserCameraOptions {
  /**
   * Where window-wide listeners go: mouse movement over panels and leaving the page (edge scrolling), Ctrl+wheel and
   * gesture events outside the view (kept from zooming the page), `blur`. Usually `window`.
   */
  window: Listenable;
  /**
   * Client position to the rig's screen coordinates. Default: relative to the element's bounding box, scaled from its
   * CSS size to the rig's `width` and `height` (so a rig in backing-store pixels works too).
   */
  toScreen?(clientX: number, clientY: number): Point;
  /** Middle-button drags: orbit (pan with Shift, or always when the camera neither turns nor tilts). Default true. */
  middleDrag?: boolean;
  /** Seconds, for telling wheel bursts and WebKit's mouse events after a touch apart. Default `performance.now() / 1000`. */
  now?(): number;
  /**
   * Where a wheel event acts on the camera: the screen position to zoom about, or `null` when it is not the camera's
   * (over a panel, a dialog open), which leaves it to the page. Default: events whose target is the element (or inside
   * it), at `toScreen` of the event's position. A game under pointer lock, whose events all target the locked element,
   * decides by its own cursor instead.
   */
  wheelAt?(e: WheelLike): Point | null;
  /**
   * Where a Safari trackpad pinch acts on the camera. Asked at `gesturestart`: `null` leaves the pinch alone (the
   * camera does not zoom; the page still does not). Asked again at each `gesturechange` of a pinch it took: the
   * position to zoom about, `null` skipping that step. `mouse` is the mouse's last position on the view (`null` when
   * off it). Default: pinches that begin with the element (or something inside it) as their target, at the mouse.
   */
  pinchAt?(e: GestureLike, mouse: Point | null): Point | null;
}

/**
 * Wire `camera` to `element` and the window. Returns a function that removes every listener.
 *
 * - Wheel events `wheelAt` places (by default, over the element): `camera.wheel` there (the page does not scroll).
 *   Other wheels (a panel's list) scroll as usual; Ctrl+wheel there is only kept from zooming the page.
 * - Safari's gesture events: `trackpadPinchStart` / `Change` / `End`, zooming where `pinchAt` says (by default, at
 *   the mouse when the pinch began over the element).
 * - Mouse movement, presses and releases over the view's box, panels laid over it included: `hoverAt` (with whether a
 *   button is down, so edge scrolling resumes as soon as the last button is released); outside the box, and on a mouse
 *   `pointercancel` (a native drag starting) until the next move: `hoverEnd`;
 *   leaving the page from inside the box: `leave`, with the last move's direction. Edge scrolling thus works at the
 *   view's edges; it matches the page's edges when the view fills the window. Finger and pen pointers, and the mouse
 *   events WebKit sends after a touch (see `InputKindTracker.mouseIgnored`), call `hoverEnd`, so a finger lifted at
 *   the edge does not scroll.
 * - Middle-button drags on the element: `orbit`, or `grab` with Shift or when the camera neither turns nor tilts. A
 *   game that sends the mouse to `GestureRecognizer` (a mobile layout) should leave the middle button out.
 * - `blur`: `release`.
 */
export function attachCamera(element: ViewElement, camera: CameraController, options: BrowserCameraOptions): () => void {
  const win = options.window;
  const toScreen = options.toScreen ?? ((cx: number, cy: number) => {
    const r = element.getBoundingClientRect();
    const sx = r.width > 0 ? camera.rig.width / r.width : 1, sy = r.height > 0 ? camera.rig.height / r.height : 1;
    return { x: (cx - r.left) * sx, y: (cy - r.top) * sy };
  });
  const clock = (globalThis as { performance?: { now(): number } }).performance;
  const now = options.now ?? (() => (clock ? clock.now() : Date.now()) / 1000);
  const middle = options.middleDrag ?? true;
  const off: (() => void)[] = [];
  const on = <E>(t: Listenable, type: string, fn: (e: E) => void, opts?: { passive?: boolean; capture?: boolean }) => {
    t.addEventListener(type, fn as Listener, opts);
    off.push(() => t.removeEventListener(type, fn as Listener, opts));
  };

  /** The mouse's last position on the view and its last move. */
  let mouse: { x: number; y: number; mx: number; my: number } | null = null;
  const kinds = new InputKindTracker('mouse');
  let drag: { id: number; x: number; y: number; grab: boolean } | null = null;
  let cameraPinch = false;
  const onView = (target: unknown) => {
    if (target === element) return true;
    if (target == null || !element.contains) return false;
    // The DOM's `contains` throws for targets that are not nodes (`window`)
    try {
      return element.contains(target);
    } catch {
      return false;
    }
  };
  const wheelAt = options.wheelAt ?? ((e: WheelLike) => onView(e.target) ? toScreen(e.clientX, e.clientY) : null);
  const mousePoint = () => mouse && { x: mouse.x, y: mouse.y };

  // Listened for on the window, not the element, so `wheelAt` and `pinchAt` see every event, whatever its target
  on<WheelLike>(win, 'wheel', e => {
    const p = wheelAt(e);
    if (p) {
      e.preventDefault();
      camera.wheel(e, p.x, p.y, now(), (dx, dy) => {
        const { x, y } = toScreen(e.clientX, e.clientY);
        const b = toScreen(e.clientX + dx, e.clientY + dy);
        // Under pointer lock a mapper may always return the same virtual cursor.
        if (x === b.x && y === b.y) {
          const r = element.getBoundingClientRect();
          return { x: r.width ? dx * camera.rig.width / r.width : dx, y: r.height ? dy * camera.rig.height / r.height : dy };
        }
        return { x: b.x - x, y: b.y - y };
      });
    } else if (e.ctrlKey) {
      // Browsers zoom the whole page on a trackpad pinch: keep that from happening over panels too
      e.preventDefault();
    }
  }, { passive: false });

  // Safari's trackpad pinch: one that `pinchAt` takes zooms the camera; anywhere, it is kept from zooming the page
  on<GestureLike>(win, 'gesturestart', e => {
    e.preventDefault();
    cameraPinch = options.pinchAt ? options.pinchAt(e, mousePoint()) !== null : onView(e.target);
    if (cameraPinch) camera.trackpadPinchStart();
  }, { passive: false });
  on<GestureLike>(win, 'gesturechange', e => {
    e.preventDefault();
    if (!cameraPinch || e.scale === undefined) return;
    const p = options.pinchAt ? options.pinchAt(e, mousePoint()) : mousePoint();
    if (p) camera.trackpadPinchChange(e.scale, p.x, p.y);
  }, { passive: false });
  on<GestureLike>(win, 'gestureend', e => {
    e.preventDefault();
    if (cameraPinch) camera.trackpadPinchEnd();
    cameraPinch = false;
  }, { passive: false });

  const forget = () => {
    mouse = null;
    camera.hoverEnd();
  };
  /**
   * The mouse at `e`'s position with `e.buttons` down. Presses and releases count as well as moves: without a move
   * after the last button comes up, the edge would otherwise stay paused. `moved`: update the last move's direction.
   */
  const hover = (e: PointerLike, moved: boolean) => {
    if (kinds.mouseIgnored(now())) {
      forget();
      return;
    }
    const p = toScreen(e.clientX, e.clientY);
    if (!(p.x >= 0 && p.y >= 0 && p.x < camera.rig.width && p.y < camera.rig.height)) {
      forget();
      return;
    }
    mouse = moved || !mouse
      ? { x: p.x, y: p.y, mx: mouse ? p.x - mouse.x : 0, my: mouse ? p.y - mouse.y : 0 }
      : { x: p.x, y: p.y, mx: mouse.mx, my: mouse.my };
    camera.hoverAt(p.x, p.y, e.buttons !== 0);
  };
  on<PointerLike>(win, 'pointermove', e => {
    if (e.pointerType === 'mouse') hover(e, true);
    else forget();
  }, { capture: true });
  on<PointerLike>(win, 'pointerdown', e => {
    if (e.pointerType === 'mouse') {
      hover(e, false);
      return;
    }
    kinds.down(e.pointerId, e.pointerType, now());
    forget();
  }, { capture: true });
  on<PointerLike>(win, 'pointerup', e => {
    kinds.up(e.pointerId, e.pointerType, now());
    if (e.pointerType === 'mouse') hover(e, false);
  }, { capture: true });
  // A mouse cancel (a native drag and drop starting) says nothing reliable about the buttons or the position, and no
  // move follows until the drop: forget the mouse rather than resume edge scrolling under a held button
  on<PointerLike>(win, 'pointercancel', e => {
    kinds.up(e.pointerId, e.pointerType, now());
    if (e.pointerType === 'mouse') forget();
  }, { capture: true });
  // Leaving the page: `pointerout` with nowhere to go. Its own movement fields are not reliable on boundary events,
  // so the direction is the last move's
  on<PointerLike>(win, 'pointerout', e => {
    if (e.pointerType !== 'mouse' || e.relatedTarget || !mouse) return;
    camera.leave(mouse.x, mouse.y, mouse.mx, mouse.my);
    mouse = null;
  });

  on<PointerLike>(element, 'pointerdown', e => {
    if (!middle || e.button !== 1) return;
    e.preventDefault();
    element.setPointerCapture?.(e.pointerId);
    const p = toScreen(e.clientX, e.clientY);
    drag = { id: e.pointerId, x: p.x, y: p.y, grab: !!e.shiftKey || (!camera.rotates && !camera.tilts) };
  });
  on<PointerLike>(element, 'pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    // The up was missed (capture lost, released elsewhere): the drag is over
    if ((e.buttons & 4) === 0) {
      drag = null;
      return;
    }
    const p = toScreen(e.clientX, e.clientY);
    if (drag.grab) camera.grab(drag.x, drag.y, p.x, p.y);
    else camera.orbit(p.x - drag.x, p.y - drag.y);
    drag.x = p.x;
    drag.y = p.y;
  });
  const endDrag = (e: PointerLike) => {
    if (drag && e.pointerId === drag.id) drag = null;
  };
  on<PointerLike>(element, 'pointerup', endDrag);
  on<PointerLike>(element, 'pointercancel', endDrag);
  on<PointerLike>(element, 'lostpointercapture', endDrag);

  on<unknown>(win, 'blur', () => {
    drag = null;
    cameraPinch = false;
    mouse = null;
    kinds.blur();
    camera.release();
  });

  return () => {
    if (!off.length) return;
    for (const f of off.splice(0)) f();
    drag = null;
    camera.hoverEnd();
    if (cameraPinch) camera.trackpadPinchEnd();
  };
}

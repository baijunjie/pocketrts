import type { CameraController } from './camera.js';
import { InputKindTracker } from './devices.js';
import type { Point } from './point.js';

/**
 * Optional browser wiring for `CameraController`: wheel and trackpad, Safari's gesture events, the mouse for edge
 * scrolling, middle-button orbit and pan drags, and dropping held input when the window loses focus. Keys, on-screen
 * controls, finger gestures (through `GestureRecognizer`) and the minimap stay with the game, which calls the
 * controller for them.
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
}

interface MouseLike {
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

interface WheelLike extends MouseLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  wheelDeltaY?: number;
  ctrlKey?: boolean;
  altKey?: boolean;
}

interface GestureLike {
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
  /** Whether wheel events over the view drive the camera now (false while a dialog covers it, say). Default always. */
  wheelEnabled?(): boolean;
}

/**
 * Wire `camera` to `element` and the window. Returns a function that removes every listener.
 *
 * - Wheel over the element: `camera.wheel` at the pointer (the page does not scroll). Wheels elsewhere (a panel's
 *   list) scroll that list; Ctrl+wheel elsewhere is only kept from zooming the page.
 * - Safari's gesture events: `trackpadPinchStart` / `Change` / `End`, zooming at the mouse when the pinch began over
 *   the element.
 * - Mouse movement over the view's box, panels laid over it included: `hoverAt` (with whether a button is down);
 *   outside the box: `hoverEnd`; leaving the page from inside the box: `leave`, with the last move's direction. Edge
 *   scrolling thus works at the view's edges; it matches the page's edges when the view fills the window. Finger and
 *   pen pointers, and the mouse events WebKit sends after a touch (see `InputKindTracker.mouseIgnored`), call
 *   `hoverEnd`, so a finger lifted at the edge does not scroll.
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
  let gestureOnView = false;

  on<WheelLike>(element, 'wheel', e => {
    if (options.wheelEnabled && !options.wheelEnabled()) return;
    e.preventDefault();
    const p = toScreen(e.clientX, e.clientY);
    camera.wheel(e, p.x, p.y, now());
  }, { passive: false });
  // Browsers zoom the whole page on a trackpad pinch: keep that from happening over panels too
  on<WheelLike>(win, 'wheel', e => {
    if (e.ctrlKey) e.preventDefault();
  }, { passive: false });

  // Safari's trackpad pinch: started over the view it zooms the camera, anywhere it is kept from zooming the page
  on<GestureLike>(element, 'gesturestart', () => {
    gestureOnView = true;
    camera.trackpadPinchStart();
  });
  on<GestureLike>(win, 'gesturestart', e => e.preventDefault(), { passive: false });
  on<GestureLike>(win, 'gesturechange', e => {
    e.preventDefault();
    if (!gestureOnView || !mouse || e.scale === undefined) return;
    camera.trackpadPinchChange(e.scale, mouse.x, mouse.y);
  }, { passive: false });
  on<GestureLike>(win, 'gestureend', e => {
    e.preventDefault();
    if (gestureOnView) camera.trackpadPinchEnd();
    gestureOnView = false;
  }, { passive: false });

  const forget = () => {
    mouse = null;
    camera.hoverEnd();
  };
  on<PointerLike>(win, 'pointermove', e => {
    if (e.pointerType !== 'mouse' || kinds.mouseIgnored(now())) {
      forget();
      return;
    }
    const p = toScreen(e.clientX, e.clientY);
    if (!(p.x >= 0 && p.y >= 0 && p.x < camera.rig.width && p.y < camera.rig.height)) {
      forget();
      return;
    }
    mouse = { x: p.x, y: p.y, mx: mouse ? p.x - mouse.x : 0, my: mouse ? p.y - mouse.y : 0 };
    camera.hoverAt(p.x, p.y, e.buttons !== 0);
  }, { capture: true });
  on<PointerLike>(win, 'pointerdown', e => {
    if (e.pointerType === 'mouse') return;
    kinds.down(e.pointerId, e.pointerType, now());
    forget();
  }, { capture: true });
  const fingerUp = (e: PointerLike) => kinds.up(e.pointerId, e.pointerType, now());
  on<PointerLike>(win, 'pointerup', fingerUp, { capture: true });
  on<PointerLike>(win, 'pointercancel', fingerUp, { capture: true });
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
    gestureOnView = false;
    mouse = null;
    kinds.blur();
    camera.release();
  });

  return () => {
    for (const f of off.splice(0)) f();
  };
}

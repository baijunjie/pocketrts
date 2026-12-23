import { BattlefieldInput, type BattlefieldIntent, type BattlefieldOptions, type BattlefieldPress } from './battlefield.js';
import type { Point } from './point.js';

export interface BattlefieldKitOptions extends BattlefieldOptions {
  /** Replace the default press, or return null to leave it to another control. Runs after accept. */
  press?(event: PointerEvent, at: Point, defaults: BattlefieldPress): BattlefieldPress | null;
  /** When to sample Shift and extend() for committed selections. Default press. */
  extendAt?: 'press' | 'release';
  /** Set false to leave both Space and Escape to the application. Default true. */
  keyboard?: boolean;
  /** A pending gesture was interrupted, including a single press giving way to a pinch. */
  cancelled?(): void;
  /** Touch hold before dragging a box. Default 400 ms. */
  holdMs?: number;
  /** Default CSS pixels from the upper left of the element's bounding box. */
  toScreen?(clientX: number, clientY: number): Point;
  /** Additional selection modifier, for example an on-screen toggle. Default Shift only. */
  extend?(): boolean;
  /** Return false to leave a press to another control. Default accepts primary, middle and secondary. */
  accept?(event: PointerEvent): boolean;
}

// Keep the original options reusable in Core, where there is no DOM event.
type MountedOptions = Omit<BattlefieldKitOptions, 'intent'> & {
  /** Also receives the releasing pointer event, including its modifiers. */
  intent(intent: BattlefieldIntent, event: PointerEvent): void;
};

/** Mount on a focusable drawing surface. Space drags pan and Escape aborts an active gesture. */
export function mountBattlefield(element: HTMLElement | SVGElement, options: MountedOptions) {
  const holdMs = options.holdMs ?? 400;
  if (!Number.isFinite(holdMs) || holdMs < 0) throw new RangeError('holdMs must be finite and nonnegative');
  // Core only commits synchronously inside up. Do not retain the DOM event between gestures.
  let releasing: PointerEvent | undefined;
  const input = new BattlefieldInput({
    camera: options.camera, tapSlop: options.tapSlop, minPinchSpan: options.minPinchSpan,
    intent: intent => options.intent(intent, releasing!),
  });
  const doc = element.ownerDocument;
  const abort = new AbortController();
  const { signal } = abort;
  const previous = element.style.touchAction;
  element.style.touchAction = 'none';
  const captured = new Map<number, { button: number; pointerType: string }>();
  let space = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function point(e: PointerEvent): Point {
    if (options.toScreen) return options.toScreen(e.clientX, e.clientY);
    const rect = element.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
  function release(id: number): void {
    captured.delete(id);
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
  }
  function cancel(): void {
    clearTimeout(timer);
    space = false;
    for (const id of captured.keys()) release(id);
    const active = input.active;
    input.cancel();
    if (active) options.cancelled?.();
  }
  function down(e: PointerEvent): void {
    if (doc.hidden || e.defaultPrevented || ![0, 1, 2].includes(e.button) || options.accept?.(e) === false) return;
    const at = point(e);
    const mode = e.button === 2 ? 'order' : e.button === 1 || space ? 'pan'
      : e.pointerType === 'touch' ? 'touch' : 'select';
    const defaults: BattlefieldPress = { mode, extend: e.shiftKey || (options.extendAt !== 'release' && options.extend?.()) };
    const press = options.press ? options.press(e, at, defaults) : defaults;
    if (!press || signal.aborted) return;
    e.preventDefault();
    element.focus({ preventScroll: true });
    if (signal.aborted) return;
    element.setPointerCapture(e.pointerId);
    const replacesPress = captured.size === 1;
    captured.set(e.pointerId, { button: e.button, pointerType: e.pointerType });
    clearTimeout(timer);
    try {
      input.down(e.pointerId, at, press);
    } catch (error) {
      cancel();
      throw error;
    }
    if (replacesPress) options.cancelled?.();
    if (press.mode === 'touch' && press.drag === undefined && captured.size === 1) {
      timer = setTimeout(() => input.hold(e.pointerId), holdMs);
    }
  }
  function handle(e: PointerEvent): void {
    const button = captured.get(e.pointerId)?.button;
    if (button === undefined) return;
    if (doc.hidden || e.defaultPrevented) return cancel();
    if (e.type === 'pointerup') {
      if (e.button !== button) return cancel();
      clearTimeout(timer);
      release(e.pointerId);
      releasing = e;
      try {
        const extend = options.extendAt === 'release' ? e.shiftKey || !!options.extend?.() : undefined;
        input.up(e.pointerId, point(e), extend);
      } finally {
        releasing = undefined;
      }
    } else {
      if (e.pointerType === 'mouse' && e.buttons !== [1, 4, 2][button]) return cancel();
      input.move(e.pointerId, point(e));
    }
  }
  function interrupted(e: PointerEvent): void {
    if (captured.has(e.pointerId)) cancel();
  }

  function on<K extends keyof GlobalEventHandlersEventMap>(type: K, fn: (e: GlobalEventHandlersEventMap[K]) => void) {
    element.addEventListener(type, fn as EventListener, { signal });
  }
  on('contextmenu', e => e.preventDefault());
  on('pointerdown', down);
  on('pointermove', handle);
  on('pointerup', handle);
  on('pointercancel', interrupted);
  on('lostpointercapture', interrupted);
  if (options.keyboard !== false) {
    on('keydown', e => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      if (e.key === ' ') space = true;
      else if (e.key === 'Escape' && input.active) cancel();
      else return;
      e.preventDefault();
    });
    on('keyup', e => { if (e.key === ' ') space = false; });
  }
  on('blur', cancel);
  doc.defaultView?.addEventListener('blur', cancel, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal });

  return {
    get active() { return input.active; },
    /** Whether a pointer of this type is held, including a finger left after a pinch. */
    hasPointer(type: string) {
      for (const p of captured.values()) if (p.pointerType === type) return true;
      return false;
    },
    get pinching() { return input.pinching; },
    get box() { return input.box; },
    cancel,
    dispose() {
      if (signal.aborted) return;
      abort.abort();
      element.style.touchAction = previous;
      cancel();
    },
  };
}

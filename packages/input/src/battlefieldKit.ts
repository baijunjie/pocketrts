import { BattlefieldInput, type BattlefieldOptions, type BattlefieldPress } from './battlefield.js';
import type { Point } from './point.js';

export interface BattlefieldKitOptions extends BattlefieldOptions {
  /** Touch hold before dragging a box. Default 400 ms. */
  holdMs?: number;
  /** Default CSS pixels from the upper left of the element's bounding box. */
  toScreen?(clientX: number, clientY: number): Point;
  /** Additional selection modifier, for example an on-screen toggle. Default Shift only. */
  extend?(): boolean;
  /** Return false to leave a press to another control. Default accepts primary, middle and secondary. */
  accept?(event: PointerEvent): boolean;
}

/** Mount on a focusable drawing surface. Space drags pan and Escape aborts an active gesture. */
export function mountBattlefield(element: HTMLElement | SVGElement, options: BattlefieldKitOptions) {
  const holdMs = options.holdMs ?? 400;
  if (!Number.isFinite(holdMs) || holdMs < 0) throw new RangeError('holdMs must be finite and nonnegative');
  const input = new BattlefieldInput(options);
  const doc = element.ownerDocument;
  const abort = new AbortController();
  const { signal } = abort;
  const previous = element.style.touchAction;
  element.style.touchAction = 'none';
  const captured = new Map<number, number>();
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
    input.cancel();
  }
  function down(e: PointerEvent): void {
    if (doc.hidden || e.defaultPrevented || ![0, 1, 2].includes(e.button) || options.accept?.(e) === false) return;
    e.preventDefault();
    element.focus({ preventScroll: true });
    element.setPointerCapture(e.pointerId);
    captured.set(e.pointerId, e.button);
    const mode: BattlefieldPress['mode'] = e.button === 2 ? 'order' : e.button === 1 || space ? 'pan'
      : e.pointerType === 'touch' ? 'touch' : 'select';
    clearTimeout(timer);
    input.down(e.pointerId, point(e), { mode, extend: e.shiftKey || options.extend?.() });
    if (mode === 'touch' && captured.size === 1) timer = setTimeout(() => input.hold(e.pointerId), holdMs);
  }
  function handle(e: PointerEvent): void {
    const button = captured.get(e.pointerId);
    if (button === undefined) return;
    if (doc.hidden || e.defaultPrevented) return cancel();
    if (e.type === 'pointerup') {
      if (e.button !== button) return cancel();
      clearTimeout(timer);
      release(e.pointerId);
      input.up(e.pointerId, point(e));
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
  on('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key === ' ') space = true;
    else if (e.key === 'Escape' && input.active) cancel();
    else return;
    e.preventDefault();
  });
  on('keyup', e => { if (e.key === ' ') space = false; });
  on('blur', cancel);
  doc.defaultView?.addEventListener('blur', cancel, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal });

  return {
    get active() { return input.active; },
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

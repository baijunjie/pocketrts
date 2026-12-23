import type { Point } from './point.js';
import type { HorizontalScroll } from './hudScroll.js';

/** Resolved once on pointerdown. Keep any game-specific snapshot in value. */
export interface CardPress<T> {
  element: HTMLElement;
  value: T;
  /** Default false for each gesture. Drag wins over scroll. A held card can still start a drag. */
  hold?: boolean;
  drag?: boolean;
  scroll?: HorizontalScroll;
  /** Pair by element and pointer type, independent of finger id. Default false. */
  doubleTap?: boolean;
  /** Optional class while the press is still eligible for a tap. */
  pressedClass?: string;
}

export type CardIntent<T, D = Point> = {
  card: CardPress<T>;
  pointer: number;
  /** Viewport client CSS pixels. */
  at: Point;
} & (
  | { kind: 'hold' | 'secondary' | 'tap' | 'double-tap' | 'drag-start' | 'end' }
  | { kind: 'preview'; drop: D | null }
  | { kind: 'drop'; drop: D }
);

type Projection<T, D> = (at: Point, card: CardPress<T>) => D | null;

export type CardOptions<T, D = Point> = {
  /** Return null to ignore a press. Use event.target for delegated controls. */
  resolve(event: PointerEvent): CardPress<T> | null;
  /** End clears visuals on every captured exit, before any tap or drop. Secondary is immediate and uncaptured. */
  intent(action: CardIntent<T, D>): void;
  /** Hold duration. Default 500 ms. */
  holdMs?: number;
  /** Maximum gap from first up to second down. Default 300 ms. */
  doubleMs?: number;
  /** Maximum travel for taps on non-draggable controls. Default 8 client CSS pixels. */
  tapSlopPx?: number;
  /** Minimum travel to begin a drag. Default 8 client CSS pixels. */
  dragPx?: number;
  /** Minimum distance from the press for a valid drop. Defaults to dragPx. */
  dropPx?: number;
  /** Sample on previews and again before end on release. Default client point. Null rejects a drop. */
  project?: Projection<T, D>;
} & (Point extends D ? unknown : { project: Projection<T, D> });

interface Press<T> {
  card: CardPress<T>;
  pointer: number;
  type: string;
  from: Point;
  at: Point;
  startMs: number;
  left: number;
  double: boolean;
  phase: 'tap' | 'hold' | 'scroll' | 'drag' | 'void';
}

function point(e: PointerEvent): Point {
  return { x: e.clientX, y: e.clientY };
}

export interface CardController {
  readonly active: boolean;
  readonly dragging: boolean;
  /** Recompute the preview at the current pointer after the world or camera changes. */
  refresh(): void;
  cancel(): void;
  dispose(): void;
}

/** One owning pointer per root. Use native click with detail zero separately for keyboard activation. */
export function mountCards<T, D = Point>(root: HTMLElement, options: CardOptions<T, D>): CardController {
  const { holdMs = 500, doubleMs = 300, tapSlopPx = 8, dragPx = 8, dropPx = dragPx } = options;
  for (const [name, value] of Object.entries({ holdMs, doubleMs, tapSlopPx, dragPx, dropPx })) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be finite and nonnegative`);
  }
  const doc = root.ownerDocument, win = doc.defaultView;
  const abort = new AbortController();
  const { signal } = abort;
  const previousTouch = root.style.touchAction;
  root.style.touchAction = 'none';
  let press: Press<T> | undefined;
  let last: { element: HTMLElement; type: string; time: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let version = 0, disposed = false, guardUntil = 0;

  function distance(p: Press<T>): number {
    return Math.hypot(p.at.x - p.from.x, p.at.y - p.from.y);
  }
  function clearTap(p: Press<T>): void {
    clearTimeout(timer);
    if (p.card.pressedClass) p.card.element.classList.remove(p.card.pressedClass);
  }
  // Capture stays on the stable root. A removed child will never get its own cancellation event.
  const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => {
    if (press && !valid(press)) cancel();
  });
  function finish(p: Press<T>): void {
    changes?.disconnect();
    press = undefined;
    clearTap(p);
    if (root.hasPointerCapture(p.pointer)) root.releasePointerCapture(p.pointer);
    options.intent({ kind: 'end', card: p.card, pointer: p.pointer, at: p.at });
  }
  function cancel(): void {
    version++;
    last = undefined;
    if (press) finish(press);
  }
  function valid(p: Press<T>): boolean {
    return root.isConnected && root.contains(p.card.element) && !(p.card.element as HTMLButtonElement).disabled && !doc.hidden;
  }
  function hold(p: Press<T>): void {
    if (press !== p || p.phase !== 'tap') return;
    if (!valid(p)) return cancel();
    clearTap(p);
    p.phase = 'hold';
    options.intent({ kind: 'hold', card: p.card, pointer: p.pointer, at: p.at });
  }
  function down(e: PointerEvent): void {
    if (disposed || press || doc.hidden || !root.isConnected || e.defaultPrevented) return;
    const previous = last;
    last = undefined;
    const secondary = e.pointerType === 'mouse' && e.button === 2;
    if (e.button !== 0 && !secondary) return;
    const token = ++version;
    const card = options.resolve(e);
    if (!card || token !== version || !root.contains(card.element) || (card.element as HTMLButtonElement).disabled) return;
    e.preventDefault();
    const at = point(e), pointer = e.pointerId, type = e.pointerType;
    if (secondary) return options.intent({ kind: 'secondary', card, pointer, at });
    const startMs = performance.now();
    const double = !!card.doubleTap && previous?.element === card.element && previous.type === type
      && startMs - previous.time <= doubleMs;
    try {
      root.setPointerCapture(pointer);
    } catch (error) {
      if ((error as DOMException).name === 'NotFoundError') return;
      throw error;
    }
    // A virtual mouse can route captured events in script without the browser knowing its pointer id.
    const virtual = !e.isTrusted && type === 'mouse' && doc.pointerLockElement;
    if (token !== version || (!virtual && !root.hasPointerCapture(pointer))) {
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      return;
    }
    const p: Press<T> = { card, pointer, type, from: at, at, startMs, double, phase: 'tap', left: card.scroll?.left ?? 0 };
    press = p;
    changes?.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    if (card.pressedClass) card.element.classList.add(card.pressedClass);
    if (card.hold) timer = setTimeout(() => hold(p), holdMs);
  }
  function project(p: Press<T>): D | null {
    if (distance(p) < dropPx) return null;
    return options.project ? options.project(p.at, p.card) : p.at as D;
  }
  let refreshing = false, releasing = false;
  function refresh(): void {
    const p = press;
    if (!p || p.phase !== 'drag' || refreshing || releasing) return;
    if (!valid(p)) return cancel();
    refreshing = true;
    try {
      const drop = project(p);
      if (p === press && !valid(p)) return cancel();
      if (p === press) options.intent({ kind: 'preview', card: p.card, pointer: p.pointer, at: p.at, drop });
    } finally {
      refreshing = false;
    }
  }
  function move(e: PointerEvent): void {
    const p = press;
    if (!p || releasing || p.pointer !== e.pointerId) return;
    if (!valid(p) || e.defaultPrevented || !e.buttons) return cancel();
    if (e.buttons & ~1) {
      // Chorded buttons produce a move, then a context menu, sometimes even after the final up.
      guardUntil = performance.now() + 500;
      return cancel();
    }
    if (p.phase === 'void') return;
    p.at = point(e);
    const { card, pointer, at } = p;
    if (card.drag) {
      if (p.phase !== 'drag' && distance(p) >= dragPx) {
        clearTap(p);
        p.phase = 'drag';
        options.intent({ kind: 'drag-start', card, pointer, at });
      }
      if (p === press) refresh();
    } else if (p.phase !== 'hold' && (p.phase === 'scroll' || distance(p) > tapSlopPx)) {
      clearTap(p);
      p.phase = card.scroll ? 'scroll' : 'void';
      card.scroll?.pan(p.left, at.x - p.from.x);
    }
  }
  function up(e: PointerEvent): void {
    const p = press;
    if (!p || releasing || p.pointer !== e.pointerId) return;
    if (e.button !== 0 || e.defaultPrevented || !valid(p)) return cancel();
    p.at = point(e);
    const { card, pointer, at } = p;
    if (p.phase === 'tap' && (card.drag ? distance(p) >= dragPx : distance(p) > tapSlopPx)) return cancel();
    if (card.hold && p.phase === 'tap' && performance.now() - p.startMs >= holdMs) hold(p);
    if (press !== p) return;
    const token = version;
    releasing = true;
    let drop: D | null;
    try {
      drop = p.phase === 'drag' ? project(p) : null;
      if (press === p && !valid(p)) cancel();
    } finally {
      releasing = false;
      if (press === p) finish(p);
    }
    if (token !== version) return;
    if (drop !== null) options.intent({ kind: 'drop', card, pointer, at, drop });
    if (p.phase !== 'tap') return;
    if (card.doubleTap && !p.double) last = { element: card.element, type: p.type, time: performance.now() };
    options.intent({ kind: p.double ? 'double-tap' : 'tap', card, pointer, at });
  }

  root.addEventListener('pointerdown', down, { signal });
  root.addEventListener('pointermove', move, { signal });
  root.addEventListener('pointerup', up, { signal });
  for (const type of ['lostpointercapture', 'pointercancel'] as const) {
    root.addEventListener(type, e => { if (press?.pointer === e.pointerId) cancel(); }, { signal });
  }
  root.addEventListener('contextmenu', e => e.preventDefault(), { signal });
  win?.addEventListener('contextmenu', e => {
    if (press || performance.now() < guardUntil) e.preventDefault();
    if (press?.type === 'mouse' && (e.button === 2 || (e.buttons & 2))
      && (!('pointerId' in e) || e.pointerId === press.pointer)) cancel();
  }, { signal, capture: true });
  win?.addEventListener('pointerdown', e => {
    if (last && !root.contains(e.target as Node)) last = undefined;
  }, { signal, capture: true });
  win?.addEventListener('keydown', e => {
    last = undefined;
    if (e.key !== 'Escape' || !press) return;
    if (press.phase === 'drag') {
      e.stopImmediatePropagation();
      e.preventDefault();
    }
    cancel();
  }, { signal, capture: true });
  doc.addEventListener('pointerlockchange', cancel, { signal });
  doc.addEventListener('lostpointercapture', e => {
    if (e.target === doc && press?.pointer === e.pointerId) cancel();
  }, { signal });
  win?.addEventListener('blur', cancel, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal });
  return {
    get active() { return !!press; },
    get dragging() { return press?.phase === 'drag'; },
    refresh, cancel,
    dispose() {
      if (disposed) return;
      disposed = true;
      try { cancel(); } finally {
        abort.abort();
        root.style.touchAction = previousTouch;
      }
    },
  };
}

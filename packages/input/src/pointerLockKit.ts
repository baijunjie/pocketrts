import { InputKindTracker } from './devices.js';
import type { Point } from './point.js';
import { clickCount, moveVirtualCursor, type ClickOptions, type VirtualClick } from './pointerLock.js';

/** Viewport client coordinates in CSS pixels, and the element that receives mouse events there. */
export interface VirtualCursor extends Point { target: Element }

export interface PointerLockOptions extends ClickOptions {
  /** Return true to consume a real primary mouse press, its click included, and request the lock with it. */
  lockOnPress?(event: PointerEvent): boolean;
  /**
   * Draw the cursor. Called when it moves or its target changes, and with null on release. Give the drawn element
   * `pointer-events: none`, otherwise it is always the target.
   */
  cursor?(cursor: VirtualCursor | null): void;
  /** The lock started or ended, whoever ended it. On release, controls have already received `pointercancel`. */
  changed?(locked: boolean): void;
  /** The browser refused a request. A later user gesture may try again. */
  failed?(error: unknown): void;
  /** Class kept on the elements under the cursor, because synthetic events do not match `:hover`. Default none. */
  hoverClass?: string;
  /**
   * Set true to deliver Escape to the page while locked in fullscreen, where the browser supports it. Holding Escape
   * still releases the mouse. Default false, so that Escape always releases it.
   */
  keyboardLock?: boolean;
}

interface Owner { enter(): void; fail(error: unknown): void }

/** Shared by all mounts, so one never takes another's events for real input. */
const synthetic = new WeakSet<Event>();
/** The mount using each document's lock. */
const holders = new WeakMap<Document, { element: Element; leave(): void }>();
/** Unanswered browser requests. The owner is null once cancelled, and may be replaced by a later mount. */
const tickets = new WeakMap<Element, { owner: Owner | null }>();

const REAL_EVENTS = [
  'pointerdown', 'pointermove', 'pointerrawupdate', 'pointerup', 'pointercancel',
  'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
  'mousedown', 'mousemove', 'mouseup', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave',
  'click', 'auxclick', 'dblclick', 'contextmenu', 'wheel',
];
const CAPTURE_METHODS = ['setPointerCapture', 'hasPointerCapture', 'releasePointerCapture'] as const;
const FOCUSABLE = 'a[href],button,input,select,textarea,[tabindex],[contenteditable]';
const DISABLED = 'button:disabled,input:disabled,select:disabled,textarea:disabled';

function ancestors(node: Element | null): Element[] {
  const path: Element[] = [];
  for (; node; node = node.parentElement) path.push(node);
  return path;
}

/** A browser cannot withdraw a request, so its answer is awaited even after the mount is gone. */
function ask(element: Element, owner: Owner): void {
  const waiting = tickets.get(element);
  if (waiting) {
    waiting.owner = owner;
    return;
  }
  const doc = element.ownerDocument;
  const ticket = { owner: owner as Owner | null };
  const abort = new AbortController();
  const { signal } = abort;
  tickets.set(element, ticket);
  function settle(): Owner | null {
    abort.abort();
    tickets.delete(element);
    return ticket.owner;
  }
  function granted(): void {
    if (signal.aborted || doc.pointerLockElement !== element) return;
    const current = settle();
    if (current) current.enter();
    else if (holders.get(doc)?.element !== element) doc.exitPointerLock();
  }
  function failed(error: unknown): void {
    if (!signal.aborted) settle()?.fail(error);
  }
  doc.addEventListener('pointerlockchange', granted, { signal });
  try {
    // Older browsers return nothing and only report through events.
    const answer = element.requestPointerLock() as Promise<void> | undefined;
    if (answer) void answer.then(granted, failed);
    else doc.addEventListener('pointerlockerror', () => failed(new Error('pointer lock was refused')), { signal });
  } catch (error) {
    failed(error);
  }
}

/**
 * Lock the mouse to `element` and drive the page with a virtual cursor. Real mouse events stop at the window and
 * equivalent ones go to the element under the cursor, so other controls need no changes. Touch and pen are untouched.
 *
 * Mount before anything that listens for mouse events in the window's capture phase, such as `attachCamera`. Listeners
 * on the document or below may be added at any time.
 */
export function mountPointerLock(element: Element, options: PointerLockOptions = {}) {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new Error('pointer lock requires an element in a window');
  const supported = typeof element.requestPointerLock === 'function';
  const abort = new AbortController();
  const { signal } = abort;
  const kinds = new InputKindTracker('mouse');
  const owner: Owner = { enter, fail: error => options.failed?.(error) };

  let active = false;
  let x = 0, y = 0;
  let shown: VirtualCursor | null = null;
  let start: Point | undefined;
  /** The real mouse, which stays where it was when the lock started. */
  let real: (Point & { target: Element | null }) | undefined;
  /** The latest real mouse pointer event. Synthetic events copy its pointer id, buttons and modifiers. */
  let source: PointerEvent | undefined;
  let down: { target: Element; button: number } | null = null;
  /** Button of a consumed or cancelled press whose real release and click are still to come. */
  let discard: { button: number; activation: boolean } | null = null;
  /** A prevented pointerdown suppresses the press's mouse events, as in browsers. */
  let quiet = false;
  // Compatibility mouse events after touch pass through, until a mouse pointer takes over.
  let mouseInput = false;
  let lastClick: (VirtualClick & { count: number; target: Element }) | null = null;
  /** As in browsers, a requested capture takes effect before the next pointer event. */
  let wanted: Element | null = null, captured: Element | null = null;
  /** Elements given hoverClass here, which the page's own use of the class is not. */
  const marked = new Set<Element>();
  let hovered: Element | null = null, chain: Element[] = [], hoverRun = 0;
  let frame = 0;
  let escapeRequest: Promise<void> | undefined;
  let escapeHeld = false;

  function viewport() {
    return { width: doc.documentElement.clientWidth, height: doc.documentElement.clientHeight };
  }
  function under(): Element {
    return doc.elementFromPoint(x, y) ?? doc.documentElement;
  }

  // Browsers refuse to capture a synthetic pointer. Only elements on a running event's path and the capturing one get
  // their own methods, and only for the mouse's id.
  const shadows = new Map<Element, { uses: number; restore(): void }>();
  function shadow(el: Element): void {
    const existing = shadows.get(el);
    if (existing) {
      existing.uses++;
      return;
    }
    const restores = CAPTURE_METHODS.map(name => {
      const own = Object.getOwnPropertyDescriptor(el, name);
      const native = el[name] as (id: number) => boolean | void;
      function method(id: number): boolean | void {
        if (id !== source?.pointerId) return native.call(el, id);
        if (name === 'hasPointerCapture') return wanted === el;
        if (name === 'releasePointerCapture') {
          if (wanted === el) want(null);
        } else if (active && down) want(el);
      }
      // Sealed elements refuse, and keep the browser's behavior rather than breaking the event.
      Reflect.defineProperty(el, name, { configurable: true, writable: true, value: method });
      return () => {
        if (el[name] !== method) return;
        if (own) Reflect.defineProperty(el, name, own);
        else Reflect.deleteProperty(el, name);
      };
    });
    shadows.set(el, { uses: 1, restore: () => { for (const restore of restores) restore(); } });
  }
  function unshadow(el: Element): void {
    const entry = shadows.get(el)!;
    if (--entry.uses) return;
    shadows.delete(el);
    entry.restore();
  }
  function want(el: Element | null): void {
    if (wanted === el) return;
    if (wanted) unshadow(wanted);
    wanted = el;
    if (el) shadow(el);
  }
  function settleCapture(): void {
    if (wanted && !wanted.isConnected) want(null);
    if (wanted === captured) return;
    const old = captured;
    captured = wanted;
    if (old) fire('lostpointercapture', old.isConnected ? old : doc);
    if (captured && captured === wanted) fire('gotpointercapture', captured);
  }

  /** `from` is the real event when it is not a pointer event, which may lack a pointer id. */
  function fire(type: string, target: Element | Document, extra: PointerEventInit = {},
    from: MouseEvent | undefined = source): Event {
    const wheel = type === 'wheel' ? from as WheelEvent : undefined;
    const mouse = type.startsWith('mouse') || type === 'dblclick';
    const inside = /(enter|leave)$/.test(type);
    const buttons = extra.buttons ?? from?.buttons ?? 0;
    const init: PointerEventInit = {
      bubbles: !inside, cancelable: !inside && !/capture$|cancel$/.test(type), composed: true, view: win,
      clientX: x, clientY: y, screenX: from?.screenX, screenY: from?.screenY,
      ctrlKey: from?.ctrlKey, shiftKey: from?.shiftKey, altKey: from?.altKey, metaKey: from?.metaKey,
      movementX: type.endsWith('move') ? from?.movementX : 0, movementY: type.endsWith('move') ? from?.movementY : 0,
      ...extra, buttons, button: Math.max(mouse ? 0 : -1, extra.button ?? from?.button ?? 0),
    };
    let event: MouseEvent;
    if (wheel) {
      event = new WheelEvent(type, { ...init, deltaX: wheel.deltaX, deltaY: wheel.deltaY, deltaZ: wheel.deltaZ,
        deltaMode: wheel.deltaMode });
      // Constructed events always report -3 times the delta here, which hides a mouse wheel from WheelClassifier.
      for (const name of ['wheelDelta', 'wheelDeltaX', 'wheelDeltaY'] as const) {
        const value = (wheel as unknown as Record<string, number | undefined>)[name];
        if (value !== undefined) Object.defineProperty(event, name, { value });
      }
    } else if (mouse) {
      event = new MouseEvent(type, init);
    } else {
      event = new PointerEvent(type, { ...init, pointerId: source?.pointerId ?? 1, pointerType: 'mouse', isPrimary: true,
        width: source?.width, height: source?.height, pressure: buttons ? source?.pressure || 0.5 : 0 });
    }
    // Firefox reports the frozen position for every mouse event while locked, constructed ones included.
    if (event.clientX !== x || event.clientY !== y) {
      Object.defineProperties(event, { clientX: { value: x }, clientY: { value: y }, x: { value: x }, y: { value: y } });
    }
    synthetic.add(event);
    const path = target === doc ? [] : ancestors(target as Element);
    for (const el of path) shadow(el);
    try {
      target.dispatchEvent(event);
    } finally {
      for (const el of path) unshadow(el);
    }
    return event;
  }

  function mark(): void {
    if (!options.hoverClass || !active) return;
    // Interfaces that rewrite class attributes drop it, so this runs every frame.
    for (const el of chain) {
      if (el.classList.contains(options.hoverClass)) continue;
      el.classList.add(options.hoverClass);
      marked.add(el);
    }
  }
  function unmark(elements: Element[]): void {
    for (const el of elements) if (marked.delete(el)) el.classList.remove(options.hoverClass!);
  }
  function hover(target: Element | null): void {
    if (target === hovered) return mark();
    const old = hovered, previous = chain, next = ancestors(target);
    const left = previous.filter(el => !next.includes(el));
    const run = ++hoverRun;
    hovered = target;
    chain = next;
    unmark(left);
    mark();
    function cross(el: Element, kind: string, relatedTarget: Element | null): void {
      for (const prefix of ['pointer', 'mouse']) {
        // A listener may release the lock, which already moved the hover elsewhere.
        if (run === hoverRun) fire(prefix + kind, el, { relatedTarget, button: -1 });
      }
    }
    // Without a related target, listeners would conclude that the mouse left the page.
    const to = target ?? doc.documentElement;
    if (old) cross(old, 'out', to);
    for (const el of left) cross(el, 'leave', to);
    if (target) cross(target, 'over', old);
    for (const el of next.reverse()) if (!previous.includes(el)) cross(el, 'enter', old);
    next.reverse();
  }

  /** Update the drawn cursor and the hover, and return the target, or null when a listener released the lock. */
  function aim(): Element | null {
    settleCapture();
    if (!active) return null;
    const target = captured ?? under();
    if (shown?.x !== x || shown.y !== y || shown.target !== target) {
      shown = { x, y, target };
      options.cursor?.(shown);
    }
    if (active) hover(target);
    return active ? target : null;
  }
  function refresh(): void {
    if (!active) return;
    ({ x, y } = moveVirtualCursor({ x, y }, 0, 0, viewport()));
    aim();
  }
  function tick(): void {
    frame = requestAnimationFrame(tick);
    refresh();
  }

  function cancelPress(releaseExpected: boolean): void {
    quiet = false;
    if (!down) return;
    const { button, target } = down;
    const receiver = wanted ?? target;
    down = null;
    lastClick = null;
    discard = releaseExpected ? { button, activation: false } : null;
    fire('pointercancel', receiver.isConnected ? receiver : under(), { button: -1, buttons: 0 });
    want(null);
    settleCapture();
  }

  function move(buttonsBefore: number): void {
    const e = source!;
    if (down && !e.buttons) cancelPress(false);
    if (!active) return;
    ({ x, y } = moveVirtualCursor({ x, y }, e.movementX || 0, e.movementY || 0, viewport()));
    const target = aim();
    if (!target) return;
    fire('pointermove', target);
    // Further buttons of a held mouse arrive as pointer moves but as mouse presses.
    if (active && !quiet) fire(e.button < 0 ? 'mousemove' : e.buttons > buttonsBefore ? 'mousedown' : 'mouseup', target);
  }
  function press(): void {
    cancelPress(false);
    discard = null;
    quiet = false;
    const target = aim();
    if (!target) return;
    down = { target, button: source!.button };
    quiet = fire('pointerdown', target).defaultPrevented;
    if (!active) return;
    const keepFocus = quiet || fire('mousedown', target).defaultPrevented;
    if (!active || keepFocus) return;
    const focusable = target.closest<HTMLElement>(FOCUSABLE);
    if (focusable) focusable.focus({ preventScroll: true });
    else (doc.activeElement as HTMLElement | null)?.blur?.();
  }
  function release(): void {
    const target = aim();
    if (!target) return;
    const pressed = down;
    down = null;
    discard = null;
    if (!pressed) {
      // The press was consumed or cancelled, but listeners still need to see that no button is held.
      fire('pointermove', target, { button: -1 });
      return;
    }
    fire('pointerup', target);
    if (active && !quiet) fire('mouseup', target);
    quiet = false;
    want(null);
    settleCapture();
    const shared = ancestors(target);
    const receiver = ancestors(pressed.target).find(el => shared.includes(el));
    if (active && receiver?.isConnected && pressed.button === source!.button) click(receiver, pressed.button);
    aim();
  }
  function click(target: Element, button: number): void {
    if (target.closest(DISABLED)) return;
    if (button) {
      fire('auxclick', target, { detail: 1 });
      return;
    }
    const at = { x, y, timeMs: performance.now() };
    const count = clickCount(lastClick?.target === target ? lastClick : null, at, options);
    lastClick = { ...at, count, target };
    fire('click', target, { detail: count });
    if (active && count % 2 === 0) fire('dblclick', target, { detail: count });
  }
  function scrollable(el: Element, axis: 'overflowX' | 'overflowY'): boolean {
    let overflow = getComputedStyle(el)[axis];
    if (el !== doc.scrollingElement) return /auto|scroll/.test(overflow);
    // The page scrolls unless told not to, and takes the body's setting when the root has none.
    if (overflow === 'visible' && doc.body) overflow = getComputedStyle(doc.body)[axis];
    return !/hidden|clip/.test(overflow);
  }
  function scroll(e: WheelEvent): void {
    const target = under();
    // Ctrl marks a pinch, which would zoom the page.
    if (fire('wheel', target, {}, e).defaultPrevented || e.ctrlKey) return;
    for (const vertical of [true, false]) {
      const delta = vertical ? e.deltaY : e.deltaX;
      if (!delta) continue;
      for (const el of ancestors(target)) {
        if (!scrollable(el, vertical ? 'overflowY' : 'overflowX')) continue;
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? (vertical ? el.clientHeight : el.clientWidth) : 1;
        const before = vertical ? el.scrollTop : el.scrollLeft;
        el.scrollBy({ [vertical ? 'top' : 'left']: delta * unit, behavior: 'instant' });
        if ((vertical ? el.scrollTop : el.scrollLeft) !== before) break;
      }
    }
  }

  function syncEscape(): void {
    const keyboard = (win!.navigator as undefined | Navigator & {
      keyboard?: { lock?(keys: string[]): Promise<void>; unlock(): void };
    })?.keyboard;
    const hold = active && !!doc.fullscreenElement && !!options.keyboardLock;
    if (!keyboard?.lock || hold === !!escapeRequest) return;
    if (!hold) {
      escapeRequest = undefined;
      escapeHeld = false;
      keyboard.unlock();
      return;
    }
    const request = keyboard.lock(['Escape']);
    escapeRequest = request;
    void request.then(
      () => { if (escapeRequest === request) escapeHeld = true; },
      () => { if (escapeRequest === request) escapeRequest = undefined; },
    );
  }

  function enter(): void {
    if (active) return;
    holders.get(doc)?.leave();
    if (signal.aborted) return;
    holders.set(doc, holder);
    active = true;
    const rect = element.getBoundingClientRect();
    const from = start ?? real ?? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    start = undefined;
    ({ x, y } = moveVirtualCursor(from, 0, 0, viewport()));
    hovered = real?.target ?? null;
    chain = ancestors(hovered);
    syncEscape();
    frame = requestAnimationFrame(tick);
    // The page saw this press, but its release will not reach the pressed element.
    cancelPress(true);
    aim();
    if (active) options.changed?.(true);
  }
  function leave(): void {
    if (!active) return;
    active = false;
    if (holders.get(doc) === holder) holders.delete(doc);
    cancelAnimationFrame(frame);
    cancelPress(true);
    want(null);
    settleCapture();
    unmark(chain);
    if (real) ({ x, y } = real);
    const restored = real ? under() : null;
    hover(restored);
    // Edge scrolling follows pointermove, even when there was no button or hover boundary to cancel.
    if (source && (!doc.pointerLockElement || doc.pointerLockElement === element)) {
      if (!real) x = y = -1;
      fire('pointermove', restored ?? doc.documentElement, { button: -1, buttons: 0, movementX: 0, movementY: 0 });
    }
    hovered = null;
    chain = [];
    lastClick = null;
    shown = null;
    syncEscape();
    options.cursor?.(null);
    options.changed?.(false);
  }
  const holder = { element, leave };

  function consume(e: Event): void {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  /** Real mouse events while unlocked pass, except for what remains of a discarded press. */
  function observe(e: PointerEvent): void {
    if (e.type.startsWith('pointer')) {
      const target = e.target as Element | null;
      source = e;
      real = { x: e.clientX, y: e.clientY, target: target?.nodeType === 1 ? target : null };
      if (e.type === 'pointerdown') {
        discard = null;
        down = real.target && { target: real.target, button: e.button };
        if (e.button || !supported || doc.pointerLockElement || !options.lockOnPress?.(e)) return;
        down = null;
        discard = { button: e.button, activation: true };
        consume(e);
        request();
      } else if (e.type === 'pointerup') {
        down = null;
        if (discard?.activation) consume(e);
        else if (discard) e.stopImmediatePropagation();
      } else if (!e.buttons || e.type === 'pointercancel') down = null;
    } else if (discard !== null && /^(mousedown|mouseup|click|auxclick)$/.test(e.type)) {
      consume(e);
      if (e.type.endsWith('click')) discard = null;
    } else if (discard?.button === 2 && e.type === 'contextmenu') {
      consume(e);
    }
  }
  function intercept(event: Event): void {
    if (synthetic.has(event)) return;
    const e = event as PointerEvent, { type } = e;
    const pointer = type.startsWith('pointer');
    const now = performance.now() / 1000;
    if (type === 'pointerdown' || type === 'pointerup' || type === 'pointermove') mouseInput = e.pointerType === 'mouse';
    const contact = !!e.pointerType && e.pointerType !== 'mouse';
    if (pointer && contact) {
      if (type === 'pointerdown') kinds.down(e.pointerId, e.pointerType, now);
      else if (type === 'pointerup' || type === 'pointercancel') kinds.up(e.pointerId, e.pointerType, now);
      return;
    }
    // WebKit labels a finger's compatibility events as mouse events.
    if (!active && holders.has(doc)) return;
    if (!pointer && type !== 'wheel' && (contact || (!mouseInput && kinds.mouseIgnored(now)))) return;
    // The keyboard and element.click() activate controls without a pointer.
    if (type === 'click' && !e.detail) return;
    if (!active) return observe(e);
    e.stopImmediatePropagation();
    if (!pointer) e.preventDefault();
    if (type === 'wheel') return scroll(event as WheelEvent);
    const buttonsBefore = source?.buttons ?? 0;
    if (/^pointer(down|move|up|cancel)$/.test(type)) source = e;
    if (type === 'pointermove') move(buttonsBefore);
    else if (type === 'pointerdown') press();
    else if (type === 'pointerup') release();
    else if (type === 'pointercancel') cancelPress(false);
    else if (type === 'contextmenu') fire(type, under(), {}, e);
  }

  for (const type of REAL_EVENTS) win.addEventListener(type, intercept, { capture: true, passive: false, signal });
  // The browser usually consumes Escape itself. If it delivers the key, do not also activate a game shortcut.
  win.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !active || escapeHeld || doc.pointerLockElement !== element) return;
    e.stopImmediatePropagation();
    doc.exitPointerLock();
  }, { capture: true, signal });
  win.addEventListener('blur', () => {
    cancelRequest();
    kinds.blur();
    if (active) cancelPress(true);
    else down = null;
  }, { signal });
  doc.addEventListener('pointerlockchange', () => {
    if (doc.pointerLockElement === element) return;
    leave();
    if (doc.pointerLockElement) down = discard = null;
  }, { signal });
  doc.addEventListener('fullscreenchange', syncEscape, { signal });

  function pending(): boolean {
    return tickets.get(element)?.owner === owner;
  }
  function cancelRequest(): void {
    if (pending()) tickets.get(element)!.owner = null;
  }
  /** Call from a user gesture. The cursor starts at `at`, by default at the real mouse, in client coordinates. */
  function request(at?: Point): void {
    if (signal.aborted || active) return;
    start = at && { x: at.x, y: at.y };
    if (supported) ask(element, owner);
    else options.failed?.(new Error('pointer lock is not supported'));
  }

  return {
    supported,
    get locked() { return active; },
    get pending() { return pending(); },
    /** Client coordinates in CSS pixels, or null while unlocked. */
    get position(): Point | null { return active ? { x, y } : null; },
    request,
    /** Release the mouse, or drop a pending request. The release arrives through `changed`. */
    exit(): void {
      cancelRequest();
      if (active) doc.exitPointerLock();
    },
    /** Find the target again now rather than on the next frame. */
    refresh,
    dispose(): void {
      if (signal.aborted) return;
      cancelRequest();
      const held = active;
      try {
        leave();
      } finally {
        abort.abort();
        if (held && !holders.has(doc) && doc.pointerLockElement === element) doc.exitPointerLock();
      }
    },
  };
}

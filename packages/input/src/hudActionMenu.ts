import { placeActionMenu, type ActionMenuPlacement, type Insets, type Size } from './hud.js';
import type { Point } from './point.js';

type Rect = Point & Size;

export interface ActionMenuItem<T> {
  /** Unique, stable identity for focus across renders. */
  key: string | number;
  button: HTMLButtonElement;
  /** Supply a fresh snapshot when the action changes. Values are retained by reference. */
  value: T;
}

export interface ActionMenuLayout extends ActionMenuPlacement {
  /** Override the trigger rectangle in logical pixels from the root's border box. */
  anchor?: Rect;
  /** Margins inside the root, in logical pixels. Each defaults to 8. */
  insets?: Partial<Insets>;
  /** Optional width cap in logical pixels. The visible width always applies. */
  maxWidthPx?: number;
}

export interface ActionMenuOptions<T> {
  /** Update the panel and return its current buttons. Null closes it. An empty list permits status text. */
  render(anchor: HTMLElement): readonly ActionMenuItem<T>[] | null;
  /** Runs once after closing. The game decides whether an invalidated snapshot still applies. */
  activate(value: T, stale: boolean): void;
  /** Adjust placement for other HUD controls. The input rectangle is in unscaled root pixels. */
  layout?(anchor: Rect): ActionMenuLayout;
  /** Outside presses dismiss by default. Return 'ignore' to keep open or 'consume' to also block the press. */
  outside?(event: PointerEvent): 'ignore' | 'dismiss' | 'consume';
  /** Called on every close, including replacement and disposal. */
  closed?(): void;
  /** Up/down scroll step in logical pixels. Default 40. */
  scrollStepPx?: number;
  /** Extra room for focus rings in logical pixels. Default 3. */
  focusPaddingPx?: number;
}

export interface ActionMenuController {
  readonly visible: boolean;
  readonly held: boolean;
  /** Returns false while held, after disposal or if render closes the menu. Focus the first enabled button on request. */
  open(anchor: HTMLElement, focus?: boolean): boolean;
  /** Re-read and position after changes. A pointer freezes both, a key only freezes the contents. */
  refresh(): void;
  /** Dismiss unless already held. Only pending confirmations can still activate, with stale set. */
  invalidate(): void;
  /** Forward an intercepted press that won't reach the window listener. */
  outside(event: PointerEvent): void;
  close(): void;
  dispose(): void;
}

/** Bind a labelled group of native buttons. Position the scrolling panel at top/left zero in a positioned root. */
export function mountActionMenu<T>(root: HTMLElement, panel: HTMLElement, options: ActionMenuOptions<T>): ActionMenuController {
  const { scrollStepPx = 40, focusPaddingPx = 3 } = options;
  if (!Number.isFinite(scrollStepPx) || scrollStepPx <= 0) throw new RangeError('scrollStepPx must be positive and finite');
  if (!Number.isFinite(focusPaddingPx) || focusPaddingPx < 0) throw new RangeError('focusPaddingPx must be nonnegative and finite');
  const doc = panel.ownerDocument, win = doc.defaultView;
  const abort = new AbortController(), { signal } = abort, capture = { signal, capture: true };
  const original = { hidden: panel.hidden, tabIndex: panel.tabIndex, maxWidth: panel.style.maxWidth,
    maxHeight: panel.style.maxHeight, transform: panel.style.transform };
  panel.hidden = true;
  panel.tabIndex = -1;
  let current: { anchor: HTMLElement; stale: boolean; scroll: number; pending: boolean } | undefined;
  let items: readonly ActionMenuItem<T>[] = [];
  // One pointer and one key can overlap. The first valid confirmation closes both.
  let pointer: { id: number; item: ActionMenuItem<T>; events: AbortController } | undefined;
  let key: { name: string; item: ActionMenuItem<T> } | undefined;

  function releasePointer(): void {
    pointer?.events.abort();
    pointer = undefined;
  }
  function close(restoreAnchor = false): void {
    if (!current) return;
    const { anchor } = current;
    const restore = restoreAnchor || panel.contains(doc.activeElement);
    current = key = undefined;
    releasePointer();
    items = [];
    panel.hidden = true;
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
    options.closed?.();
  }
  function settle(): void {
    if (!current || pointer || key) return;
    if (current.stale) close();
    else if (current.pending) refresh();
  }
  function cancel(): void {
    key = undefined;
    releasePointer();
    settle();
  }
  function enabled(item: ActionMenuItem<T>): boolean {
    return !item.button.disabled && !item.button.hidden && panel.contains(item.button);
  }
  function resolve(target: EventTarget | null): ActionMenuItem<T> | undefined {
    if (!current || doc.hidden || panel.hidden || !panel.isConnected || !target) return;
    return items.find(item => item.button.contains(target as Node) && enabled(item));
  }
  function activate(item: ActionMenuItem<T>): void {
    if (!current) return;
    const { stale } = current;
    close();
    options.activate(item.value, stale);
  }
  function reveal(button: HTMLButtonElement): boolean {
    if (!current || !panel.style.maxHeight || !panel.clientHeight || panel.scrollHeight <= panel.clientHeight) return false;
    const top = Math.max(0, button.offsetTop - focusPaddingPx);
    const bottom = button.offsetTop + button.offsetHeight + focusPaddingPx;
    const last = Math.max(0, panel.scrollHeight - panel.clientHeight);
    // A row taller than the viewport cannot show both edges. Align its start only.
    const want = top < panel.scrollTop || bottom - top > panel.clientHeight ? top
      : Math.max(panel.scrollTop, bottom - panel.clientHeight);
    const next = Math.min(last, want);
    if (Math.abs(next - panel.scrollTop) < 0.5) return false;
    panel.scrollTop = next;
    current.scroll = panel.scrollTop;
    return true;
  }
  function position(): void {
    if (!current || pointer) return;
    const r = root.getBoundingClientRect(), a = current.anchor.getBoundingClientRect();
    const sx = r.width && root.offsetWidth ? root.offsetWidth / r.width : 1;
    const sy = r.height && root.offsetHeight ? root.offsetHeight / r.height : 1;
    const anchor = { x: (a.left - r.left) * sx, y: (a.top - r.top) * sy, width: a.width * sx, height: a.height * sy };
    const session = current;
    const layout = options.layout?.(anchor) ?? {};
    if (current !== session) return;
    const { left = 8, top = 8, right = 8, bottom = 8 } = layout.insets ?? {};
    if (![left, top, right, bottom].every(n => Number.isFinite(n) && n >= 0)) {
      throw new RangeError('insets must be finite and nonnegative');
    }
    if (layout.maxWidthPx !== undefined && (!Number.isFinite(layout.maxWidthPx) || layout.maxWidthPx <= 0)) {
      throw new RangeError('maxWidthPx must be positive and finite');
    }
    const viewport = doc.documentElement;
    const x = Math.max(left, -r.left * sx), y = Math.max(top, -r.top * sy);
    const width = Math.max(0, Math.min(r.width * sx - right, ((viewport.clientWidth || r.right) - r.left) * sx) - x);
    const height = Math.max(0, Math.min(r.height * sy - bottom, ((viewport.clientHeight || r.bottom) - r.top) * sy) - y);
    const previous = panel.style.maxHeight;
    // Measuring unconstrained content can reset scrollTop. Keep the reading position across a temporarily tall viewport.
    if (previous) current.scroll = panel.scrollTop;
    panel.style.maxHeight = '';
    panel.style.maxWidth = '';
    if (layout.maxWidthPx !== undefined || panel.offsetWidth > width) {
      panel.style.maxWidth = Math.min(width, layout.maxWidthPx ?? width) + 'px';
    }
    const size = { width: panel.offsetWidth, height: panel.offsetHeight };
    const pos = placeActionMenu(layout.anchor ?? anchor, size, { x, y, width, height }, layout);
    if (pos.maxHeight !== null) {
      panel.style.maxHeight = pos.maxHeight + 'px';
      panel.scrollTop = current.scroll;
      const keep = key?.item ?? items.find(item => item.button === doc.activeElement);
      if (previous !== panel.style.maxHeight && keep) reveal(keep.button);
    }
    const dx = pos.x + (root.scrollLeft || 0) - (root.clientLeft || 0);
    const dy = pos.y + (root.scrollTop || 0) - (root.clientTop || 0);
    panel.style.transform = `translate(${dx}px, ${dy}px)`;
  }
  function refresh(): void {
    const session = current;
    if (!session) return;
    // Keep a single refresh for event-driven callers if the press ends without a sale.
    session.pending = !!pointer || !!key;
    if (pointer) return;
    if (!key) {
      const focused = doc.activeElement;
      const hadFocus = panel.contains(focused);
      const before = items.find(item => item.button === focused);
      const next = options.render(session.anchor);
      if (current !== session) return;
      if (!next) return close();
      items = next;
      if (hadFocus && (before || focused === panel || !panel.contains(focused))) {
        const after = before && items.find(item => item.key === before.key && enabled(item));
        const target = after?.button ?? panel;
        if (target !== doc.activeElement) target.focus({ preventScroll: true });
      }
    }
    position();
  }
  function outside(e: PointerEvent): void {
    if (!current || key || pointer || panel.contains(e.target as Node)) return;
    const session = current;
    const policy = options.outside?.(e);
    if (current !== session || policy === 'ignore') return;
    close();
    if (policy === 'consume') {
      e.preventDefault();
      e.stopPropagation();
    }
  }
  function abandon(e: PointerEvent): void {
    if (pointer?.id !== e.pointerId) return;
    releasePointer();
    settle();
  }
  function move(e: PointerEvent): void {
    if (!pointer || pointer.id !== e.pointerId) return;
    const r = panel.getBoundingClientRect();
    if (e.buttons !== 1 || e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) abandon(e);
  }
  function up(e: PointerEvent): void {
    if (!pointer || pointer.id !== e.pointerId) return;
    const { item } = pointer;
    releasePointer();
    // Touch capture can still target the original button after a slide. Test the actual release point.
    if (!e.defaultPrevented && e.button === 0 && resolve(doc.elementFromPoint(e.clientX, e.clientY)) === item) activate(item);
    else settle();
  }
  panel.addEventListener('pointerdown', e => {
    if (pointer || current?.stale || e.button !== 0 || e.defaultPrevented) return;
    const item = resolve(e.target);
    if (!item) return;
    const events = new AbortController(), listen = { signal: events.signal, capture: true };
    pointer = { item, id: e.pointerId, events };
    win?.addEventListener('pointermove', move, listen);
    win?.addEventListener('pointerup', up, listen);
    win?.addEventListener('pointercancel', abandon, listen);
    win?.addEventListener('lostpointercapture', abandon, listen);
  }, { signal });
  panel.addEventListener('pointerleave', abandon, { signal });
  panel.addEventListener('keydown', e => {
    if (!current || e.defaultPrevented) return;
    if (panel.style.maxHeight && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      e.stopPropagation();
      panel.scrollTop += e.key === 'ArrowDown' ? scrollStepPx : -scrollStepPx;
      return;
    }
    if (e.key !== ' ' && e.key !== 'Enter') return;
    // Leave unrelated controls such as a dismiss button to their native activation.
    if (e.target !== panel && !items.some(item => item.button.contains(e.target as Node))) return;
    e.stopPropagation();
    const item = resolve(e.target);
    if (!item || key || current.stale || e.repeat || reveal(item.button)) return e.preventDefault();
    key = { name: e.key, item };
    if (e.key === ' ') e.preventDefault();
  }, { signal });
  panel.addEventListener('click', e => {
    if (e.detail !== 0 || e.defaultPrevented) return;
    const item = resolve(e.target);
    if (!item || (key ? key.name !== 'Enter' || key.item !== item : pointer || current?.stale)) return;
    activate(item);
  }, { signal });
  win?.addEventListener('keyup', e => {
    if (!key || key.name !== e.key) return;
    const { item } = key;
    key = undefined;
    if (e.key === ' ' && !e.defaultPrevented && resolve(item.button) === item) activate(item);
    else settle();
  }, capture);
  win?.addEventListener('keydown', e => {
    if (!current) return;
    if (e.key === 'Tab') {
      key = undefined;
      settle();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    }
  }, capture);
  win?.addEventListener('pointerdown', outside, capture);
  win?.addEventListener('blur', cancel, { signal });
  win?.addEventListener('resize', position, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal });
  doc.addEventListener('pointerlockchange', cancel, { signal });

  return {
    get visible() { return !!current; },
    get held() { return !!pointer || !!key; },
    open(anchor, focus = false) {
      if (signal.aborted || pointer || key) return false;
      close();
      if (signal.aborted || current) return false;
      const session = current = { anchor, stale: false, scroll: 0, pending: false };
      panel.hidden = false;
      panel.style.maxHeight = '';
      panel.scrollTop = 0;
      refresh();
      if (current !== session) return false;
      if (focus) {
        const first = items.find(enabled);
        (first?.button ?? panel).focus({ preventScroll: true });
        if (current === session && first) reveal(first.button);
      }
      return current === session;
    },
    refresh, outside, close,
    invalidate() {
      if (current) current.stale = true;
      settle();
    },
    dispose() {
      if (signal.aborted) return;
      abort.abort();
      close();
      panel.hidden = original.hidden;
      panel.tabIndex = original.tabIndex;
      Object.assign(panel.style, { maxWidth: original.maxWidth, maxHeight: original.maxHeight, transform: original.transform });
    },
  };
}

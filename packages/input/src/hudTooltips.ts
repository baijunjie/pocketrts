import { InputKindTracker, MOUSE_COMPAT_TIME } from './devices.js';
import { placeTooltip } from './hud.js';
import type { Point } from './point.js';

export type TooltipMode = 'hover' | 'focus' | 'hold';

export interface TooltipOptions {
  /** Hover delay, touch/pen hold and live update interval in ms. Defaults 400, 500 and 150. */
  hoverMs?: number;
  holdMs?: number;
  refreshMs?: number;
  /** Maximum travel before a hold is abandoned. Default 8 client CSS pixels. */
  tapSlopPx?: number;
  /** Inset and separation in unscaled root CSS pixels. Default 8. */
  gapPx?: number;
  /** Optional class on the tooltip while its content needs scrolling. */
  scrollableClass?: string;
  /** Optional width limit in logical CSS pixels, in addition to the visible viewport. */
  maxWidthPx?: number;
  /** Stable identity across redraws. Defaults to the element itself. */
  key?(source: HTMLElement): unknown;
  /** A competing interaction owns the source, including its release. Default false. */
  blocked?(source: HTMLElement): boolean;
  /** Default textContent from data-tooltip. Optionally anchor beside another element or use a host sharing the root origin. */
  render?(box: HTMLElement, source: HTMLElement, mode: TooltipMode): void | { anchor?: Element; host?: Element };
}

interface Tip {
  source: HTMLElement;
  key: unknown;
  at: Point;
  mode: TooltipMode;
}

let nextId = 0;
const selector = '[data-tooltip]:not([data-tooltip=""])';

function position(root: HTMLElement, box: HTMLElement, at: Point, anchor: Element | undefined, gap: number, maxWidth: number): void {
  const r = root.getBoundingClientRect(), viewport = root.ownerDocument.documentElement;
  const sx = r.width && root.offsetWidth ? root.offsetWidth / r.width : 1;
  const sy = r.height && root.offsetHeight ? root.offsetHeight / r.height : 1;
  const left = Math.max(0, r.left), top = Math.max(0, r.top);
  const width = Math.max(0, (Math.min(viewport.clientWidth, r.right) - left) * sx - 2 * gap);
  const height = Math.max(0, (Math.min(viewport.clientHeight, r.bottom) - top) * sy - 2 * gap);
  const rect = anchor?.getBoundingClientRect();
  const origin = {
    x: ((rect?.left ?? at.x) - left) * sx - gap,
    y: ((rect?.top ?? at.y) - top) * sy - gap,
    height: (rect?.height ?? 0) * sy,
  };
  box.style.maxWidth = `${Math.min(width, maxWidth)}px`;
  box.style.maxHeight = `${height}px`;
  box.hidden = false;
  const measure = () => placeTooltip(origin, { width: box.offsetWidth, height: box.offsetHeight }, { width, height }, gap);
  let pos = measure();
  if (pos.availableHeight > 0 && box.offsetHeight > pos.availableHeight) {
    box.style.maxHeight = `${pos.availableHeight}px`;
    pos = measure();
  }
  const x = (left - r.left) * sx + gap + pos.x + (root.scrollLeft || 0) - (root.clientLeft || 0);
  const y = (top - r.top) * sy + gap + pos.y + (root.scrollTop || 0) - (root.clientTop || 0);
  box.style.transform = `translate(${x}px, ${y}px)`;
  box.style.pointerEvents = box.scrollHeight > box.clientHeight ? 'auto' : 'none';
}

/** Delegate data-tooltip controls under a positioned HUD root. Style the returned element before first use. */
export function mountTooltips(root: HTMLElement, options: TooltipOptions = {}) {
  const { hoverMs = 400, holdMs = 500, refreshMs = 150, tapSlopPx = 8, gapPx = 8 } = options;
  for (const [name, value] of Object.entries({ hoverMs, holdMs, tapSlopPx, gapPx })) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be finite and nonnegative`);
  }
  if (!Number.isFinite(refreshMs) || refreshMs <= 0) throw new RangeError('refreshMs must be finite and positive');
  if (options.maxWidthPx !== undefined && (!Number.isFinite(options.maxWidthPx) || options.maxWidthPx <= 0)) {
    throw new RangeError('maxWidthPx must be finite and positive');
  }
  const doc = root.ownerDocument, win = doc.defaultView;
  const box = doc.createElement('div');
  box.id = `hud-tooltip-${++nextId}`;
  box.setAttribute('role', 'tooltip');
  box.setAttribute('dir', 'auto');
  Object.assign(box.style, { position: 'absolute', left: '0', top: '0', boxSizing: 'border-box',
    width: 'max-content', overflowY: 'auto', whiteSpace: 'pre-line', overflowWrap: 'anywhere' });
  box.hidden = true;
  let input = new InputKindTracker('mouse');
  const abort = new AbortController();
  const { signal } = abort, capture = { signal, capture: true };
  const held = new Map<number, Tip>();
  let active: Tip | undefined, described: HTMLElement | undefined;
  let press: (Tip & { pointer: number; time: number }) | undefined;
  let click: { at: Point; time: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false, keyboard = true, updating = false;

  function moved(e: MouseEvent, at: Point): boolean {
    return Math.hypot(e.clientX - at.x, e.clientY - at.y) > tapSlopPx;
  }
  function hit({ x, y }: Point): HTMLElement | null {
    let el = doc.elementFromPoint(x, y);
    if (el && box.contains(el)) el = doc.elementsFromPoint(x, y).find(node => !box.contains(node)) ?? null;
    if (!el || !root.contains(el)) return null;
    // Disabled buttons can use pointer-events:none to let their parent receive the press.
    for (const button of Array.from(el.querySelectorAll<HTMLElement>('button:disabled' + selector))) {
      const r = button.getBoundingClientRect();
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return button;
    }
    const source = el.closest<HTMLElement>(selector + ',button,input,select,textarea,a[href],[role="button"]');
    return source?.dataset.tooltip && root.contains(source) ? source : null;
  }
  function key(source: HTMLElement) { return options.key?.(source) ?? source; }
  function describe(source?: HTMLElement): void {
    const attr = 'aria-describedby';
    if (described && described !== source) {
      const ids = described.getAttribute(attr)?.split(/\s+/).filter(id => id && id !== box.id);
      if (ids?.length) described.setAttribute(attr, ids.join(' '));
      else described.removeAttribute(attr);
      described = undefined;
    }
    if (!source) return;
    const ids = source.getAttribute(attr);
    if (!ids?.split(/\s+/).includes(box.id)) {
      source.setAttribute(attr, ids ? ids + ' ' + box.id : box.id);
      described = source;
    }
  }
  function hide(): void {
    clearTimeout(timer);
    active = press = undefined;
    waiting = false;
    box.hidden = true;
    if (options.scrollableClass) box.classList.remove(options.scrollableClass);
    describe();
  }
  function activate(tip: Tip): void {
    if (signal.aborted) return;
    hide();
    active = tip;
    box.scrollTop = 0;
    waiting = tip.mode === 'hover';
    if (waiting) timer = setTimeout(() => { waiting = false; refresh(); }, hoverMs);
    else refresh();
  }
  function current(t: Tip): HTMLElement | null {
    const s = t.source;
    if (t.mode === 'focus') return doc.activeElement === s && root.contains(s) && s.dataset.tooltip ? s : null;
    const candidate = hit(t.at);
    if (t.mode === 'hover' || (candidate && key(candidate) === t.key)) return candidate;
    // Live text can move a held control away from the original press. Keep it only while unobscured.
    if (!root.contains(s) || !s.dataset.tooltip || key(s) !== t.key) return null;
    const r = s.getBoundingClientRect();
    return r.width && r.height && hit({ x: r.left + r.width / 2, y: r.top + r.height / 2 }) === s ? s : null;
  }
  function refresh(): void {
    const t = active;
    if (!t || waiting || updating) return;
    clearTimeout(timer);
    updating = true;
    try {
      const source = current(t);
      if (t !== active) return;
      if (!source || !root.isConnected || options.blocked?.(source)) return hide();
      const identity = key(source);
      if (t !== active) return;
      if (identity !== t.key) {
        if (t.mode === 'hover') return activate({ ...t, source, key: identity });
        return hide();
      }
      t.source = source;
      const layout = options.render?.(box, source, t.mode);
      if (active !== t) return;
      if (!options.render && box.textContent !== source.dataset.tooltip) box.textContent = source.dataset.tooltip!;
      const host = layout?.host ?? root;
      if (box.parentElement !== host) host.append(box);
      describe(source);
      position(root, box, t.at, layout?.anchor ?? (t.mode === 'hover' ? undefined : source), gapPx, options.maxWidthPx ?? Infinity);
      if (options.scrollableClass) box.classList.toggle(options.scrollableClass, box.style.pointerEvents === 'auto');
      timer = setTimeout(refresh, refreshMs);
    } finally {
      updating = false;
    }
  }
  function hover(e: PointerEvent): void {
    if (doc.hidden || e.pointerType !== 'mouse' || e.buttons || input.kind !== 'mouse' || press) return;
    const at = { x: e.clientX, y: e.clientY };
    if (!box.hidden && box.style.pointerEvents === 'auto') {
      const r = box.getBoundingClientRect();
      if (at.x >= r.left - gapPx && at.x <= r.right + gapPx && at.y >= r.top - gapPx && at.y <= r.bottom + gapPx) return;
    }
    const source = hit(at);
    if (!source || options.blocked?.(source)) return hide();
    const identity = key(source);
    if (active?.mode === 'hover' && active.key === identity) active.at = at;
    else activate({ source, at, key: identity, mode: 'hover' });
  }
  function hold(): void {
    const p = press;
    if (!p) return;
    hide();
    if (options.blocked?.(p.source) || signal.aborted) return;
    held.set(p.pointer, p);
    const source = hit(p.at);
    if (source && key(source) === p.key) {
      p.source = source;
      activate(p);
    }
  }
  function reset(): void {
    hide();
    input = new InputKindTracker('mouse');
    keyboard = true;
    held.clear();
    click = undefined;
  }
  doc.addEventListener('pointerover', e => {
    // Tabbing can scroll a row under a stationary mouse. Wait for motion before replacing the focus tip.
    if (active?.mode !== 'focus') hover(e);
  }, capture);
  doc.addEventListener('pointermove', e => {
    if (press?.pointer === e.pointerId && moved(e, press.at)) hide();
    if (!e.buttons) input.move(e.pointerType, e.movementX ?? 0, e.movementY ?? 0, performance.now() / 1000);
    hover(e);
  }, capture);
  doc.addEventListener('pointerout', e => {
    if (!e.relatedTarget && e.pointerType === 'mouse' && active?.mode === 'hover') hide();
  }, capture);
  doc.addEventListener('pointerdown', e => {
    const time = performance.now(), pointer = e.pointerId;
    input.down(pointer, e.pointerType, time / 1000);
    if (box.contains(e.target as Node) || (e.pointerType === 'mouse' && input.kind === 'touch')) return;
    keyboard = false;
    click = undefined;
    held.delete(pointer);
    hide();
    if (doc.hidden || e.pointerType === 'mouse' || !e.isPrimary || e.button !== 0) return;
    const at = { x: e.clientX, y: e.clientY }, source = hit(at);
    if (!source) return;
    const identity = key(source);
    if (signal.aborted) return;
    press = { source, key: identity, at, pointer, time, mode: 'hold' };
    timer = setTimeout(hold, holdMs);
  }, capture);
  // Run before delegated controls commit on pointerup. Dismissing a shown hold must not turn it into a tap.
  win?.addEventListener('pointerup', e => {
    if (e.pointerType === 'mouse') return;
    const time = performance.now(), pointer = e.pointerId;
    input.up(pointer, e.pointerType, time / 1000);
    if (press?.pointer === pointer) {
      if (time - press.time >= holdMs && !moved(e, press.at)) hold();
      else hide();
    }
    const source = held.get(pointer)?.source;
    if (!source) return;
    held.delete(pointer);
    if (options.blocked?.(source)) return hide();
    e.preventDefault();
    click = { at: { x: e.clientX, y: e.clientY }, time };
  }, capture);
  doc.addEventListener('click', e => {
    if (!click || !e.detail || performance.now() - click.time >= MOUSE_COMPAT_TIME * 1000 || moved(e, click.at)) return;
    click = undefined;
    e.preventDefault();
    e.stopPropagation();
  }, capture);
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    doc.addEventListener(type, e => {
      // Normal capture loss follows pointerup. Leave a successfully opened tooltip in place.
      if (type === 'lostpointercapture' && press?.pointer !== e.pointerId && !held.has(e.pointerId)) return;
      input.up(e.pointerId, e.pointerType, performance.now() / 1000);
      const heldTip = held.get(e.pointerId);
      held.delete(e.pointerId);
      if (press?.pointer === e.pointerId || (heldTip && active === heldTip)
        || (e.pointerType === 'mouse' && active?.mode === 'hover')) hide();
    }, capture);
  }
  doc.addEventListener('contextmenu', e => { if (press || held.size) e.preventDefault(); }, capture);
  doc.addEventListener('focusin', e => {
    const source = e.target as HTMLElement;
    if (doc.hidden || !keyboard || press || active?.mode === 'hold' || !root.contains(source) || !source.dataset?.tooltip
      || !source.matches(':focus-visible')) return;
    const r = source.getBoundingClientRect();
    activate({ source, mode: 'focus', key: key(source), at: { x: r.left, y: r.bottom } });
  }, { signal });
  doc.addEventListener('focusout', () => { if (active?.mode === 'focus') hide(); }, { signal });
  win?.addEventListener('keydown', e => {
    if (e.key !== 'Escape') keyboard = true;
    if (e.key === 'Escape' || e.key === 'Tab') hide();
  }, capture);
  doc.addEventListener('wheel', e => { if (!box.contains(e.target as Node)) hide(); }, { ...capture, passive: true });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset(); }, { signal });
  doc.addEventListener('pointerlockchange', reset, { signal });
  doc.addEventListener('fullscreenchange', reset, { signal });
  win?.addEventListener('blur', reset, { signal });
  win?.addEventListener('resize', hide, { signal });
  return {
    element: box, refresh, hide,
    dispose() {
      if (signal.aborted) return;
      reset();
      abort.abort();
      box.remove();
    },
  };
}

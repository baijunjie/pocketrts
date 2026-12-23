import { WHEEL_LINE } from './wheel.js';

export interface ScrollEdges {
  overflow: boolean;
  atStart: boolean;
  atEnd: boolean;
}

export interface ScrollOptions {
  /** CSS pixels per wheel line. Defaults to WHEEL_LINE. A page is one visible width. */
  linePx?: number;
  /** Account for subpixel rounding at either edge. Default 1 CSS pixel. */
  tolerancePx?: number;
  /** Default false. In RTL, scrollLeft runs from zero towards negative values. */
  rtl?: boolean;
  /** Runs on mount and when an edge or overflow changes. */
  edges?(state: ScrollEdges): void;
  /** Runs after a wheel or pan changes the scroll position. */
  moved?(left: number, previous: number): void;
}

export interface HorizontalScroll {
  readonly left: number;
  /** Drag from an initial scrollLeft by a signed displacement in client CSS pixels. */
  pan(from: number, deltaX: number): void;
  refresh(): void;
  dispose(): void;
}

/** Own wheel events while the row overflows, even at an edge, so they cannot zoom the scene behind it. */
export function mountHorizontalScroll(element: HTMLElement, options: ScrollOptions = {}): HorizontalScroll {
  const line = options.linePx ?? WHEEL_LINE, tolerance = options.tolerancePx ?? 1;
  if (!Number.isFinite(line) || line <= 0) throw new RangeError('linePx must be finite and positive');
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new RangeError('tolerancePx must be finite and nonnegative');
  const abort = new AbortController();
  const { signal } = abort;
  let last: ScrollEdges | undefined;

  function refresh(): void {
    if (signal.aborted) return;
    const room = element.scrollWidth - element.clientWidth;
    const offset = options.rtl ? -element.scrollLeft : element.scrollLeft;
    const overflow = room > 0, atStart = !overflow || offset <= tolerance, atEnd = !overflow || offset >= room - tolerance;
    if (last && last.overflow === overflow && last.atStart === atStart && last.atEnd === atEnd) return;
    last = { overflow, atStart, atEnd };
    options.edges?.(last);
  }
  function move(left: number): void {
    if (signal.aborted) return;
    const previous = element.scrollLeft;
    element.scrollLeft = left;
    if (element.scrollLeft !== previous) options.moved?.(element.scrollLeft, previous);
    refresh();
  }
  element.addEventListener('wheel', e => {
    if (e.defaultPrevented || e.ctrlKey || element.scrollWidth <= element.clientWidth) return;
    const unit = e.deltaMode === 1 ? line : e.deltaMode === 2 ? element.clientWidth : 1;
    const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
    const delta = horizontal ? e.deltaX : options.rtl ? -e.deltaY : e.deltaY;
    if (!delta) return;
    e.preventDefault();
    e.stopPropagation();
    move(element.scrollLeft + unit * delta);
  }, { signal, passive: false });
  element.addEventListener('scroll', refresh, { signal, passive: true });
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
  resize?.observe(element);
  const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(refresh);
  changes?.observe(element, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  refresh();
  return {
    get left() { return element.scrollLeft; },
    pan(from, deltaX) {
      const width = element.getBoundingClientRect().width;
      move(from - deltaX * (width && element.offsetWidth ? element.offsetWidth / width : 1));
    },
    refresh,
    dispose() {
      if (signal.aborted) return;
      abort.abort();
      resize?.disconnect();
      changes?.disconnect();
    },
  };
}

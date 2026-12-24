import { HudLayout, type Size } from './hud.js';
import type { Point } from './point.js';

export interface ElementFrame {
  /** Screen pixels per CSS pixel of the element on each axis, 1 when nothing scales it. */
  readonly scaleX: number;
  readonly scaleY: number;
  /** Client coordinates to the element's own CSS pixels, from the top left of its border box. */
  toLocal(client: Point): Point;
  toScreen(local: Point): Point;
}

/** Measure an element now. Covers scaling and translation by any ancestor, not rotation. Measure again after layout changes. */
export function elementFrame(element: HTMLElement): ElementFrame {
  const { left, top } = element.getBoundingClientRect();
  // Layout sizes are rounded to whole pixels, which is coarse for a small element, and an empty one has no ratio at all.
  // Use a larger ancestor's ratio as long as the rounding explains the difference.
  const ratio = (side: 'width' | 'height', layout: 'offsetWidth' | 'offsetHeight'): number => {
    let best = 0, size = 0;
    for (let e: HTMLElement | null = element; e; e = e.parentElement) {
      const screen = e.getBoundingClientRect()[side], own = e[layout];
      if (!(screen > 0 && own > size)) continue;
      const next = screen / own;
      if (size && Math.abs(next - best) > 0.5 * (best / (size - 0.5) + next / (own - 0.5)) + 1e-6) break;
      best = next;
      size = own;
    }
    return best || 1;
  };
  const scaleX = ratio('width', 'offsetWidth'), scaleY = ratio('height', 'offsetHeight');
  return {
    scaleX, scaleY,
    toLocal: ({ x, y }) => ({ x: (x - left) / scaleX, y: (y - top) / scaleY }),
    toScreen: ({ x, y }) => ({ x: left + x * scaleX, y: top + y * scaleY }),
  };
}

export interface HudScalingOptions {
  /**
   * The smallest logical size the current layout fits in, or null to leave the root unscaled. Called on every update
   * with the viewport in unscaled CSS pixels, so the game can pick its layout tier here.
   */
  minimum(viewport: Size): Size | null;
  /** Upper limit of the scale. Default 1: never enlarge. */
  maxScale?: number;
  /**
   * After the scale or the logical size changed, with the new styles in place. Also runs for the first
   * measurement, before `mountHudScaling` returns.
   */
  changed?(layout: HudLayout | null): void;
}

export interface HudScaling {
  /** Scale and logical size now. Null while `minimum` declines or the viewport has no size. */
  readonly layout: HudLayout | null;
  /** Call when the layout tier or the minimum size changes. Viewport changes are followed automatically. */
  refresh(): void;
  /** Stop following the viewport and restore the root's inline styles. */
  dispose(): void;
}

// Longhand: reading or removing a shorthand would miss or drop sides the application set one by one
const MANAGED = ['position', 'top', 'right', 'bottom', 'left', 'box-sizing', 'width', 'height', 'min-width', 'min-height',
  'max-width', 'max-height', 'transform', 'transform-origin', '--hud-width', '--hud-height', '--hud-scale'] as const;

/**
 * Lay a full-viewport HUD root out at the logical size its layout needs and scale it back onto the viewport.
 *
 * CSS viewport units keep measuring the real viewport. Inside the root use `var(--hud-height, 100dvh)`,
 * `var(--hud-width, 100vw)` and, for lengths that must keep their size on screen such as safe areas,
 * `calc(env(safe-area-inset-left) / var(--hud-scale, 1))`. The variables exist only while the root is scaled.
 */
export function mountHudScaling(root: HTMLElement, options: HudScalingOptions): HudScaling {
  const { maxScale = 1 } = options, parent = root.parentElement;
  if (!parent) throw new Error('the HUD root must have a parent element');
  if (!(maxScale > 0 && Number.isFinite(maxScale))) throw new RangeError('maxScale must be positive and finite');
  // Fills the same box as the unscaled root. window.innerHeight is off on iOS while its toolbars move.
  const probe = root.ownerDocument.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;z-index:-1';
  parent.append(probe);
  const { style } = root;
  let original: [name: string, value: string, priority: string][] | undefined;
  let layout: HudLayout | null = null, measured = false, disposed = false;

  function restore(): void {
    if (!original) return;
    for (const name of MANAGED) style.removeProperty(name);
    for (const [name, value, priority] of original) if (value) style.setProperty(name, value, priority);
    original = undefined;
  }
  function apply({ width, height, scale }: HudLayout): void {
    original ??= MANAGED.map(name => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
    const values: Record<typeof MANAGED[number], string> = {
      position: 'fixed', top: '0', right: 'auto', bottom: 'auto', left: '0', 'box-sizing': 'border-box',
      width: `${width}px`, height: `${height}px`, 'min-width': '0', 'min-height': '0', 'max-width': 'none', 'max-height': 'none',
      transform: `scale(${scale})`, 'transform-origin': '0 0',
      '--hud-width': `${width}px`, '--hud-height': `${height}px`, '--hud-scale': String(scale),
    };
    for (const name of MANAGED) style.setProperty(name, values[name]);
  }
  function refresh(): void {
    if (disposed) return;
    const viewport = { width: probe.clientWidth, height: probe.clientHeight };
    const minimum = viewport.width > 0 && viewport.height > 0 ? options.minimum(viewport) : null;
    // The callback may have disposed of the controller
    if (disposed) return;
    const next = minimum && new HudLayout(viewport, minimum, {}, maxScale);
    if (measured && next?.scale === layout?.scale && next?.width === layout?.width && next?.height === layout?.height) return;
    measured = true;
    layout = next;
    if (next && next.scale !== 1) apply(next);
    else restore();
    options.changed?.(next);
  }
  const observer = new ResizeObserver(refresh);
  observer.observe(probe);
  try {
    refresh();
  } catch (error) {
    dispose();
    throw error;
  }
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    probe.remove();
    restore();
    layout = null;
  }
  return { get layout() { return layout; }, refresh, dispose };
}

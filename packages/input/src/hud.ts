import type { Point } from './point.js';

export interface Insets { left: number; top: number; right: number; bottom: number }
export interface Size { width: number; height: number }

/** Screen coordinates and safe insets are CSS pixels. Controls use logical units from the safe top left. */
export class HudLayout {
  readonly scale: number;
  readonly width: number;
  readonly height: number;
  private readonly offset: Point;

  /** Shrink to fit the minimum logical size. By default, never scale above 1. */
  constructor(screen: Size, minimum: Size, insets: Partial<Insets> = {}, maxScale = 1) {
    const { left = 0, top = 0, right = 0, bottom = 0 } = insets;
    const width = screen.width - left - right, height = screen.height - top - bottom;
    if (![left, top, right, bottom].every(n => Number.isFinite(n) && n >= 0)
      || ![width, height, minimum.width, minimum.height, maxScale].every(n => Number.isFinite(n) && n > 0)) {
      throw new RangeError('insets must be nonnegative and available size, minimum size and maxScale positive and finite');
    }
    this.offset = { x: left, y: top };
    this.scale = Math.min(maxScale, width / minimum.width, height / minimum.height);
    this.width = width / this.scale;
    this.height = height / this.scale;
  }

  toScreen(p: Point): Point {
    return { x: this.offset.x + p.x * this.scale, y: this.offset.y + p.y * this.scale };
  }

  local(p: Point): Point {
    return { x: (p.x - this.offset.x) / this.scale, y: (p.y - this.offset.y) / this.scale };
  }
}

export interface HudButton<T> extends Point, Size {
  id: T;
  /** Defaults to false. A disabled button blocks the battlefield but never activates. */
  disabled?: boolean;
}

export interface HudAction<T> { id: T; pointer: number; kind: 'tap' | 'hold' }

interface Press<T> {
  button: HudButton<T>;
  startMs: number;
  cancelled: boolean;
}

function contains(p: Point, rect: Point & Size): boolean {
  return p.x >= rect.x && p.x < rect.x + rect.width && p.y >= rect.y && p.y < rect.y + rect.height;
}

/**
 * Route captured ids here until up or cancel, all others to the battlefield recognizer.
 * Pass logical positions and monotonic times in milliseconds. Cancel on layout or control changes.
 */
export class HudButtons<T> {
  private readonly presses = new Map<number, Press<T>>();

  /** Omit holdMs to recognize taps only. */
  constructor(private readonly holdMs = Infinity) {
    if (!(holdMs >= 0)) throw new RangeError('holdMs must be nonnegative');
  }

  /** Last overlapping button wins. Down on an existing id replaces the missed release. */
  down(pointer: number, at: Point, nowMs: number, buttons: readonly HudButton<T>[]): boolean {
    this.presses.delete(pointer);
    for (let i = buttons.length - 1; i >= 0; i--) {
      const button = buttons[i];
      if (!contains(at, button)) continue;
      this.presses.set(pointer, { button, startMs: nowMs, cancelled: !!button.disabled });
      return true;
    }
    return false;
  }

  captured(pointer: number): boolean {
    return this.presses.has(pointer);
  }

  /** Sliding out cancels the action permanently, retaining capture. */
  move(pointer: number, at: Point): void {
    const press = this.presses.get(pointer);
    if (press && !contains(at, press.button)) press.cancelled = true;
  }

  /** Poll once per frame for long presses. A hold consumes the tap. */
  update(nowMs: number): HudAction<T>[] {
    const actions: HudAction<T>[] = [];
    for (const [pointer, press] of this.presses) {
      if (!press.cancelled && !press.button.disabled && nowMs - press.startMs >= this.holdMs) {
        press.cancelled = true;
        actions.push({ pointer, id: press.button.id, kind: 'hold' });
      }
    }
    return actions;
  }

  up(pointer: number, at: Point, nowMs: number): HudAction<T> | undefined {
    const press = this.presses.get(pointer);
    this.presses.delete(pointer);
    if (!press || press.cancelled || press.button.disabled || !contains(at, press.button)) return undefined;
    return { pointer, id: press.button.id, kind: nowMs - press.startMs >= this.holdMs ? 'hold' : 'tap' };
  }

  /** Omit the pointer to clear all captures on blur or relayout. */
  cancel(pointer?: number): void {
    if (pointer === undefined) this.presses.clear();
    else this.presses.delete(pointer);
  }
}

/**
 * Place a floating label around an anchor in the same local units as the bounds.
 * Prefer below, flip to the roomier side if needed and clamp both axes. The returned
 * height is the room available without covering the anchor, useful for scrollable text.
 */
export function placeTooltip(anchor: Point & Partial<Size>, label: Size, bounds: Size, gap = 8) {
  const right = anchor.x + (anchor.width ?? 0) + gap;
  const bottom = anchor.y + (anchor.height ?? 0) + gap;
  const above = anchor.y - gap, below = bounds.height - bottom;
  const flip = below < label.height && above > below;
  const x = right + label.width <= bounds.width ? right : anchor.x - gap - label.width;
  const y = flip ? above - label.height : bottom;
  return {
    x: Math.max(0, Math.min(x, bounds.width - label.width)),
    y: Math.max(0, Math.min(y, bounds.height - label.height)),
    availableHeight: Math.max(0, flip ? above : below),
  };
}

export interface ActionMenuPlacement {
  /** Prefer above, flipping to the roomier side if needed. Default 'auto'. */
  side?: 'auto' | 'above' | 'below';
  /** Separation from the anchor in logical CSS pixels. Default 8. */
  gapPx?: number;
  /** Allow covering the anchor to keep this much height, within the bounds. Default 0. */
  minHeightPx?: number;
  /** Constrain height for scrolling. Default true. */
  limitHeight?: boolean;
}

/** Centre on the anchor within a visible rectangle. All sizes and positions use the same logical units. */
export function placeActionMenu(anchor: Point & Size, menu: Size, bounds: Point & Size, options: ActionMenuPlacement = {}) {
  const { side = 'auto', gapPx = 8, minHeightPx = 0, limitHeight = true } = options;
  if (![gapPx, minHeightPx].every(n => Number.isFinite(n) && n >= 0)) {
    throw new RangeError('gapPx and minHeightPx must be finite and nonnegative');
  }
  const bottom = bounds.y + bounds.height;
  const above = Math.min(bottom, anchor.y - gapPx) - bounds.y;
  const below = bottom - Math.max(bounds.y, anchor.y + anchor.height + gapPx);
  const down = side === 'below' || (side === 'auto' && above < menu.height && below > above);
  const room = down ? below : above;
  const maxHeight = limitHeight && menu.height > room ? Math.min(bounds.height, Math.max(minHeightPx, room)) : null;
  const height = Math.min(menu.height, maxHeight ?? menu.height);
  const x = Math.min(anchor.x + (anchor.width - menu.width) / 2, bounds.x + bounds.width - menu.width);
  const y = down ? Math.min(bottom - height, bottom - below) : bounds.y + above - height;
  return { x: Math.max(bounds.x, x), y: Math.max(bounds.y, y), maxHeight };
}

import type { Size } from './hud.js';
import type { Point } from './point.js';

/** Add relative motion in CSS pixels. The cursor stops on the outermost pixel, so edge scrolling keeps running. */
export function moveVirtualCursor(at: Point, dx: number, dy: number, viewport: Size): Point {
  return {
    x: Math.min(Math.max(0, viewport.width - 1), Math.max(0, at.x + dx)),
    y: Math.min(Math.max(0, viewport.height - 1), Math.max(0, at.y + dy)),
  };
}

export interface VirtualClick extends Point { timeMs: number }

export interface ClickOptions {
  /** Longest gap between clicks of one sequence, in milliseconds. Default 400. */
  clickGapMs?: number;
  /** Farthest straight-line distance between them, in CSS pixels. Default 6. */
  clickDistancePx?: number;
}

/** Position of a click in its sequence, from 1. Pass null after a click on another target. */
export function clickCount(previous: (VirtualClick & { count: number }) | null, click: VirtualClick,
  { clickGapMs = 400, clickDistancePx = 6 }: ClickOptions = {}): number {
  return previous && click.timeMs - previous.timeMs <= clickGapMs
    && Math.hypot(click.x - previous.x, click.y - previous.y) <= clickDistancePx ? previous.count + 1 : 1;
}

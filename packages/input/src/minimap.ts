import { GestureRecognizer, type GestureOptions } from './gestures.js';
import type { Point } from './point.js';

/** Origin at top left. A fixed scale keeps every corner inside the panel at every rotation. */
export class Minimap {
  readonly scale: number;
  private readonly cos: number;
  private readonly sin: number;

  /** Panel dimensions in local pixels. Clockwise rotation in radians, default zero. */
  constructor(readonly worldWidth: number, readonly worldHeight: number,
    readonly width: number, readonly height: number, readonly radians = 0) {
    if (![worldWidth, worldHeight, width, height].every(x => Number.isFinite(x) && x > 0) || !Number.isFinite(radians)) {
      throw new RangeError('world and panel dimensions must be finite and positive and radians finite');
    }
    this.scale = Math.min(width, height) / Math.hypot(worldWidth, worldHeight);
    this.cos = Math.cos(radians);
    this.sin = Math.sin(radians);
  }

  project(point: Point): Point {
    const x = point.x - this.worldWidth / 2, y = point.y - this.worldHeight / 2;
    return {
      x: this.width / 2 + this.scale * (x * this.cos - y * this.sin),
      y: this.height / 2 + this.scale * (x * this.sin + y * this.cos),
    };
  }

  /** Outside points clamp to the nearest world edge. */
  toWorld(px: number, py: number): Point {
    const x = (px - this.width / 2) / this.scale, y = (py - this.height / 2) / this.scale;
    return {
      x: Math.max(0, Math.min(this.worldWidth, this.worldWidth / 2 + x * this.cos + y * this.sin)),
      y: Math.max(0, Math.min(this.worldHeight, this.worldHeight / 2 - x * this.sin + y * this.cos)),
    };
  }

  /** Ground intersections in camera corner order or a route polyline. */
  path(points: readonly Point[]): Point[] {
    return points.map(p => this.project(p));
  }

  /** Supply only legitimately known positions, including remembered positions for hidden sites. */
  markers<T>(items: readonly MapMarker<T>[]): MapMarker<T>[] {
    return items.map(item => ({ ...item, at: this.project(item.at) }));
  }
}

export interface MapMarker<T> {
  layer: 'entity' | 'selection' | 'group' | 'order';
  at: Point;
  data: T;
}

/** Row-major mask for a map-sized texture. 0 unseen, 1 explored, 2 currently visible. */
export function fogLayer(visible: ArrayLike<number>, explored: ArrayLike<number>,
  out = new Uint8Array(visible.length)): Uint8Array {
  if (visible.length !== explored.length || out.length !== visible.length) {
    throw new RangeError('visible, explored and out must have equal lengths');
  }
  for (let i = 0; i < out.length; i++) out[i] = visible[i] ? 2 : explored[i] ? 1 : 0;
  return out;
}

export interface CombatPing { at: Point; side: number; startMs: number }

/** Keep one instance per match. Advance with monotonic milliseconds, including frames with no hits. */
export class CombatPings {
  private active: CombatPing[] = [];

  constructor(readonly durationMs: number, readonly spacingPx: number) {
    if (!Number.isFinite(durationMs) || durationMs <= 0 || !Number.isFinite(spacingPx) || spacingPx < 0) {
      throw new RangeError('durationMs must be positive and spacingPx nonnegative, both finite');
    }
  }

  update(map: Minimap, nowMs: number, side: number, hits: readonly Point[], visible: (p: Point) => boolean): CombatPing[] {
    this.active = this.active.filter(p => nowMs - p.startMs < this.durationMs);
    const shown = this.active.filter(p => p.side === side && visible(p.at));
    for (const hit of hits) {
      if (!visible(hit) || shown.some(p => Math.hypot(p.at.x - hit.x, p.at.y - hit.y) * map.scale <= this.spacingPx)) continue;
      const ping = { at: { x: hit.x, y: hit.y }, side, startMs: nowMs };
      shown.push(ping);
      this.active.push(ping);
    }
    return shown.map(p => ({ ...p, at: map.project(p.at) }));
  }
}

/** A tap locates or orders, a drag only locates. Cancel on layout or input mode changes. */
export function minimapGestures(map: () => Minimap, tap: 'locate' | 'order',
  emit: (action: 'locate' | 'order', world: Point) => void, options?: GestureOptions): GestureRecognizer {
  return new GestureRecognizer({
    tap: (x, y) => emit(tap, map().toWorld(x, y)),
    drag: (_, __, x, y) => emit('locate', map().toWorld(x, y)),
  }, options);
}

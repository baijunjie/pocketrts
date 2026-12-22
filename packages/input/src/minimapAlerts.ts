import { CombatPings, type Minimap } from './minimap.js';
import type { Point } from './point.js';

export interface MinimapStroke {
  color: string;
  /** Positive width in panel pixels, default 1. */
  widthPx?: number;
  /** Optional wider stroke drawn first, default none. */
  outline?: { color: string; widthPx: number };
}

export interface PingAnimation {
  /** Projected centre in panel pixels. */
  at: Point;
  color: string;
  startMs: number;
  /** Fraction of the entire lifetime and of the current pulse, both in [0, 1). */
  progress: number;
  phase: number;
}

export interface PingStyle extends Partial<MinimapStroke> {
  /** Number of expansion and fade cycles over the lifetime, default 1. May be fractional. */
  pulses?: number;
  /** Start and end radii in panel pixels, default [4, 18]. */
  radiusPx?: readonly [number, number];
  /** Replace the ring. The context uses panel pixels with the world clip applied. */
  draw?(ctx: CanvasRenderingContext2D, ping: PingAnimation, map: Minimap): void;
}

export interface MinimapAlertOptions {
  /** Lifetime of hits and signals in milliseconds, default 3000. */
  durationMs?: number;
  /** Hit merge distance in panel pixels, inclusive. Default 20. */
  spacingPx?: number;
  /** Default red (#ff493b) expanding ring. */
  hitStyle?: PingStyle;
  /** Default white expanding ring. */
  signalStyle?: PingStyle;
}

export interface MinimapAlerts {
  nowMs: number;
  observer: number;
  /** World positions at impact. Invisible hits are discarded. */
  hits?: readonly Point[];
  /** Independent observer-safe notifications, newest drawn first, visible only while in sight. */
  signals?: readonly { at: Point; color?: string }[];
}

export function checkStroke(style: Partial<MinimapStroke>): void {
  for (const width of [style.widthPx ?? 1, style.outline?.widthPx ?? 1]) {
    if (!(width > 0 && Number.isFinite(width))) throw new RangeError('widthPx must be positive and finite');
  }
}

export function stroke(ctx: CanvasRenderingContext2D, style: MinimapStroke): void {
  if (style.outline) {
    ctx.lineWidth = style.outline.widthPx;
    ctx.strokeStyle = style.outline.color;
    ctx.stroke();
  }
  ctx.lineWidth = style.widthPx ?? 1;
  ctx.strokeStyle = style.color;
  ctx.stroke();
}

function ring(style: PingStyle, fallback: string) {
  checkStroke(style);
  const { pulses = 1, radiusPx: [from, to] = [4, 18] } = style;
  if (!(pulses > 0 && Number.isFinite(pulses)) || ![from, to].every(r => Number.isFinite(r) && r >= 0)) {
    throw new RangeError('pulses must be positive and radiusPx nonnegative, all finite');
  }
  return (ctx: CanvasRenderingContext2D, map: Minimap, at: Point, startMs: number, progress: number,
    color = style.color ?? fallback) => {
    const phase = (progress * pulses) % 1;
    ctx.save();
    try {
      if (style.draw) return style.draw(ctx, { at, startMs, color, progress, phase }, map);
      ctx.globalAlpha = 1 - phase;
      ctx.beginPath();
      ctx.arc(at.x, at.y, from + phase * (to - from), 0, 2 * Math.PI);
      stroke(ctx, { color, widthPx: style.widthPx, outline: style.outline });
    } finally { ctx.restore(); }
  };
}

export function minimapAlerts(options: MinimapAlertOptions) {
  const { durationMs = 3000, spacingPx = 20 } = options;
  let combat = new CombatPings(durationMs, spacingPx);
  const signals: { at: Point; startMs: number; color?: string }[] = [];
  const hitRing = ring(options.hitStyle ?? {}, '#ff493b');
  const signalRing = ring(options.signalStyle ?? {}, '#fff');

  function update(map: Minimap, events: MinimapAlerts, visible: (p: Point) => boolean, ctx?: CanvasRenderingContext2D) {
    const { nowMs, observer, hits } = events;
    const shown = combat.update(map, nowMs, observer, hits ?? [], visible);
    for (const { at, color } of events.signals ?? []) {
      signals.push({ at: { x: at.x, y: at.y }, startMs: nowMs, color });
    }
    for (let i = signals.length - 1; i >= 0; i--) {
      const { at, startMs, color } = signals[i];
      const progress = (nowMs - startMs) / durationMs;
      if (progress >= 1) signals.splice(i, 1);
      else if (ctx && visible(at)) signalRing(ctx, map, map.project(at), startMs, progress, color);
    }
    if (ctx) for (const { at, startMs } of shown) hitRing(ctx, map, at, startMs, (nowMs - startMs) / durationMs);
  }

  return { update, clear() {
    signals.length = 0;
    combat = new CombatPings(durationMs, spacingPx);
  } };
}

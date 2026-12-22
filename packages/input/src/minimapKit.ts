import { CombatPings, Minimap, fogLayer } from './minimap.js';
import type { Point } from './point.js';

export interface MinimapOptions {
  worldWidth: number;
  worldHeight: number;
  /** Long press in milliseconds, default 500. */
  holdMs?: number;
  /** Maximum movement before a hold, in screen CSS pixels. Default 10. */
  slopPx?: number;
  /** Default 3000 ms. */
  durationMs?: number;
  /** Merge distance in panel pixels, inclusive. Default 20. */
  spacingPx?: number;
  /** Default follows the window. */
  pixelRatio?: number;
  /** Return false to consume a press without capturing it. Default accepts primary and secondary. */
  accept?(event: PointerEvent): boolean;
  /** Default true. Checked again on hold, move and release. */
  enabled?(): boolean;
  action(action: 'locate' | 'order', world: Point, event: PointerEvent): void;
  /** Called on interrupted input, default no action. */
  cancelled?(): void;
}

export interface MinimapFog {
  columns: number;
  rows: number;
  visible: ArrayLike<number>;
  explored: ArrayLike<number>;
}

export interface MinimapFrame {
  nowMs: number;
  /** Changing observer clears all pings and cancels input. */
  observer: number;
  /** Clockwise world rotation, default zero radians. */
  radians?: number;
  /** Change when switching controls without resizing. */
  layout?: string;
  /** Cached by identity. Replace when terrain changes. */
  terrain?: ImageData;
  fog?: MinimapFog;
  /** World coordinates, already filtered for this observer. */
  markers?: readonly { at: Point; color: string; radiusPx?: number; remembered?: boolean }[];
  routes?: readonly { points: readonly Point[]; color: string; dash?: number[]; offsetPx?: number }[];
  hits?: readonly Point[];
  camera?: readonly Point[];
  /** Draw in panel pixels inside the rotated world clip. Supply only observer-safe information. */
  layers?: Partial<Record<'terrain' | 'fog' | 'markers' | 'routes' | 'pings' | 'camera', MapPainter>>;
}

export type MapPainter = (ctx: CanvasRenderingContext2D, map: Minimap) => void;

function contentBox(canvas: HTMLCanvasElement) {
  const css = canvas.ownerDocument.defaultView?.getComputedStyle?.(canvas);
  const left = css ? parseFloat(css.paddingLeft) : 0;
  const top = css ? parseFloat(css.paddingTop) : 0;
  return {
    left: (canvas.clientLeft || 0) + left,
    top: (canvas.clientTop || 0) + top,
    width: Math.max(0, canvas.clientWidth - left - (css ? parseFloat(css.paddingRight) : 0)),
    height: Math.max(0, canvas.clientHeight - top - (css ? parseFloat(css.paddingBottom) : 0)),
  };
}

function bind(canvas: HTMLCanvasElement, options: MinimapOptions, project: () => Minimap) {
  const doc = canvas.ownerDocument;
  const abort = new AbortController();
  const { signal } = abort;
  const previous = canvas.style.touchAction;
  canvas.style.touchAction = 'none';
  let press: { down: PointerEvent; last: PointerEvent; pan: boolean; timer?: ReturnType<typeof setTimeout> } | undefined;

  function release(): void {
    if (!press) return;
    const { down, timer } = press;
    press = undefined;
    clearTimeout(timer);
    if (canvas.hasPointerCapture(down.pointerId)) canvas.releasePointerCapture(down.pointerId);
  }
  function cancel(): void {
    if (!press) return;
    release();
    options.cancelled?.();
  }
  function enabled(): boolean {
    return !doc.hidden && (options.enabled?.() ?? true);
  }
  function emit(action: 'locate' | 'order', e: PointerEvent): void {
    const rect = canvas.getBoundingClientRect(), map = project();
    const box = contentBox(canvas);
    if (!rect.width || !rect.height || !box.width || !box.height) return;
    const x = (e.clientX - rect.left) * (canvas.offsetWidth || canvas.clientWidth) / rect.width - box.left;
    const y = (e.clientY - rect.top) * (canvas.offsetHeight || canvas.clientHeight) / rect.height - box.top;
    options.action(action, map.toWorld(x * map.width / box.width, y * map.height / box.height), e);
  }
  canvas.addEventListener('contextmenu', e => e.preventDefault(), { signal });
  canvas.addEventListener('pointerdown', e => {
    if (press || e.defaultPrevented || (e.button !== 0 && e.button !== 2) || !enabled() || options.accept?.(e) === false) return;
    canvas.setPointerCapture(e.pointerId);
    press = { down: e, last: e, pan: false };
    if (e.button === 0) press.timer = setTimeout(() => {
      if (!press || press.down !== e) return;
      if (!enabled()) return cancel();
      press.pan = true;
      emit('locate', press.last);
    }, options.holdMs ?? 500);
  }, { signal });
  function handle(e: PointerEvent): void {
    if (!press || press.down.pointerId !== e.pointerId) return;
    const { down, pan } = press;
    const up = e.type === 'pointerup';
    if (!enabled() || e.defaultPrevented || (up && e.button !== down.button) ||
        (!up && down.pointerType === 'mouse' && e.buttons !== (down.button === 2 ? 2 : 1)) ||
        (!pan && Math.hypot(down.clientX - e.clientX, down.clientY - e.clientY) > (options.slopPx ?? 10))) return cancel();
    press.last = e;
    if (up) release();
    if (pan || up) emit(pan || (down.pointerType === 'mouse' && down.button === 0) ? 'locate' : 'order', e);
  }
  canvas.addEventListener('pointermove', handle, { signal });
  canvas.addEventListener('pointerup', handle, { signal });
  for (const type of ['pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(type, e => { if (press?.down.pointerId === e.pointerId) cancel(); }, { signal });
  }
  doc.defaultView?.addEventListener('blur', cancel, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) cancel(); }, { signal });
  return { cancel, dispose() {
    abort.abort();
    canvas.style.touchAction = previous;
    cancel();
  } };
}

function surface(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D {
  const layer = canvas.ownerDocument.createElement('canvas');
  layer.width = width;
  layer.height = height;
  return layer.getContext('2d')!;
}

/** Size the canvas with CSS. Update on each presentation frame, including frames without hits. */
export function mountMinimap(canvas: HTMLCanvasElement, options: MinimapOptions) {
  const { worldWidth: w, worldHeight: h } = options;
  if (![options.holdMs ?? 0, options.slopPx ?? 0].every(v => v >= 0 && Number.isFinite(v))) {
    throw new RangeError('holdMs and slopPx must be finite and nonnegative');
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('minimap requires a 2D canvas');
  const initial = contentBox(canvas);
  let map = new Minimap(w, h, initial.width || 1, initial.height || 1);
  const alerts = () => new CombatPings(options.durationMs ?? 3000, options.spacingPx ?? 20);
  let pings = alerts();
  let observer: number | undefined, layout: string | undefined;
  let base: { data: ImageData; layer: HTMLCanvasElement } | undefined;
  let fog: { ctx: CanvasRenderingContext2D; image: ImageData; mask: Uint8Array<ArrayBuffer> } | undefined;
  let disposed = false;
  const input = bind(canvas, options, () => map);

  function update(frame: MinimapFrame): void {
    if (disposed) return;
    const { width, height } = contentBox(canvas);
    const dpr = options.pixelRatio ?? canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    if (!(dpr > 0 && Number.isFinite(dpr))) throw new RangeError('pixelRatio must be positive and finite');
    if (observer !== frame.observer || layout !== frame.layout || width !== map.width || height !== map.height) input.cancel();
    if (observer !== frame.observer) {
      pings = alerts();
      base = undefined;
    }
    observer = frame.observer;
    layout = frame.layout;
    if (!width || !height) return;
    const radians = frame.radians ?? 0;
    map = new Minimap(w, h, width, height, radians);
    const pw = Math.max(1, Math.round(width * dpr)), ph = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    const c = ctx!;
    c.setTransform(pw / width, 0, 0, ph / height, 0, 0);
    c.clearRect(0, 0, width, height);
    function paint(name: keyof NonNullable<MinimapFrame['layers']>): void {
      const painter = frame.layers?.[name];
      if (!painter) return;
      c.save();
      try { painter(c, map); } finally { c.restore(); }
    }
    function line(points: readonly Point[], color: string, closed = false): void {
      c.beginPath();
      for (const p of map.path(points)) c.lineTo(p.x, p.y);
      if (closed) c.closePath();
      c.strokeStyle = color;
      c.stroke();
    }
    const origin = map.project({ x: 0, y: 0 });
    function image(layer: HTMLCanvasElement): void {
      c.save();
      c.translate(origin.x, origin.y);
      c.rotate(radians);
      c.imageSmoothingEnabled = false;
      c.drawImage(layer, 0, 0, w * map.scale, h * map.scale);
      c.restore();
    }
    c.save();
    try {
      c.beginPath();
      for (const p of map.path([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }])) c.lineTo(p.x, p.y);
      c.closePath();
      c.clip();
      const data = frame.terrain;
      if (data && data !== base?.data) {
        const layer = surface(canvas, data.width, data.height);
        layer.putImageData(data, 0, 0);
        base = { data, layer: layer.canvas };
      }
      if (data && base) image(base.layer);
      paint('terrain');
      const grid = frame.fog;
      if (grid) {
        const { columns, rows } = grid;
        if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0) ||
            columns * rows !== grid.visible.length || grid.explored.length !== grid.visible.length) {
          throw new RangeError('fog requires positive integer dimensions and one value per cell');
        }
        if (!fog || fog.image.width !== columns || fog.image.height !== rows) {
          const layer = surface(canvas, columns, rows);
          fog = { ctx: layer, image: layer.createImageData(columns, rows), mask: new Uint8Array(columns * rows) };
        }
        const mask = fogLayer(grid.visible, grid.explored, fog.mask);
        for (let i = 0; i < mask.length; i++) fog.image.data[i * 4 + 3] = mask[i] === 2 ? 0 : mask[i] ? 112 : 255;
        fog.ctx.putImageData(fog.image, 0, 0);
        image(fog.ctx.canvas);
      }
      paint('fog');
      const visibility = (p: Point): number => {
        if (!grid) return 2;
        if (!(p.x >= 0 && p.x <= w && p.y >= 0 && p.y <= h)) return 0;
        const col = Math.min(grid.columns - 1, Math.floor(p.x / w * grid.columns));
        const row = Math.min(grid.rows - 1, Math.floor(p.y / h * grid.rows));
        return fog!.mask[row * grid.columns + col];
      };
      for (const marker of frame.markers ?? []) {
        const seen = visibility(marker.at);
        if (!seen || (seen === 1 && !marker.remembered)) continue;
        const p = map.project(marker.at);
        c.beginPath();
        c.arc(p.x, p.y, marker.radiusPx ?? 2, 0, 2 * Math.PI);
        c.fillStyle = marker.color;
        c.fill();
      }
      paint('markers');
      c.save();
      for (const route of frame.routes ?? []) {
        c.setLineDash(route.dash ?? []);
        c.lineDashOffset = route.offsetPx ?? 0;
        line(route.points, route.color);
      }
      c.restore();
      paint('routes');
      const shown = pings.update(map, frame.nowMs, observer, frame.hits ?? [], p => visibility(p) === 2);
      c.save();
      for (const ping of shown) {
        const age = (frame.nowMs - ping.startMs) / pings.durationMs;
        c.globalAlpha = 1 - age;
        c.beginPath();
        c.arc(ping.at.x, ping.at.y, 4 + age * 14, 0, 2 * Math.PI);
        c.strokeStyle = '#ff493b';
        c.stroke();
      }
      c.restore();
      paint('pings');
      if (frame.camera) line(frame.camera, '#fff', true);
      paint('camera');
    } finally { c.restore(); }
  }

  return {
    update, cancel: input.cancel,
    get projection() { return map; },
    dispose() {
      if (disposed) return;
      disposed = true;
      input.dispose();
      base = fog = undefined;
      pings = alerts();
      ctx.clearRect(0, 0, map.width, map.height);
    },
  };
}

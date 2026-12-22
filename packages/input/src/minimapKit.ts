import { Minimap } from './minimap.js';
import type { Point } from './point.js';
import { rasterCache, type MinimapFog, type MinimapRasterOptions } from './minimapLayers.js';
import { checkStroke, minimapAlerts, stroke, type MinimapAlertOptions, type MinimapAlerts,
  type MinimapStroke } from './minimapAlerts.js';

export type { FogColor, MinimapFog, MinimapRasterOptions } from './minimapLayers.js';
export type { MinimapAlertOptions, MinimapAlerts, MinimapStroke, PingAnimation, PingStyle } from './minimapAlerts.js';

export interface MinimapOptions extends MinimapRasterOptions, MinimapAlertOptions {
  /** Default white, one panel pixel with miter joins. */
  cameraStyle?: MinimapStroke & { join?: CanvasLineJoin };
  /** Set to accept input before the first frame. By default the first observer cancels pending presses. */
  initialObserver?: number;
  worldWidth: number;
  worldHeight: number;
  /** Long press in milliseconds, default 500. */
  holdMs?: number;
  /** Maximum movement before a hold, in screen CSS pixels. Default 10. */
  slopPx?: number;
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

export interface MinimapFrame extends MinimapAlerts {
  /** Optional game visibility for pings in place of grid lookup, e.g. partial edge cells. */
  pingVisible?(at: Point): boolean;
  /** Clockwise world rotation, default zero radians. */
  radians?: number;
  /** Change when switching controls without resizing. */
  layout?: string;
  /** Cached by identity. Replace when terrain changes. */
  terrain?: ImageData;
  /** Change to re-upload edited pixels in the same ImageData. Default identity only. */
  terrainRevision?: number;
  fog?: MinimapFog;
  /** World coordinates, already filtered for this observer. */
  markers?: readonly { at: Point; color: string; radiusPx?: number; remembered?: boolean }[];
  routes?: readonly { points: readonly Point[]; color: string; dash?: number[]; offsetPx?: number }[];
  camera?: readonly Point[];
  /** Draw in panel pixels. Only the final panel painter runs outside the world clip. */
  layers?: Partial<Record<'terrain' | 'fog' | 'markers' | 'routes' | 'pings' | 'camera' | 'panel', MapPainter>>;
}

export type MapPainter = (ctx: CanvasRenderingContext2D, map: Minimap) => void;

function rotate(ctx: CanvasRenderingContext2D, map: Minimap): void {
  const origin = map.project({ x: 0, y: 0 });
  ctx.translate(origin.x, origin.y);
  ctx.rotate(map.radians);
}

/** Draw from the rotated world origin. Multiply world coordinates by scale, keep strokes in panel pixels. */
export function worldLayer(draw: (ctx: CanvasRenderingContext2D, scale: number) => void): MapPainter {
  return (ctx, map) => {
    rotate(ctx, map);
    draw(ctx, map.scale);
  };
}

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

function bind(canvas: HTMLCanvasElement, options: MinimapOptions, clientToWorld: (x: number, y: number) => Point | null) {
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
    const world = clientToWorld(e.clientX, e.clientY);
    if (world) options.action(action, world, e);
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
  const alerts = minimapAlerts(options);
  const cache = rasterCache(canvas, options);
  const cameraStyle = options.cameraStyle ?? { color: '#fff' };
  checkStroke(cameraStyle);
  let observer = options.initialObserver, layout: string | undefined;
  let disposed = false;
  const input = bind(canvas, options, clientToWorld);

  /** Local content pixels, using the last visible dimensions while collapsed. */
  function localToWorld(x: number, y: number, box = contentBox(canvas)): Point {
    if (!box.width || !box.height) return map.toWorld(x, y);
    return map.toWorld(x * map.width / box.width, y * map.height / box.height);
  }

  /** The last painted image may have been stretched by CSS since update. */
  function clientToWorld(clientX: number, clientY: number): Point | null {
    if (disposed) return null;
    const rect = canvas.getBoundingClientRect(), box = contentBox(canvas);
    if (!rect.width || !rect.height || !box.width || !box.height) return null;
    const x = (clientX - rect.left) * (canvas.offsetWidth || canvas.clientWidth) / rect.width - box.left;
    const y = (clientY - rect.top) * (canvas.offsetHeight || canvas.clientHeight) / rect.height - box.top;
    return localToWorld(x, y, box);
  }

  function observe(next: number, layoutChanged = false): boolean {
    // Cancellation can synchronously enqueue events for the old viewer or tear down the panel.
    if (observer !== next || layoutChanged) input.cancel();
    if (disposed) return false;
    if (observer !== next) {
      alerts.clear();
      cache.clear();
      ctx!.clearRect(0, 0, map.width, map.height);
      observer = next;
    }
    return true;
  }

  /** Record events between paints using visibility at impact and the same clock as update. */
  function notify(events: MinimapAlerts, visible: (at: Point) => boolean): void {
    if (disposed || !observe(events.observer)) return;
    alerts.update(map, events, visible);
  }

  function update(frame: MinimapFrame): void {
    if (disposed) return;
    const { width, height } = contentBox(canvas);
    const dpr = options.pixelRatio ?? canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    if (!(dpr > 0 && Number.isFinite(dpr))) throw new RangeError('pixelRatio must be positive and finite');
    const layoutChanged = layout !== frame.layout || width !== map.width || height !== map.height;
    if (!observe(frame.observer, layoutChanged)) return;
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
    function line(points: readonly Point[], color: string): void {
      c.beginPath();
      for (const p of map.path(points)) c.lineTo(p.x, p.y);
      c.strokeStyle = color;
      c.stroke();
    }
    function image(layer: HTMLCanvasElement, sampling?: 'nearest' | 'smooth'): void {
      c.save();
      rotate(c, map);
      c.imageSmoothingEnabled = sampling === 'smooth';
      c.drawImage(layer, 0, 0, w * map.scale, h * map.scale);
      c.restore();
    }
    c.save();
    try {
      c.beginPath();
      for (const p of map.path([{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }])) c.lineTo(p.x, p.y);
      c.closePath();
      c.clip();
      if (frame.terrain) image(cache.terrain(frame.terrain, frame.terrainRevision), options.terrainSampling);
      paint('terrain');
      const grid = frame.fog;
      const fog = grid && cache.fog(grid);
      if (fog) image(fog.layer, options.fogSampling);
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
      alerts.update(map, frame, frame.pingVisible ?? (p => visibility(p) === 2), c);
      paint('pings');
      const view = frame.camera;
      if (view?.length) {
        c.save();
        rotate(c, map);
        c.beginPath();
        c.moveTo(view[0].x * map.scale, view[0].y * map.scale);
        for (let i = 1; i < view.length; i++) c.lineTo(view[i].x * map.scale, view[i].y * map.scale);
        c.closePath();
        c.lineJoin = cameraStyle.join ?? 'miter';
        stroke(c, cameraStyle);
        c.restore();
      }
      paint('camera');
    } finally { c.restore(); }
    paint('panel');
  }

  return {
    update, notify, clientToWorld,
    localToWorld: (x: number, y: number) => localToWorld(x, y),
    cancel: input.cancel,
    get projection() { return map; },
    dispose() {
      if (disposed) return;
      disposed = true;
      input.dispose();
      cache.clear();
      alerts.clear();
      ctx.clearRect(0, 0, map.width, map.height);
    },
  };
}

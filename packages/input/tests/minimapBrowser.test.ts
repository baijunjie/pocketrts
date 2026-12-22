import { afterEach, expect, it, vi } from 'vitest';
import { mountMinimap, worldLayer, type MinimapOptions } from '../src/minimapKit.js';

function fixture(options: Partial<MinimapOptions> = {}, paint = true) {
  const win = Object.assign(new EventTarget(), { devicePixelRatio: 2 });
  const draw = {
    save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), stroke: vi.fn(), fill: vi.fn(), arc: vi.fn(), clip: vi.fn(),
    translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn(), setLineDash: vi.fn(), putImageData: vi.fn(),
    createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
  };
  const doc = Object.assign(new EventTarget(), { defaultView: win, createElement: () => ({ getContext: () => draw }) });
  const canvas = Object.assign(new EventTarget(), {
    ownerDocument: doc, style: { touchAction: 'auto' }, clientWidth: 240, clientHeight: 200, width: 0, height: 0,
    getContext: () => draw, getBoundingClientRect: () => ({ left: 20, top: 10, width: 120, height: 100 }),
    setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  });
  const action = vi.fn();
  const panel = mountMinimap(canvas as unknown as HTMLCanvasElement, { worldWidth: 80, worldHeight: 60, action, ...options });
  const send = (type: string, pointerType = 'touch', button = 0, clientX = 90, pointerId = 1, buttons = 1) =>
    canvas.dispatchEvent(Object.assign(new Event(type), { pointerType, pointerId, button, clientX, clientY: 35, buttons }));
  const frame = { nowMs: 0, observer: 0, radians: Math.PI / 2 };
  if (paint) panel.update(frame);
  return { panel, frame, canvas, win, send, action, draw };
}
afterEach(() => { vi.useRealTimers(); });

it('sizes and picks the content box inside scaled borders and padding', () => {
  const { win, canvas, panel, frame, send, action } = fixture();
  Object.assign(win, { getComputedStyle: () => ({
    paddingLeft: '12px', paddingTop: '4px', paddingRight: '8px', paddingBottom: '16px',
  }) });
  Object.assign(canvas, {
    clientWidth: 260, clientHeight: 220, clientLeft: 8, clientTop: 6, offsetWidth: 280, offsetHeight: 240,
    getBoundingClientRect: () => ({ left: 10, top: 5, width: 140, height: 120 }),
  });
  panel.update(frame);
  expect([canvas.width, canvas.height]).toEqual([480, 400]);
  send('pointerdown');
  send('pointerup');
  expect(panel.clientToWorld(90, 35)).toEqual(action.mock.calls[0][1]);
  expect(action.mock.calls[0][1].x).toBeCloseTo(15);
  expect(action.mock.calls[0][1].y).toBeCloseTo(20);
  panel.dispose();
});

it('never borrows visibility from an adjacent row outside the world', () => {
  const { panel, frame, draw } = fixture();
  const at = { x: -0.5, y: 40 };
  panel.update({ ...frame, hits: [at], markers: [{ at, color: 'red' }],
    fog: { columns: 2, rows: 2, visible: [0, 1, 0, 0], explored: [0, 1, 0, 0] } });
  expect(draw.arc).not.toHaveBeenCalled();
  panel.dispose();
});

it('inverts scaled rotated coordinates and consumes each tap exactly once', () => {
  const { send, canvas, action, panel } = fixture();
  expect([canvas.width, canvas.height]).toEqual([480, 400]);
  for (const [pointer, button] of [['mouse', 0], ['mouse', 2], ['touch', 0]] as const) {
    send('pointerdown', pointer, button);
    send('pointerup', pointer, button);
    send('pointerup', pointer, button);
  }
  expect(action.mock.calls.map(c => c[0])).toEqual(['locate', 'order', 'order']);
  expect(action.mock.calls[0][1].x).toBeCloseTo(15);
  expect(action.mock.calls[0][1].y).toBeCloseTo(20);
  panel.dispose();
  expect(canvas.style.touchAction).toBe('auto');
});

it('tracks the holding pointer only and cancels before crossing into a pan or issuing a duplicate order', () => {
  vi.useFakeTimers();
  const { send, panel, action, win, frame } = fixture({ accept: e => e.pointerType !== 'mouse' || e.button === 2 });
  for (const interrupt of [
    () => send('pointermove', 'touch', 0, 101), () => send('lostpointercapture'), () => send('pointercancel'),
    () => win.dispatchEvent(new Event('blur')), () => panel.update({ ...frame, layout: 'compact' }), panel.cancel,
  ]) {
    send('pointerdown');
    interrupt();
    vi.advanceTimersByTime(501);
    send('pointerup');
  }
  send('pointerdown', 'mouse');
  send('pointerup', 'mouse');
  send('pointerdown', 'mouse', 2);
  send('pointermove', 'mouse', 2, 90, 1, 3);
  send('pointerup', 'mouse', 2);
  send('pointerdown');
  vi.advanceTimersByTime(499);
  expect(action).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  send('pointermove', 'touch', 0, 130, 2);
  send('pointermove', 'touch', 0, 130);
  send('pointerup', 'touch', 0, 130);
  expect(action.mock.calls.map(c => c[0])).toEqual(['locate', 'locate', 'locate']);
  send('pointerdown');
  panel.dispose();
  send('pointerdown');
  vi.advanceTimersByTime(501);
  send('pointerup');
  expect(action).toHaveBeenCalledTimes(3);
  expect(vi.getTimerCount()).toBe(0);
});

it('caches terrain, clips overlays, hides unseen and live hidden markers and expires merged alerts', () => {
  const { panel, frame, draw } = fixture();
  const terrain = draw.createImageData(2, 1) as ImageData;
  const at = { x: 10, y: 20 };
  const fog = { columns: 2, rows: 1, visible: [1, 0], explored: [1, 1] };
  const other = { x: 65, y: 20 };
  const layers: string[] = [];
  panel.update({ ...frame, terrain, fog, hits: [at, { ...at, x: 20 }, { ...at, x: 20.1 }, other],
    markers: [{ at: other, color: 'red' }, { at: other, color: 'gray', remembered: true }],
    layers: { terrain: () => layers.push('base'), routes: () => layers.push('line'), camera: () => layers.push('view') },
    routes: [{ points: [at, other], color: 'orange' }], camera: [at, other, { x: 50, y: 30 }] });
  expect(layers).toEqual(['base', 'line', 'view']);
  expect(draw.clip).toHaveBeenCalled();
  expect(draw.fill).toHaveBeenCalledOnce();
  expect(draw.arc).toHaveBeenCalledTimes(3);
  draw.arc.mockClear();
  panel.update({ ...frame, terrain, nowMs: 2999, hits: [at] });
  expect(draw.putImageData).toHaveBeenCalledTimes(2);
  expect(draw.arc).toHaveBeenCalledTimes(2);
  draw.arc.mockClear();
  panel.update({ ...frame, nowMs: 3000 });
  expect(draw.arc).not.toHaveBeenCalled();
  panel.update({ ...frame, nowMs: 3100, hits: [at] });
  panel.update({ ...frame, nowMs: 3150, observer: 2 });
  panel.update({ ...frame, nowMs: 3200 });
  expect(draw.arc).toHaveBeenCalledOnce();
  panel.dispose();
});

it('shares the stretched last frame between drops and pointers before the next paint', () => {
  const { panel, canvas, frame, send, action } = fixture({ worldWidth: 100, worldHeight: 100 });
  canvas.clientWidth = canvas.clientHeight = 220;
  panel.update({ ...frame, radians: Math.PI / 4 });
  canvas.clientWidth = canvas.clientHeight = 150;
  // Half scale. The touch lands at (37.5, 75) in the resized content box.
  canvas.getBoundingClientRect = () => ({ left: 71.25, top: -2.5, width: 75, height: 75 });
  expect(panel.clientToWorld(108.75, 35)).toEqual({ x: 50, y: 50 });
  const drop = panel.clientToWorld(90, 35);
  expect(drop).toEqual({ x: expect.closeTo(25), y: expect.closeTo(75) });
  expect(panel.localToWorld(37.5, 75)).toEqual(drop);
  send('pointerdown');
  send('pointerup');
  expect(action.mock.calls[0][1]).toEqual(drop);
  canvas.clientHeight = 0;
  panel.update(frame);
  expect(panel.clientToWorld(90, 35)).toBeNull();
  expect(panel.localToWorld(55, 110)).toEqual(drop);
  panel.dispose();
  canvas.clientWidth = canvas.clientHeight = 150;
  expect(panel.clientToWorld(90, 35)).toBeNull();
});

it('keeps a pre-paint press only for the known initial observer', () => {
  for (const initialObserver of [undefined, 0, 1]) {
    const { send, panel, frame, action } = fixture({ initialObserver }, false);
    send('pointerdown');
    panel.update(frame);
    send('pointerup');
    expect(action).toHaveBeenCalledTimes(initialObserver === frame.observer ? 1 : 0);
    panel.dispose();
  }
});

it('samples layers independently and uploads only changed terrain and fog pixels', () => {
  const { panel, frame, draw } = fixture({
    terrainSampling: 'smooth', unseen: [12, 14, 16, 250], explored: [3, 6, 9, 80],
  });
  const terrain = draw.createImageData(3, 1) as ImageData;
  const fog = { columns: 3, rows: 1, visible: [0, 0, 1], explored: [0, 1, 0] };
  const sampling: boolean[] = [];
  draw.drawImage.mockImplementation(function(this: CanvasRenderingContext2D) {
    sampling.push(this.imageSmoothingEnabled);
  });
  panel.update({ ...frame, terrain, fog });
  expect(sampling).toEqual([true, false]);
  const image = draw.putImageData.mock.calls[1][0];
  expect([...image.data]).toEqual([12, 14, 16, 250, 3, 6, 9, 80, 0, 0, 0, 0]);
  panel.update({ ...frame, radians: 0, terrain, fog });
  expect(draw.putImageData).toHaveBeenCalledTimes(2);
  fog.visible[1] = 1;
  panel.update({ ...frame, terrain, fog, terrainRevision: 1 });
  expect(draw.putImageData).toHaveBeenCalledTimes(4);
  expect(draw.putImageData.mock.calls[2][0]).toBe(terrain);
  expect(draw.putImageData.mock.calls[3][0]).toBe(image);
  expect(image.data[7]).toBe(0);
  panel.dispose();
});

it('skips unchanged revisions and invalidates fog and both alert kinds even on a collapsed observer switch', () => {
  const { panel, frame, canvas, draw, send, action } = fixture();
  const read = vi.fn(() => 1);
  const fog = { columns: 1, rows: 1, revision: 3, visible: { length: 1, get 0() { return read(); } }, explored: [0] };
  const at = { x: 40, y: 30 };
  const markers = [{ at, color: 'blue' }];
  panel.update({ ...frame, fog, hits: [at], signals: [{ at }], markers });
  expect(draw.arc).toHaveBeenCalledTimes(3);
  draw.arc.mockClear();
  read.mockReturnValue(0);
  panel.update({ ...frame, fog, markers });
  expect(read).toHaveBeenCalledOnce();
  expect(draw.arc).toHaveBeenCalledTimes(3);
  draw.arc.mockClear();
  send('pointerdown');
  canvas.clientWidth = 0;
  draw.clearRect.mockClear();
  panel.update({ ...frame, observer: 1 });
  expect(draw.clearRect).toHaveBeenCalled();
  send('pointerup');
  expect(action).not.toHaveBeenCalled();
  canvas.clientWidth = 240;
  panel.update({ ...frame, observer: 1, fog, markers });
  expect(read).toHaveBeenCalledTimes(2);
  expect(draw.putImageData.mock.calls.at(-1)![0].data[3]).toBe(255);
  expect(draw.arc).not.toHaveBeenCalled();
  read.mockReturnValue(1);
  panel.update({ ...frame, observer: 1, fog: { ...fog, revision: 4 }, markers });
  expect(draw.arc).toHaveBeenCalledOnce();
  panel.update({ ...frame, fog });
  expect(draw.arc).toHaveBeenCalledOnce();
  panel.dispose();
});

it('keeps the first impact time through three pulses and discards hits hidden at admission', () => {
  const drawHit = vi.fn();
  const { panel, frame, draw } = fixture({ hitStyle: { pulses: 3, draw: drawHit } });
  const at = { x: 10, y: 20 };
  panel.notify({ ...frame, hits: [at, { x: 60, y: 20 }] }, p => p.x < 50);
  at.x = 60;
  panel.update({ ...frame, pingVisible: () => false });
  expect(drawHit).not.toHaveBeenCalled();
  for (const nowMs of [0, 750, 1000, 1750, 2000, 2750, 2999]) {
    // Ten world units at this scale is exactly the inclusive 20 px boundary.
    panel.update({ ...frame, nowMs, hits: [{ x: 20, y: 20 }] });
    expect(drawHit.mock.calls.at(-1)![1]).toEqual({
      at: panel.projection.project({ x: 10, y: 20 }), startMs: 0, color: '#ff493b',
      phase: expect.closeTo((nowMs % 1000) / 1000), progress: expect.closeTo(nowMs / 3000),
    });
  }
  panel.update({ ...frame, nowMs: 3000 });
  expect(drawHit).toHaveBeenCalledTimes(7);
  expect(draw.arc).not.toHaveBeenCalled();
  panel.dispose();
});

it('draws independent signals under outlined hits and allows custom layers on both sides of the world clip', () => {
  const { panel, frame, draw } = fixture({
    signalStyle: { pulses: 4.5, radiusPx: [4, 16], widthPx: 2 },
    hitStyle: { color: 'orange', pulses: 3, radiusPx: [5, 20], widthPx: 3, outline: { color: 'black', widthPx: 5 } },
    cameraStyle: { color: 'lime', widthPx: 2, outline: { color: 'navy', widthPx: 4 } },
  });
  const at = { x: 40, y: 30 };
  panel.notify({ ...frame, signals: [{ at, color: 'cyan' }, { at }], hits: [at] }, () => true);
  const strokes: unknown[] = [];
  draw.stroke.mockImplementation(function(this: CanvasRenderingContext2D) {
    strokes.push([this.strokeStyle, this.lineWidth]);
  });
  const events: string[] = [];
  panel.update({ ...frame, nowMs: 500, camera: [at, { x: 70, y: 10 }, { x: 70, y: 50 }], layers: {
    terrain: worldLayer((_, scale) => {
      expect(scale).toBe(2);
      expect(draw.rotate).toHaveBeenLastCalledWith(frame.radians);
      events.push('terrain');
    }),
    camera: () => events.push('camera'),
    panel: () => events.push('panel'),
  } });
  expect(events).toEqual(['terrain', 'camera', 'panel']);
  expect(draw.arc.mock.calls.map(args => args[2])).toEqual([13, 13, 12.5]);
  expect(strokes).toEqual([['#fff', 2], ['cyan', 2], ['black', 5], ['orange', 3], ['navy', 4], ['lime', 2]]);
  panel.update({ ...frame, nowMs: 3000 });
  expect(draw.arc).toHaveBeenCalledTimes(3);
  panel.dispose();
});

it('rejects invalid colors and animation geometry before installing input handlers', () => {
  expect(() => fixture({ explored: [0, 0, 0, 256] })).toThrow(RangeError);
  expect(() => fixture({ hitStyle: { pulses: 0 } })).toThrow(RangeError);
  expect(() => fixture({ signalStyle: { radiusPx: [5, -1] } })).toThrow(RangeError);
  expect(() => fixture({ cameraStyle: { color: 'red', widthPx: NaN } })).toThrow(RangeError);
});

it('isolates observer changes from notifications and disposal inside the cancellation callback', () => {
  const cancelled = vi.fn();
  const { panel, send, frame, draw } = fixture({ cancelled });
  cancelled.mockImplementationOnce(() => {
    panel.notify({ ...frame, signals: [{ at: { x: 15, y: 10 } }] }, () => true);
  });
  send('pointerdown');
  panel.update({ ...frame, observer: 1 });
  expect(cancelled).toHaveBeenCalledOnce();
  expect(draw.arc).not.toHaveBeenCalled();
  cancelled.mockImplementationOnce(panel.dispose);
  send('pointerdown');
  panel.update({ ...frame, hits: [{ x: 15, y: 10 }] });
  expect(cancelled).toHaveBeenCalledTimes(2);
  expect(draw.arc).not.toHaveBeenCalled();
});

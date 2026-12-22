import { afterEach, expect, it, vi } from 'vitest';
import { mountMinimap, type MinimapOptions } from '../src/minimapKit.js';

function fixture(options: Partial<MinimapOptions> = {}) {
  const win = Object.assign(new EventTarget(), { devicePixelRatio: 2 });
  const draw = {
    save: vi.fn(), restore: vi.fn(), clearRect: vi.fn(), setTransform: vi.fn(), lineTo: vi.fn(),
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
  panel.update(frame);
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

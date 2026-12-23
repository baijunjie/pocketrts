import { afterEach, expect, it, vi } from 'vitest';
import { BattlefieldInput, type BattlefieldIntent } from '@pocketrts/input/battlefield/core';
import { mountBattlefield, type BattlefieldKitOptions } from '@pocketrts/input/battlefield/kit';

const from = { x: 60, y: 40 }, to = { x: 10, y: 15 };
function controls() {
  const camera = { grab: vi.fn(), pinchStart: vi.fn(), pinch: vi.fn(), pinchEnd: vi.fn() };
  const intents: BattlefieldIntent[] = [];
  const intent = (action: BattlefieldIntent) => intents.push(action);
  return { camera, intents, intent, input: new BattlefieldInput({ camera, intent }) };
}

it('commits taps, modified reverse boxes and secondary orders once, with the release position', () => {
  const { input, intents } = controls();
  input.down(1, from);
  input.up(1, { ...from, x: 65 });
  input.down(1, from, { extend: true });
  input.move(1, { x: 30, y: 20 });
  expect(input.box).toEqual({ from, to: { x: 30, y: 20 }, extend: true });
  expect(intents).toHaveLength(1);
  input.up(1, to);
  input.up(1, to);
  expect(input.box).toBeNull();
  input.down(2, from, { mode: 'order' });
  input.up(2, to);
  input.down(2, to, { mode: 'order' });
  input.up(2, to);
  expect(intents).toEqual([
    { kind: 'tap', at: { x: 65, y: 40 }, extend: false },
    { kind: 'box', from, to, extend: true },
    { kind: 'order', at: to },
  ]);
});

it('keeps panning past the hold deadline, but arms a stationary touch without issuing a tap', () => {
  const { input, camera, intents } = controls();
  const touch = { mode: 'touch' } as const;
  input.down(1, from, touch);
  input.move(1, to);
  input.hold(1);
  input.up(1, { x: 5, y: 10 });
  expect(camera.grab.mock.calls).toEqual([[60, 40, 10, 15], [10, 15, 5, 10]]);
  input.down(1, from, touch);
  input.hold(1);
  expect(input.box).toEqual({ from, to: from, extend: false });
  input.up(1, from);
  expect(intents).toEqual([]);
  expect(input.box).toBeNull();
  input.down(1, from, touch);
  input.hold(1);
  input.up(1, to);
  expect(intents).toEqual([{ kind: 'box', from, to, extend: false }]);
});

it('drops a box for a pinch and ignores the remaining finger until a fresh press', () => {
  const { input, camera, intents } = controls();
  input.down(1, from);
  input.move(1, to);
  expect(input.box).toBeTruthy();
  input.down(2, { x: 20, y: 15 });
  expect(input.box).toBeNull();
  input.move(2, { x: 30, y: 15 });
  expect(camera.pinchStart).toHaveBeenCalledOnce();
  expect(camera.pinch).toHaveBeenCalledWith(expect.objectContaining({ scale: 2 }));
  input.up(2, { x: 30, y: 15 });
  expect(camera.pinchEnd).toHaveBeenCalledOnce();
  input.hold(1);
  input.up(1, from);
  expect(intents).toEqual([]);
  input.down(1, from);
  input.move(1, to);
  input.down(1, to);
  expect(input.box).toBeNull();
  input.up(1, to);
  expect(intents).toEqual([{ kind: 'tap', at: to, extend: false }]);
});

function fixture() {
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { defaultView: win, hidden: false });
  const captures = new Set<number>();
  const surface = Object.assign(new EventTarget(), {
    ownerDocument: doc, style: { touchAction: 'pan-y' }, focus() {},
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    setPointerCapture: (id: number) => captures.add(id), hasPointerCapture: (id: number) => captures.has(id),
    releasePointerCapture: (id: number) => captures.delete(id),
  });
  const view = surface as unknown as HTMLElement;
  const send = (type: string, props: Partial<PointerEvent> = {}) => surface.dispatchEvent(Object.assign(
    new Event(type, { cancelable: true }),
    { pointerId: 1, pointerType: 'touch', button: 0, buttons: 1, clientX: 70, clientY: 60 }, props));
  const key = (key: string) => surface.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key }));
  return { view, doc, win, captures, send, key };
}

afterEach(() => { vi.useRealTimers(); });

it('reads prototype options and keeps a one-argument intent usable in Core', () => {
  const { view, send } = fixture();
  const { intent, camera, intents } = controls();
  const options: BattlefieldKitOptions = new class {
    get camera() { return camera; }
    get tapSlop() { return 2; }
    intent = intent;
  }();
  const core = new BattlefieldInput(options);
  core.down(1, from);
  core.up(1, from);
  const field = mountBattlefield(view, options);
  send('pointerdown', { pointerType: 'mouse' });
  send('pointerup', { pointerType: 'mouse', clientX: 73 });
  expect(intents.map(i => i.kind)).toEqual(['tap', 'box']);
  send('pointerdown', { button: 1 });
  send('pointerup', { button: 1, clientX: 73 });
  expect(camera.grab).toHaveBeenCalledWith(60, 40, 63, 40);
  field.dispose();
});

it('gives touch holds to the first finger only and releases every capture on interruption', () => {
  vi.useFakeTimers();
  const { view, doc, win, captures, send, key } = fixture();
  const { camera, intent, intents } = controls();
  const field = mountBattlefield(view, { camera, intent });
  for (const interrupt of [
    () => send('pointercancel'), () => send('lostpointercapture'), () => key('Escape'),
    () => win.dispatchEvent(new Event('blur')), () => send('blur'), field.cancel,
    () => { doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange')); doc.hidden = false; },
  ]) {
    send('pointerdown');
    vi.advanceTimersByTime(399);
    expect(field.box).toBeNull();
    vi.advanceTimersByTime(1);
    expect(field.box?.from).toEqual(from);
    interrupt();
    expect(field.active).toBe(false);
    expect(field.box).toBeNull();
    expect(captures.size).toBe(0);
    send('pointerup');
  }
  send('pointerdown');
  send('pointerdown', { pointerId: 2 });
  vi.advanceTimersByTime(401);
  expect(field.pinching).toBe(true);
  expect(field.box).toBeNull();
  send('pointercancel', { pointerId: 2 });
  expect(captures.size).toBe(0);
  expect(camera.pinchEnd).toHaveBeenCalledOnce();
  send('pointerdown');
  send('pointerup');
  expect(intents).toEqual([{ kind: 'tap', at: from, extend: false }]);
  field.dispose();
});

it('scopes Space, Shift and capture to a mount and skips missed buttons and stale timers', () => {
  vi.useFakeTimers();
  const { view, send, captures, key } = fixture();
  const { camera, intent, intents } = controls();
  const mouse = { pointerType: 'mouse' };
  for (let i = 0; i < 3; i++) {
    const field = mountBattlefield(view, { camera, intent });
    expect(key(' ')).toBe(false);
    send('pointerdown', mouse);
    send('pointerup', { ...mouse, clientX: 20 });
    send('blur');
    send('pointerdown', mouse);
    send('pointermove', { ...mouse, buttons: 0 });
    send('pointerup', mouse);
    send('pointerdown', { ...mouse, shiftKey: true });
    send('pointerup', mouse);
    send('pointerdown');
    field.dispose();
    field.dispose();
    expect(view.style.touchAction).toBe('pan-y');
    expect(captures.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(key(' ')).toBe(true);
    send('pointerdown', mouse);
    send('pointerup', mouse);
  }
  expect(camera.grab).toHaveBeenCalledTimes(3);
  expect(intents).toEqual(Array(3).fill({ kind: 'tap', at: from, extend: true }));
});

it('uses scaled screen units for the release and rejects invalid settings before binding', () => {
  const { view, send } = fixture();
  const { intent, intents } = controls();
  for (const options of [{ holdMs: -1 }, { minPinchSpan: 0 }, { tapSlop: NaN }]) {
    expect(() => mountBattlefield(view, { intent, ...options })).toThrow(RangeError);
  }
  expect(view.style.touchAction).toBe('pan-y');
  const field = mountBattlefield(view, { intent, extend: () => true, toScreen: (x, y) => ({ x: 2 * x, y: 2 * y }) });
  const mouse = { pointerType: 'mouse' };
  send('pointerdown', mouse);
  send('pointermove', { ...mouse, clientX: 55 });
  send('pointerup', { ...mouse, clientX: 20, clientY: 10 });
  expect(intents).toEqual([{ kind: 'box', from: { x: 140, y: 120 }, to: { x: 40, y: 20 }, extend: true }]);
  field.dispose();
});

it('keeps the default mapping for primary, secondary, middle, pen and unheld touch', () => {
  const { view, send } = fixture();
  const { camera, intents, intent } = controls();
  const field = mountBattlefield(view, { camera, intent });
  for (const [pointerType, button, buttons] of [
    ['mouse', 0, 1], ['pen', 0, 1], ['mouse', 2, 2], ['mouse', 1, 4], ['touch', 0, 1],
  ] as const) {
    const p = { pointerType, button, buttons };
    send('pointerdown', p);
    send('pointerup', { ...p, clientX: 73, buttons: 0 });
    send('pointerdown', p);
    send('pointermove', { ...p, clientX: 20, clientY: 35 });
    send('pointerup', { ...p, clientX: 20, clientY: 35, buttons: 0 });
  }
  const tap = { kind: 'tap', at: { x: 63, y: 40 }, extend: false };
  const box = { kind: 'box', from, to, extend: false };
  expect(intents).toEqual([tap, box, tap, box, { kind: 'order', at: tap.at }, tap]);
  expect(camera.grab.mock.calls).toEqual([[60, 40, 10, 15], [60, 40, 10, 15]]);
  field.dispose();
});

it('composes immediate boxes, tap-only presses and application shortcuts without scheduling a hold', () => {
  vi.useFakeTimers();
  const { view, send, key, captures } = fixture();
  const { camera, intents, intent } = controls();
  const preview = vi.fn();
  let tapOnly = false;
  const field = mountBattlefield(view, {
    camera, intent, keyboard: false, extendAt: 'release',
    press: (e, _at, defaults) => e.button === 1 ? null : {
      ...defaults, drag: tapOnly ? 'none' : 'box', tapSlop: 4, preview,
    },
  });
  expect(key(' ')).toBe(true);
  expect(send('pointerdown', { button: 1, pointerType: 'mouse' })).toBe(true);
  expect(captures.size).toBe(0);
  for (const pointerType of ['touch', 'pen']) {
    send('pointerdown', { pointerType, shiftKey: true });
    expect(field.hasPointer(pointerType)).toBe(true);
    expect(key('Escape')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    send('pointermove', { pointerType, clientX: 74 });
    expect(field.box).toBeNull();
    send('pointermove', { pointerType, clientX: 75 });
    expect(preview).toHaveBeenLastCalledWith({ from, to: { x: 65, y: 40 }, extend: true });
    send('pointerup', { pointerType, clientX: 75, shiftKey: false });
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(field.hasPointer(pointerType)).toBe(false);
  }
  tapOnly = true;
  send('pointerdown');
  send('pointermove', { clientX: 75 });
  send('pointerup');
  send('pointerdown');
  send('pointerup', { shiftKey: true });
  expect(intents).toEqual([
    ...Array(2).fill({ kind: 'box', from, to: { x: 65, y: 40 }, extend: false }),
    { kind: 'tap', at: from, extend: true },
  ]);
  expect(camera.grab).not.toHaveBeenCalled();
  field.dispose();
});

it('anchors a secondary order or custom drag at the scaled press and commits the final point once', () => {
  const { view, send } = fixture();
  const preview = vi.fn(), commit = vi.fn(), intent = vi.fn();
  const field = mountBattlefield(view, {
    intent, toScreen: (x, y) => ({ x: (x - 10) * 2, y: (y - 20) * 2 }),
    press: (e, at, defaults) => e.button === 2 ? {
      ...defaults, tapAt: 'press', tapSlop: 12,
      drag: { preview, commit: drag => commit(at, drag) },
    } : defaults,
  });
  const mouse = { pointerType: 'mouse', button: 2, buttons: 2 };
  const start = { x: 120, y: 80 };
  send('pointerdown', mouse);
  send('pointerup', { ...mouse, clientX: 76, ctrlKey: true, buttons: 0 });
  expect(intent).toHaveBeenCalledWith({ kind: 'order', at: start }, expect.objectContaining({ ctrlKey: true }));
  send('pointerdown', mouse);
  send('pointermove', { ...mouse, clientX: 77 });
  expect(preview).toHaveBeenLastCalledWith({ from: start, to: { x: 134, y: 80 } });
  expect(field.box).toBeNull();
  expect(commit).not.toHaveBeenCalled();
  send('pointerup', { ...mouse, clientX: 45, buttons: 0 });
  send('pointerup', mouse);
  expect(preview).toHaveBeenLastCalledWith(null);
  expect(commit.mock.calls).toEqual([[start, { from: start, to: { x: 70, y: 80 } }]]);
  send('pointerdown', { pointerType: 'mouse' });
  send('pointerup', { pointerType: 'mouse', clientX: 76 });
  expect(intent).toHaveBeenCalledTimes(2);
  expect(intent.mock.calls[1][0].kind).toBe('box');
  field.dispose();
});

it('removes custom previews on chords, pinch, missed ups, focus loss and disposal without committing', () => {
  const { view, send, win, captures } = fixture();
  const preview = vi.fn(), commit = vi.fn(), intent = vi.fn(), cancelled = vi.fn();
  const { camera } = controls();
  const field = mountBattlefield(view, {
    camera, intent, cancelled, press: () => ({ drag: { preview, commit } }),
  });
  const mouse = { pointerType: 'mouse', button: 2, buttons: 2 };
  for (const stop of [
    () => send('pointermove', { ...mouse, buttons: 3 }),
    () => send('pointerup', { ...mouse, button: 0 }),
    () => send('lostpointercapture', mouse),
    () => win.dispatchEvent(new Event('blur')),
    () => { send('pointerdown', mouse); field.cancel(); },
    () => {
      send('pointerdown', { pointerId: 2 });
      expect(field.pinching).toBe(true);
      send('pointerup', { pointerId: 2 });
    },
    field.dispose,
  ]) {
    send('pointerdown', mouse);
    send('pointermove', { ...mouse, clientX: 20, clientY: 35 });
    expect(preview).toHaveBeenLastCalledWith({ from, to });
    cancelled.mockClear();
    stop();
    expect(preview).toHaveBeenLastCalledWith(null);
    expect(cancelled).toHaveBeenCalled();
    send('pointerup', mouse);
    expect(captures.size).toBe(0);
  }
  expect(camera.pinchStart).toHaveBeenCalledOnce();
  expect(camera.pinchEnd).toHaveBeenCalledOnce();
  expect(commit).not.toHaveBeenCalled();
  expect(intent).not.toHaveBeenCalled();
});

it('validates per-press slop before replacing an active gesture', () => {
  const { input, intents } = controls();
  input.down(1, from);
  for (const tapSlop of [-1, Infinity, NaN]) {
    expect(() => input.down(1, to, { tapSlop })).toThrow(RangeError);
  }
  input.up(1, from);
  expect(intents).toEqual([{ kind: 'tap', at: from, extend: false }]);
});

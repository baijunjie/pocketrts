import { describe, expect, it } from 'vitest';
import { attachCamera, type BrowserCameraOptions } from '../src/browser.js';
import { CameraController } from '../src/index.js';
import { topDown } from './rigs.js';

/** An event with the given fields, dispatched on `target`; returns whether its default was prevented. */
function fire(target: EventTarget, type: string, fields: Record<string, unknown> = {}): boolean {
  const e = new Event(type, { cancelable: true, bubbles: true });
  Object.assign(e, fields);
  target.dispatchEvent(e);
  return e.defaultPrevented;
}

/** An event targeting `target` that reaches the window (which these fakes do not bubble to by themselves). */
function fireOn(win: EventTarget, target: unknown, type: string, fields: Record<string, unknown> = {}): boolean {
  const e = new Event(type, { cancelable: true });
  Object.assign(e, fields);
  Object.defineProperty(e, 'target', { value: target });
  win.dispatchEvent(e);
  return e.defaultPrevented;
}

/** A view element at client position (100, 50) and a window, wired to a controller. */
function setup(rotate = true, cssWidth = 800, cssHeight = 600, extra: Partial<BrowserCameraOptions> = {}) {
  const win = new EventTarget();
  const el = Object.assign(new EventTarget(), {
    getBoundingClientRect: () => ({ left: 100, top: 50, width: cssWidth, height: cssHeight }),
    captured: [] as number[],
    setPointerCapture(id: number) {
      this.captured.push(id);
    },
  });
  const rig = topDown({ yaw: rotate ? 0 : undefined });
  const cam = new CameraController(rig, { rotate, tilt: rotate, panSpeed: 100 });
  let t = 0;
  const detach = attachCamera(el, cam, { window: win, now: () => t, ...extra });
  return { win, el, rig, cam, detach, tick: (s: number) => (t += s) };
}

const mouse = { pointerType: 'mouse', pointerId: 1, buttons: 0, button: 0 };

describe('attachCamera', () => {
  it('keeps trackpad scrolling under pointer lock with a fixed virtual cursor', () => {
    const { win, el, rig } = setup(true, 400, 300, { toScreen: () => ({ x: 100, y: 200 }) });
    fireOn(win, el, 'wheel', { clientX: 200, clientY: 150, deltaX: 20, deltaY: 0, deltaMode: 0 });
    expect(rig.x).toBeCloseTo(5040);
  });

  it('supports a client-to-screen mapper that reuses its output object', () => {
    const scratch = { x: 0, y: 0 };
    const { win, el, rig } = setup(true, 400, 300, {
      toScreen: (x, y) => Object.assign(scratch, { x: x * 3, y: y * 3 }),
    });
    fireOn(win, el, 'wheel', { clientX: 200, clientY: 150, deltaX: 20, deltaY: 0, deltaMode: 0 });
    expect(rig.x).toBeCloseTo(5060);
  });

  it('maps trackpad motion to the same units as a drag without scaling zoom', () => {
    const { win, el, rig } = setup(true, 400, 300);
    const move = { clientX: 300, clientY: 200, deltaX: 100, deltaY: 0, deltaMode: 0 };
    fireOn(win, el, 'wheel', move);
    expect(rig.x).toBeCloseTo(5200);
    fireOn(win, el, 'wheel', { ...move, altKey: true });
    const other = setup(true, 400, 300);
    fire(other.el, 'pointerdown', { ...mouse, ...move, button: 1, buttons: 4 });
    fire(other.el, 'pointermove', { ...mouse, ...move, buttons: 4, clientX: 200 });
    expect(rig.yaw).toBeCloseTo(other.rig.yaw!);
    const normal = setup();
    for (const view of [{ win, el }, normal]) {
      fireOn(view.win, view.el, 'wheel', { ...move, ctrlKey: true, deltaY: -10 });
    }
    expect(rig.zoom).toBeCloseTo(normal.rig.zoom);
  });

  it('ends hover and Safari pinch on detach', () => {
    const { win, el, rig, cam, detach } = setup();
    fire(win, 'pointermove', { ...mouse, clientX: 899, clientY: 350 });
    fireOn(win, el, 'gesturestart');
    detach();
    cam.update(1);
    expect(rig.x).toBe(5000);
    expect(cam.wheel({ deltaX: 0, deltaY: 1, deltaMode: 0, ctrlKey: true }, 0, 0, 0)).toBe('pinch');
  });

  it('zooms at the pointer for wheels over the view and keeps Ctrl+wheel from zooming the page elsewhere', () => {
    const { win, el, rig } = setup();
    const g = rig.toWorld(300, 100);
    expect(fireOn(win, el, 'wheel', { clientX: 400, clientY: 150, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 })).toBe(true);
    expect(rig.zoom).toBeGreaterThan(1);
    const now = rig.toWorld(300, 100);
    expect(now.x).toBeCloseTo(g.x);
    expect(now.y).toBeCloseTo(g.y);
    expect(fire(win, 'wheel', { ctrlKey: true, deltaX: 0, deltaY: 1, deltaMode: 0 })).toBe(true);
    expect(fire(win, 'wheel', { deltaX: 0, deltaY: 1, deltaMode: 0 })).toBe(false);
  });

  it('scrolls at the edge for the mouse only, and keeps scrolling after it leaves the page', () => {
    const { win, rig, cam, tick } = setup();
    fire(win, 'pointermove', { ...mouse, clientX: 100 + 799, clientY: 50 + 300 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    // A finger at the edge forgets the mouse, and WebKit's mouse events after it do not bring it back
    fire(win, 'pointerdown', { ...mouse, pointerType: 'touch', pointerId: 7, clientX: 899, clientY: 350 });
    fire(win, 'pointerup', { ...mouse, pointerType: 'touch', pointerId: 7, clientX: 899, clientY: 350 });
    fire(win, 'pointermove', { ...mouse, clientX: 899, clientY: 350 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    // The real mouse later: a flick up out of the page, last seen 40 px inside
    tick(1);
    fire(win, 'pointermove', { ...mouse, clientX: 500, clientY: 50 + 70 });
    fire(win, 'pointermove', { ...mouse, clientX: 500, clientY: 50 + 40 });
    fire(win, 'pointerout', { ...mouse, clientX: 500, clientY: 90, movementX: 0, movementY: 0, relatedTarget: null });
    cam.update(1);
    expect(rig.y).toBeCloseTo(4900);
  });

  it('scales client positions to a rig in backing-store pixels', () => {
    // The element is 400 × 300 CSS pixels; the rig counts 800 × 600
    const { win, el, rig, cam } = setup(true, 400, 300);
    const g = rig.toWorld(600, 200);
    fireOn(win, el, 'wheel', { clientX: 100 + 300, clientY: 50 + 100, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 });
    const now = rig.toWorld(600, 200);
    expect(now.x).toBeCloseTo(g.x);
    expect(now.y).toBeCloseTo(g.y);
    const x = rig.x;
    fire(win, 'pointermove', { ...mouse, clientX: 100 + 399.6, clientY: 50 + 150 });
    cam.update(1);
    expect(rig.x).toBeGreaterThan(x);
  });

  it('ignores the mouse outside the view box', () => {
    const { win, rig, cam } = setup();
    // A sidebar left of the view
    fire(win, 'pointermove', { ...mouse, clientX: 50, clientY: 300 });
    cam.update(1);
    fire(win, 'pointerout', { ...mouse, clientX: 0, clientY: 300, relatedTarget: null });
    cam.update(1);
    expect(rig.x).toBe(5000);
  });

  it('ends a middle drag whose up was missed', () => {
    const { el, rig } = setup();
    fire(el, 'pointerdown', { ...mouse, button: 1, clientX: 500, clientY: 350 });
    fire(el, 'pointermove', { ...mouse, buttons: 0, clientX: 600, clientY: 350 });
    fire(el, 'pointermove', { ...mouse, buttons: 4, clientX: 700, clientY: 350 });
    expect(rig.yaw).toBe(0);
  });

  it('orbits with a middle drag, pans with Shift, and pans on a camera that neither turns nor tilts', () => {
    const { el, rig } = setup();
    fire(el, 'pointerdown', { ...mouse, button: 1, clientX: 500, clientY: 350 });
    expect(el.captured).toEqual([1]);
    fire(el, 'pointermove', { ...mouse, buttons: 4, clientX: 600, clientY: 350 });
    expect(rig.yaw).toBeCloseTo(-0.6);
    fire(el, 'pointerup', { ...mouse, button: 1, clientX: 600, clientY: 350 });
    fire(el, 'pointermove', { ...mouse, clientX: 700, clientY: 350 });
    expect(rig.yaw).toBeCloseTo(-0.6);

    const fixed = setup(false);
    fire(fixed.el, 'pointerdown', { ...mouse, button: 1, clientX: 500, clientY: 350 });
    fire(fixed.el, 'pointermove', { ...mouse, buttons: 4, clientX: 550, clientY: 330 });
    expect(fixed.rig.x).toBeCloseTo(4950);
    expect(fixed.rig.y).toBeCloseTo(5020);
  });

  it('zooms at the mouse for gesture events that began over the view only', () => {
    const { win, el, rig } = setup();
    fire(win, 'pointermove', { ...mouse, clientX: 500, clientY: 350 });
    fireOn(win, el, 'gesturestart', {});
    fire(win, 'gesturechange', { scale: 2 });
    expect(rig.zoom).toBeCloseTo(2);
    fire(win, 'gestureend', {});
    expect(fire(win, 'gesturestart', {})).toBe(true);
    fire(win, 'gesturechange', { scale: 3 });
    expect(rig.zoom).toBeCloseTo(2);
  });

  it('resumes edge scrolling as soon as the last button comes up, without another move', () => {
    const { win, rig, cam } = setup();
    fire(win, 'pointermove', { ...mouse, clientX: 100 + 799, clientY: 50 + 300 });
    fire(win, 'pointerdown', { ...mouse, buttons: 1, clientX: 100 + 799, clientY: 50 + 300 });
    cam.update(1);
    expect(rig.x).toBe(5000);
    fire(win, 'pointerup', { ...mouse, buttons: 0, clientX: 100 + 799, clientY: 50 + 300 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    // A cancel (a native drag starting) forgets the mouse instead of resuming under the held button
    fire(win, 'pointerdown', { ...mouse, buttons: 1, clientX: 100 + 799, clientY: 50 + 300 });
    fire(win, 'pointercancel', { ...mouse, buttons: 0, clientX: 100 + 799, clientY: 50 + 300 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5100);
    fire(win, 'pointermove', { ...mouse, clientX: 100 + 799, clientY: 50 + 300 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5200);
    // A release outside the view box forgets the mouse
    fire(win, 'pointerdown', { ...mouse, buttons: 1, clientX: 100 + 799, clientY: 50 + 300 });
    fire(win, 'pointerup', { ...mouse, buttons: 0, clientX: 950, clientY: 350 });
    cam.update(1);
    expect(rig.x).toBeCloseTo(5200);
  });

  it('lets wheelAt decide where wheels act, whatever their target (pointer lock)', () => {
    let cursor: { x: number; y: number } | null = { x: 200, y: 100 };
    const { win, rig } = setup(true, 800, 600, { wheelAt: () => cursor });
    const locked = {}, g = rig.toWorld(200, 100);
    expect(fireOn(win, locked, 'wheel', { clientX: 0, clientY: 0, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 })).toBe(true);
    expect(rig.zoom).toBeGreaterThan(1);
    const now = rig.toWorld(200, 100);
    expect(now.x).toBeCloseTo(g.x);
    expect(now.y).toBeCloseTo(g.y);
    // Over a panel: left to the page
    cursor = null;
    const z = rig.zoom;
    expect(fireOn(win, locked, 'wheel', { clientX: 0, clientY: 0, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 })).toBe(false);
    expect(rig.zoom).toBe(z);
  });

  it('leaves wheels on other targets to the page by default', () => {
    const { win, rig } = setup();
    expect(fireOn(win, {}, 'wheel', { clientX: 400, clientY: 150, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 })).toBe(false);
    expect(rig.zoom).toBe(1);
  });

  it('counts targets inside the element as the view, and targets contains rejects as elsewhere', () => {
    const child = {};
    const { win, el, rig } = setup();
    Object.assign(el, {
      contains(n: unknown) {
        if (n === win) throw new TypeError('not a node');
        return n === el || n === child;
      },
    });
    fireOn(win, child, 'wheel', { clientX: 400, clientY: 150, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 });
    expect(rig.zoom).toBeGreaterThan(1);
    const z = rig.zoom;
    fire(win, 'pointermove', { ...mouse, clientX: 500, clientY: 350 });
    fireOn(win, child, 'gesturestart', {});
    fireOn(win, child, 'gesturechange', { scale: 2 });
    expect(rig.zoom).toBeCloseTo(z * 2);
    fireOn(win, child, 'gestureend', {});
    expect(fire(win, 'wheel', { clientX: 400, clientY: 150, deltaX: 0, deltaY: -100, deltaMode: 0, wheelDeltaY: 120 })).toBe(false);
    fire(win, 'gesturestart', {});
    fire(win, 'gesturechange', { scale: 3 });
    expect(rig.zoom).toBeCloseTo(z * 2);
  });

  it('lets pinchAt decide whether a trackpad pinch acts on the camera and where it zooms', () => {
    let cursor: { x: number; y: number } | null = { x: 600, y: 300 };
    const { win, rig } = setup(true, 800, 600, { pinchAt: () => cursor });
    const locked = {}, g = rig.toWorld(600, 300);
    expect(fireOn(win, locked, 'gesturestart', {})).toBe(true);
    fireOn(win, locked, 'gesturechange', { scale: 2 });
    expect(rig.zoom).toBeCloseTo(2);
    const now = rig.toWorld(600, 300);
    expect(now.x).toBeCloseTo(g.x);
    expect(now.y).toBeCloseTo(g.y);
    // The cursor moving onto a panel mid-pinch skips those steps
    cursor = null;
    fireOn(win, locked, 'gesturechange', { scale: 3 });
    expect(rig.zoom).toBeCloseTo(2);
    fireOn(win, locked, 'gestureend', {});
    // Begun over a panel: not the camera's, though the page still does not zoom
    cursor = null;
    expect(fireOn(win, locked, 'gesturestart', {})).toBe(true);
    cursor = { x: 600, y: 300 };
    expect(fireOn(win, locked, 'gesturechange', { scale: 3 })).toBe(true);
    expect(rig.zoom).toBeCloseTo(2);
  });

  it('releases held input on blur and removes every listener on detach', () => {
    const { win, el, rig, cam, detach } = setup();
    fire(win, 'pointermove', { ...mouse, clientX: 101, clientY: 350 });
    fire(win, 'blur');
    cam.update(1);
    expect(rig.x).toBe(5000);
    detach();
    fireOn(win, el, 'wheel', { clientX: 400, clientY: 150, deltaX: 0, deltaY: -100, deltaMode: 1 });
    expect(rig.zoom).toBe(1);
  });
});

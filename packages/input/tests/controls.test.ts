import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CameraController } from '../src/index.js';
import { ControlInput, JoystickInput, needleDegrees, PressInput, SliderInput, trackFraction } from '../src/controls.js';
import { mountCompass, mountHoldButton, mountJoystick, mountPress, mountSlider, type Control } from '../src/controlsKit.js';
import { mountPointerLock } from '../src/pointerLockKit.js';
import { fakePage, type FakeElement } from './pointerLockDom.js';
import { topDown } from './rigs.js';

type Page = ReturnType<typeof fakePage>;
let page: Page;

/** A box in client pixels, laid out at `1 / scale` times that size, whose real pointers the browser captures. */
function control(name: string, left = 100, top = 100, width = 100, height = 100, scale = 1) {
  const attributes = new Map<string, string>();
  const styles: Record<string, unknown> = { touchAction: 'auto', translate: '', rotate: '' };
  let captured: number | null = null;
  const el = Object.assign(page.element(name), {
    shown: true, inert: false, attributes, offsetWidth: width / scale, offsetHeight: height / scale,
    checkVisibility: () => el.shown,
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }),
    getAttribute: (k: string) => attributes.get(k) ?? null,
    setAttribute: (k: string, v: string) => { attributes.set(k, v); },
    removeAttribute: (k: string) => { attributes.delete(k); },
    closest: () => el.inert ? el : null,
    setPointerCapture: (id: number) => { captured = id; },
    hasPointerCapture: (id: number) => captured === id,
    releasePointerCapture: () => { captured = null; },
  });
  Object.assign(el.style, styles);
  Object.defineProperties(el.style, {
    setProperty: { value: (k: string, v: string) => { el.style[k] = v; } },
    getPropertyValue: { value: (k: string) => el.style[k] ?? '' },
    removeProperty: { value: (k: string) => { delete el.style[k]; } },
  });
  return el;
}
type Fake = ReturnType<typeof control>;
const html = (el: FakeElement) => el as unknown as HTMLElement;

function touch(el: FakeElement, type: string, x = 150, y = 150, pointerId = 1, extra: Record<string, unknown> = {}) {
  return page.send(type, { pointerId, pointerType: 'touch', clientX: x, clientY: y,
    buttons: type === 'pointerdown' || type === 'pointermove' ? 1 : 0, ...extra }, el);
}
function key(el: FakeElement, type: string, name: string, extra: Record<string, unknown> = {}) {
  return page.send(type, { key: name, ...extra }, el);
}

beforeEach(() => {
  vi.useFakeTimers();
  page = fakePage();
  Object.assign(page.win, {
    requestAnimationFrame: (fn: () => void) => setTimeout(fn, 16),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    getComputedStyle: (el: FakeElement) => ({ direction: el.style.direction ?? 'ltr' }),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('controls Core', () => {
  it('gives a control to its newest press and ignores what the replaced one still sends', () => {
    const input = new ControlInput();
    input.down(1);
    input.down(2);
    expect(input.up(1)).toBe(false);
    expect(input.press).toBe(2);
    expect(input.up(2)).toBe(true);
    expect(input.release()).toBe(false);
  });

  it('keeps the knob on the base while the reading saturates at the rim', () => {
    const stick = new JoystickInput(0, 1);
    stick.down(1);
    stick.move(1, 0, 200, 50, 30);
    expect(stick.value).toEqual({ x: 0, y: 1 });
    expect(stick.knob).toEqual({ x: 0, y: 30 });
    stick.move(1, 10, 0, 50, 30);
    expect(stick.value.x).toBeCloseTo(0.2);
    expect(stick.knob).toEqual({ x: 10, y: 0 });
    stick.up(1);
    expect([stick.value, stick.knob]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 0 }]);
  });

  it('centres the handle on the pointer in either direction', () => {
    expect(trackFraction(10, 120, 20)).toBe(0);
    expect(trackFraction(60, 120, 20)).toBe(0.5);
    expect(trackFraction(85, 120, 20)).toBe(0.75);
    expect(trackFraction(85, 120, 20, true)).toBe(0.25);
    expect(trackFraction(500, 120, 20)).toBe(1);
    expect(trackFraction(5, 20, 20)).toBeNull();
  });

  it('follows outside changes except under a press', () => {
    const slider = new SliderInput(0.5);
    slider.down(1);
    slider.sync(0.9);
    expect(slider.value).toBe(0.5);
    slider.up(1);
    slider.sync(0.9);
    expect(slider.value).toBe(0.9);
    slider.sync(NaN);
    expect(slider.value).toBe(0);
  });

  it('reports a due hold once and never both a hold and a tap', () => {
    const press = new PressInput(500, 8);
    press.down(1, { x: 0, y: 0 }, 1000);
    expect(press.held(1499)).toBe(false);
    expect(press.held(1500)).toBe(true);
    expect(press.held(1600)).toBe(false);
    expect(press.finish(1, 1600)).toBeUndefined();
    // No poll ran between the due time and the release.
    press.down(1, { x: 0, y: 0 }, 2000);
    expect(press.finish(1, 2500)).toBe('hold');
    press.down(1, { x: 0, y: 0 }, 3000);
    expect(press.finish(1, 3499)).toBe('tap');
  });

  it('turns the needle with the ground', () => {
    expect(needleDegrees(Math.PI / 2)).toBe(90);
    expect(needleDegrees(Math.PI / 4, Math.PI / 4)).toBe(0);
  });
});

describe('joystick', () => {
  it('reads the same push at any interface scale', () => {
    for (const scale of [1, 0.5, 2]) {
      const base = control('base', 100, 100, 100, 100, scale), knob = control('knob');
      knob.offsetWidth = 20 / scale;
      const stick = mountJoystick(html(base), { knob: html(knob), dead: 0, curve: 1 });
      touch(base, 'pointerdown', 175, 150);
      expect(stick.value).toEqual({ x: 0.5, y: 0 });
      expect(knob.style.translate).toBe(`${25 / scale}px 0px`);
      touch(base, 'pointermove', 400, 150);
      expect(stick.value).toEqual({ x: 1, y: 0 });
      expect(knob.style.translate).toBe(`${40 / scale}px 0px`);
      stick.dispose();
    }
  });

  it('is taken over by a new finger when the old one never reported its end', () => {
    const base = control('base'), change = vi.fn();
    const stick = mountJoystick(html(base), { change, dead: 0, curve: 1 });
    touch(base, 'pointerdown', 200, 150, 1);
    touch(base, 'pointerdown', 100, 150, 2);
    expect(stick.value.x).toBe(-1);
    touch(base, 'pointermove', 200, 150, 1);
    touch(base, 'pointerup', 200, 150, 1);
    expect(stick.value.x).toBe(-1);
    touch(base, 'pointerup', 100, 150, 2);
    expect(stick.value).toEqual({ x: 0, y: 0 });
    expect(change.mock.calls.map(([v]) => v.x)).toEqual([1, -1, 0]);
  });

  it('returns to zero once on release and stays silent when idle', () => {
    const base = control('base'), knob = control('knob'), change = vi.fn();
    knob.style.translate = '1px';
    const stick = mountJoystick(html(base), { knob: html(knob), change, pressedClass: 'on' });
    stick.release();
    expect(change).not.toHaveBeenCalled();
    touch(base, 'pointerdown', 200, 150);
    expect(base.classes.has('on')).toBe(true);
    stick.release();
    stick.release();
    expect(change.mock.calls.map(([v]) => v)).toEqual([{ x: 1, y: 0 }, { x: 0, y: 0 }]);
    expect(knob.style.translate).toBe('1px');
    expect(base.classes.has('on')).toBe(false);
    // The finger is still down. What is left of its press does nothing.
    touch(base, 'pointermove', 100, 150);
    expect(stick.value).toEqual({ x: 0, y: 0 });
    // A tap dead in the centre reads nothing either way.
    touch(base, 'pointerdown', 150, 150, 2);
    touch(base, 'pointerup', 150, 150, 2);
    expect(change).toHaveBeenCalledTimes(2);
  });

  it('works beside another control held by a second finger', () => {
    const camera = new CameraController(topDown({ yaw: 0 }), { rotate: true });
    const base = control('base'), turn = control('turn', 400);
    const stick = mountJoystick(html(base), { change: v => camera.holdPan('stick', v.x, v.y) });
    mountHoldButton(html(turn), { start: () => camera.pressTurn(1), end: () => camera.releaseTurn(1) });
    touch(base, 'pointerdown', 200, 150, 1);
    touch(turn, 'pointerdown', 450, 150, 2);
    camera.update(0.5);
    expect(camera.rig.x).toBeGreaterThan(5200);
    expect(camera.rig.yaw).toBeCloseTo(0.75);
    touch(base, 'pointerup', 200, 150, 1);
    camera.update(0.5);
    expect(camera.rig.yaw).toBeCloseTo(1.5);
    expect(stick.active).toBe(false);
    touch(turn, 'pointerup', 450, 150, 2);
    camera.update(0.5);
    expect(camera.rig.yaw).toBeCloseTo(1.5);
  });
});

describe('every way a press can end', () => {
  const ends: [string, (el: Fake, c: Control) => void][] = [
    ['pointerup', el => touch(el, 'pointerup')],
    ['pointerup handled elsewhere', el => {
      const claim = (e: Event) => e.preventDefault();
      page.win.addEventListener('pointerup', claim, true);
      touch(el, 'pointerup');
      page.win.removeEventListener('pointerup', claim, true);
    }],
    ['pointercancel', el => touch(el, 'pointercancel')],
    ['lostpointercapture', el => touch(el, 'lostpointercapture')],
    ['a missed release', el => touch(el, 'pointermove', 150, 150, 1, { buttons: 0 })],
    ['window blur', () => page.win.dispatchEvent(new Event('blur'))],
    ['pagehide', () => page.win.dispatchEvent(new Event('pagehide'))],
    ['a hidden document', () => {
      Object.assign(page.doc, { hidden: true });
      page.doc.dispatchEvent(new Event('visibilitychange'));
    }],
    ['a hidden element', el => { el.shown = false; vi.advanceTimersByTime(16); }],
    ['a removed element', el => { el.isConnected = false; vi.advanceTimersByTime(16); }],
    ['disabled', el => { el.disabled = true; vi.advanceTimersByTime(16); }],
    ['aria-disabled', el => { el.setAttribute('aria-disabled', 'true'); vi.advanceTimersByTime(16); }],
    ['an inert panel', el => { el.inert = true; vi.advanceTimersByTime(16); }],
    ['release()', (_el, c) => c.release()],
    ['dispose()', (_el, c) => c.dispose()],
  ];
  it.each(ends)('%s ends a held button exactly once', (_name, end) => {
    const el = control('turn'), log: string[] = [];
    const c = mountHoldButton(html(el), { start: () => log.push('start'), end: () => log.push('end'), pressedClass: 'on' });
    touch(el, 'pointerdown');
    vi.advanceTimersByTime(1000);
    expect(log).toEqual(['start']);
    expect(el.classes.has('on')).toBe(true);
    end(el, c);
    expect(log).toEqual(['start', 'end']);
    expect([c.active, el.classes.has('on'), vi.getTimerCount()]).toEqual([false, false, 0]);
    touch(el, 'pointerup');
    touch(el, 'lostpointercapture');
    c.release();
    c.dispose();
    expect(log).toEqual(['start', 'end']);
  });

  it.each(ends.slice(1))('%s abandons a tap', (_name, end) => {
    const el = control('card'), tap = vi.fn(), hold = vi.fn();
    const c = mountPress(html(el), { tap, hold });
    touch(el, 'pointerdown');
    end(el, c);
    touch(el, 'pointerup');
    vi.advanceTimersByTime(1000);
    expect([tap.mock.calls.length, hold.mock.calls.length]).toEqual([0, 0]);
  });

  it('leaves nothing listening after disposal', () => {
    const el = control('all'), knob = control('knob');
    const listeners = () => [page.win, page.doc, el].reduce((n, t) => n + t.entries.length, 0);
    const before = listeners(), noop = () => {};
    el.setAttribute('tabindex', '-1');
    const mounted = [
      mountJoystick(html(el), { knob: html(knob) }), mountSlider(html(el), { change: noop }),
      mountHoldButton(html(el), { start: noop, end: noop }), mountCompass(html(el), { needle: html(knob), reset: noop }),
    ];
    for (const c of mounted.reverse()) { c.dispose(); c.dispose(); }
    expect(listeners()).toBe(before);
    expect(el.style.touchAction).toBe('auto');
    expect([...el.attributes]).toEqual([['tabindex', '-1']]);
  });

  it('ends a hold whose own start callback disposes the button', () => {
    const el = control('turn'), end = vi.fn();
    const c: Control = mountHoldButton(html(el), { start: () => c.dispose(), end });
    touch(el, 'pointerdown');
    expect(end).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('keyboard and assistive activation', () => {
  it('holds and releases with a key, without the native click', () => {
    const el = control('turn'), log: string[] = [];
    mountHoldButton(html(el), { start: () => log.push('start'), end: () => log.push('end') });
    for (const name of ['Enter', ' ']) {
      expect(key(el, 'keydown', name).defaultPrevented).toBe(true);
      expect(key(el, 'keydown', name, { repeat: true }).defaultPrevented).toBe(true);
      expect(log).toEqual(['start']);
      expect(key(el, 'keyup', name).defaultPrevented).toBe(true);
      expect(log.splice(0)).toEqual(['start', 'end']);
    }
    key(el, 'keydown', ' ');
    el.dispatchEvent(new Event('blur'));
    key(el, 'keyup', ' ');
    expect(log).toEqual(['start', 'end']);
  });

  it('takes a click without a pointer as one tap, and never the click that follows a pointer', () => {
    const turn = control('turn'), card = control('card'), log: string[] = [];
    mountHoldButton(html(turn), { start: () => log.push('start'), end: () => log.push('end') });
    mountPress(html(card), { tap: () => log.push('tap'), hold: () => log.push('hold') });
    for (const el of [turn, card]) page.send('click', { detail: 0 }, el);
    expect(log.splice(0)).toEqual(['start', 'end', 'tap']);
    touch(card, 'pointerdown');
    touch(card, 'pointerup');
    page.send('click', { detail: 1 }, card);
    expect(log.splice(0)).toEqual(['tap']);
    card.disabled = true;
    page.send('click', { detail: 0 }, card);
    key(card, 'keydown', 'Enter');
    expect(log).toEqual([]);
  });

  it('gives a held key the hold action', () => {
    const card = control('card'), tap = vi.fn(), hold = vi.fn();
    mountPress(html(card), { tap, hold });
    key(card, 'keydown', 'Enter');
    vi.advanceTimersByTime(520);
    // Auto-repeat goes on after the hold and must not begin another press.
    key(card, 'keydown', 'Enter', { repeat: true });
    vi.advanceTimersByTime(520);
    key(card, 'keyup', 'Enter');
    expect([tap.mock.calls.length, hold.mock.calls.length]).toEqual([0, 1]);
  });
});

describe('press', () => {
  it('abandons the press beyond the slop, even when the movement only shows on release', () => {
    const el = control('card'), tap = vi.fn();
    mountPress(html(el), { tap });
    touch(el, 'pointerdown', 150, 150);
    touch(el, 'pointerup', 158, 150);
    expect(tap).toHaveBeenCalledTimes(1);
    touch(el, 'pointerdown', 150, 150);
    touch(el, 'pointermove', 156, 156);
    touch(el, 'pointerup', 150, 150);
    touch(el, 'pointerdown', 150, 150);
    touch(el, 'pointerup', 150, 159);
    expect(tap).toHaveBeenCalledTimes(1);
  });

  it('works inside another control without pressing both', () => {
    const outer = control('outer'), inner = control('inner'), change = vi.fn(), tap = vi.fn();
    inner.parent = outer;
    mountSlider(html(outer), { change });
    mountPress(html(inner), { tap });
    touch(inner, 'pointerdown');
    touch(inner, 'pointerup');
    expect(tap).toHaveBeenCalledTimes(1);
    expect(change).not.toHaveBeenCalled();

    const around = control('around'), outerTap = vi.fn();
    inner.parent = around;
    mountPress(html(around), { tap: outerTap });
    page.send('click', { detail: 0 }, inner);
    expect(tap).toHaveBeenCalledTimes(2);
    expect(outerTap).not.toHaveBeenCalled();
  });

  it('ends a key press when Command goes down, which hides the release', () => {
    const el = control('turn'), start = vi.fn(), end = vi.fn();
    mountHoldButton(html(el), { start, end });
    key(el, 'keydown', ' ');
    key(el, 'keydown', 'Meta');
    expect(end).toHaveBeenCalledTimes(1);
  });
});

describe('slider', () => {
  it('follows the pointer along a scaled track, mirrored in right-to-left text', () => {
    const el = control('zoom', 0, 0, 200, 40), track = control('track', 40, 0, 110, 40, 0.5), handle = control('handle');
    handle.offsetWidth = 20;
    const change = vi.fn();
    const slider = mountSlider(html(el), { track: html(track), handle: html(handle), change });
    // The track is 220 wide by its own measure, 200 of it travel, so 120 client pixels in is 3/4 of the way.
    touch(el, 'pointerdown', 40 + 80, 10);
    expect(slider.value).toBeCloseTo(0.75);
    expect(el.attributes.get('aria-valuenow')).toBe('75');
    touch(el, 'pointermove', 1000, 10);
    touch(el, 'pointermove', 2000, 10);
    expect(change).toHaveBeenCalledTimes(2);
    touch(el, 'pointerup', 2000, 10);
    track.style.direction = 'rtl';
    touch(el, 'pointerdown', 40 + 80, 10);
    expect(slider.value).toBeCloseTo(0.25);
    touch(el, 'pointerup', 40 + 80, 10);
    key(el, 'keydown', 'ArrowLeft');
    expect(slider.value).toBeCloseTo(0.375);
  });

  it('keeps its position on release and reports only the player', () => {
    const el = control('zoom', 0, 0, 100, 40), change = vi.fn();
    const slider = mountSlider(html(el), { change, value: 0.2 });
    slider.sync(0.4);
    slider.release();
    expect(change).not.toHaveBeenCalled();
    touch(el, 'pointerdown', 70, 10);
    slider.sync(0.1);
    slider.release();
    expect(slider.value).toBe(0.7);
    expect(change.mock.calls).toEqual([[0.7]]);
  });

  it('puts the top of a vertical track at one', () => {
    const el = control('zoom', 0, 0, 40, 100), change = vi.fn();
    mountSlider(html(el), { change, vertical: true });
    touch(el, 'pointerdown', 10, 25);
    expect(change).toHaveBeenLastCalledWith(0.75);
    expect(el.attributes.get('aria-orientation')).toBe('vertical');
  });

  it('keeps its keys from the camera and leaves the others alone', () => {
    const el = control('zoom'), change = vi.fn(), game = vi.fn();
    page.doc.addEventListener('keydown', game);
    const slider = mountSlider(html(el), { change, value: 0.5, keyStep: 0.1 });
    for (const name of ['ArrowRight', 'ArrowDown', 'End', 'End', 'Home']) key(el, 'keydown', name);
    expect(change.mock.calls.map(([v]) => v)).toEqual([0.6, 0.5, 1, 0]);
    expect(game).not.toHaveBeenCalled();
    key(el, 'keydown', 'a');
    key(el, 'keydown', 'End', { ctrlKey: true });
    expect(game).toHaveBeenCalledTimes(2);
    slider.nudge(0.25);
    expect(change).toHaveBeenLastCalledWith(0.25);
  });
});

it('drives controls with the synthetic pointer of a locked mouse, outside the control too', async () => {
  const arena = page.lockable(page.element('arena')), base = control('base');
  // The browser refuses to capture a pointer it does not know.
  base.setPointerCapture = () => { throw new Error('NotFoundError'); };
  const lock = mountPointerLock(arena as unknown as Element);
  const stick = mountJoystick(html(base), { dead: 0, curve: 1 });
  page.doc.elementFromPoint = x => x < 300 ? base : null;
  lock.request({ x: 150, y: 150 });
  page.answers.shift()!.grant();
  await Promise.resolve();
  page.send('pointerdown', { buttons: 1 }, arena);
  page.send('pointermove', { buttons: 1, movementX: 25 }, arena);
  expect(stick.value.x).toBe(0.5);
  page.send('pointermove', { buttons: 1, movementX: 400 }, arena);
  expect(stick.value.x).toBeCloseTo(1);
  page.send('pointerup', {}, arena);
  expect(stick.value.x).toBe(0);
  page.send('pointermove', { movementX: -400 }, arena);
  page.send('pointerdown', { buttons: 1 }, arena);
  page.send('pointermove', { buttons: 1, movementX: 25 }, arena);
  expect(stick.active).toBe(true);
  page.doc.settle(null);
  expect(stick.value).toEqual({ x: 0, y: 0 });
  lock.dispose();
});

it('follows a scripted pointer the browser cannot capture through the window', () => {
  const el = control('turn'), other = control('other'), end = vi.fn();
  el.setPointerCapture = () => { throw new Error('NotFoundError'); };
  mountHoldButton(html(el), { start: () => {}, end });
  touch(el, 'pointerdown');
  touch(other, 'pointermove');
  expect(end).not.toHaveBeenCalled();
  touch(other, 'pointerup');
  expect(end).toHaveBeenCalledTimes(1);
});

it('points the needle north, restyling it only when that shows', () => {
  const el = control('compass'), needle = control('needle'), reset = vi.fn();
  needle.style.rotate = '5deg';
  const compass = mountCompass(html(el), { needle: html(needle), northYaw: Math.PI / 4, reset });
  compass.update(Math.PI / 2);
  expect(needle.style.rotate).toBe('45deg');
  touch(el, 'pointerdown');
  touch(el, 'pointerup');
  expect(reset).toHaveBeenCalledTimes(1);
  compass.dispose();
  expect(needle.style.rotate).toBe('5deg');
});

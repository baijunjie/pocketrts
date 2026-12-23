import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountBattlefield } from '../src/battlefieldKit.js';
import { attachCamera } from '../src/browser.js';
import { mountHorizontalScroll } from '../src/hudKit.js';
import { CameraController } from '../src/camera.js';
import { clickCount, moveVirtualCursor } from '../src/pointerLock.js';
import { mountPointerLock, type PointerLockOptions } from '../src/pointerLockKit.js';
import { fakePage, type FakeElement } from './pointerLockDom.js';
import { topDown } from './rigs.js';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const asElement = (el: FakeElement) => el as unknown as HTMLElement;

function fixture(options: PointerLockOptions = {}) {
  const page = fakePage();
  const target = page.lockable(page.root);
  const field = page.element('canvas'), panel = page.element('panel'), button = page.element('button', panel);
  let hit = field;
  page.doc.elementFromPoint = () => hit;
  const changed = vi.fn(), cursor = vi.fn(), failed = vi.fn();
  const lock = mountPointerLock(asElement(target), { changed, cursor, failed, ...options });
  function log(el: FakeElement, ...types: string[]) {
    const seen: string[] = [];
    for (const type of types) el.addEventListener(type, () => seen.push(type));
    return seen;
  }
  function engage() {
    lock.request({ x: 500, y: 400 });
    page.answers.pop()!.grant();
  }
  return { ...page, target, field, panel, button, lock, changed, cursor, failed, log, engage,
    aim(el: FakeElement) { hit = el; } };
}
const flush = () => new Promise<void>(resolve => { setTimeout(resolve); });

describe('core', () => {
  it('stops the cursor on the outermost pixel of each axis and lets it leave at once', () => {
    const view = { width: 100, height: 50 };
    expect(moveVirtualCursor({ x: 90, y: 5 }, 500, 3, view)).toEqual({ x: 99, y: 8 });
    expect(moveVirtualCursor({ x: 99, y: 0 }, -1, -9, view)).toEqual({ x: 98, y: 0 });
    expect(moveVirtualCursor({ x: 3, y: 3 }, 1, 1, { width: 0, height: 0 })).toEqual({ x: 0, y: 0 });
  });

  it('continues a click sequence within the time and straight-line distance limits', () => {
    const first = { x: 10, y: 10, timeMs: 1000, count: 1 };
    expect(clickCount(null, first)).toBe(1);
    expect(clickCount(first, { x: 14, y: 14, timeMs: 1400 })).toBe(2);
    expect(clickCount(first, { x: 15, y: 15, timeMs: 1100 })).toBe(1);
    expect(clickCount(first, { x: 10, y: 10, timeMs: 1401 })).toBe(1);
    expect(clickCount(first, { x: 10, y: 10, timeMs: 1700 }, { clickGapMs: 800 })).toBe(2);
  });
});

describe('requests', () => {
  it('locks from a button, starts where asked and releases on exit', () => {
    const t = fixture();
    t.lock.request({ x: 5000, y: 20 });
    expect([t.lock.pending, t.lock.locked, t.lock.position]).toEqual([true, false, null]);
    t.answers[0].grant();
    expect([t.lock.pending, t.lock.locked, t.lock.position]).toEqual([false, true, { x: 999, y: 20 }]);
    expect(t.cursor).toHaveBeenLastCalledWith({ x: 999, y: 20, target: t.field });
    t.lock.exit();
    expect(t.changed.mock.calls).toEqual([[true], [false]]);
    expect(t.cursor).toHaveBeenLastCalledWith(null);
  });

  it('reports a refusal once and can be asked again', async () => {
    const t = fixture();
    t.lock.request();
    t.doc.dispatchEvent(new Event('pointerlockerror'));
    t.answers[0].refuse();
    await flush();
    expect(t.failed).toHaveBeenCalledTimes(1);
    expect(t.lock.pending).toBe(false);
    t.engage();
    expect(t.lock.locked).toBe(true);
  });

  it('understands browsers that answer only through events', () => {
    const t = fixture();
    t.target.requestPointerLock.mockReturnValue(undefined as never);
    t.lock.request();
    t.doc.dispatchEvent(new Event('pointerlockerror'));
    expect(t.failed).toHaveBeenCalledTimes(1);
    t.lock.request();
    t.doc.settle(t.target);
    expect(t.lock.locked).toBe(true);
  });

  it('leaves presses to the page where the browser has no pointer lock', () => {
    const page = fakePage();
    const failed = vi.fn(), lockOnPress = vi.fn(() => true), seen = vi.fn();
    const lock = mountPointerLock(asElement(page.root), { failed, lockOnPress });
    page.root.addEventListener('pointerdown', seen);
    page.send('pointerdown');
    expect([lock.supported, lockOnPress.mock.calls.length, seen.mock.calls.length]).toEqual([false, 0, 1]);
    lock.request();
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it.each(['exit', 'dispose'] as const)('hands back a lock granted after %s', action => {
    const t = fixture();
    t.lock.request();
    t.lock[action]();
    t.answers[0].grant();
    expect(t.doc.pointerLockElement).toBeNull();
    expect(t.changed).not.toHaveBeenCalled();
  });

  it('gives a late lock to a mount that has asked for the same element since', () => {
    const t = fixture();
    t.lock.request();
    t.lock.dispose();
    const next = mountPointerLock(asElement(t.target));
    next.request();
    expect(t.target.requestPointerLock).toHaveBeenCalledTimes(1);
    t.answers[0].grant();
    expect(next.locked).toBe(true);
    next.dispose();
    expect(t.doc.pointerLockElement).toBeNull();
  });

  it('passes the lock between mounts, and only its holder handles the mouse', () => {
    const t = fixture();
    const other = t.lockable(t.element('other'));
    const second = mountPointerLock(asElement(other));
    t.engage();
    const seen = t.log(t.field, 'pointermove', 'pointercancel');
    t.send('pointermove');
    expect(seen).toEqual(['pointermove']);
    t.send('pointerdown', { buttons: 1 });
    second.request();
    t.answers.pop()!.grant();
    expect([t.lock.locked, second.locked]).toEqual([false, true]);
    expect(seen).toEqual(['pointermove', 'pointercancel']);
    t.lock.dispose();
    expect(t.doc.pointerLockElement).toBe(other);
    second.dispose();
  });

  it('does not observe a later mount’s held press while taking over the lock', () => {
    const t = fixture();
    const other = t.lockable(t.element('other'));
    const second = mountPointerLock(asElement(other));
    second.request();
    t.answers.pop()!.grant();
    const cancel = vi.fn();
    t.win.addEventListener('pointercancel', cancel);
    t.send('pointerdown', { buttons: 1 }, other);
    t.engage();
    expect(cancel).toHaveBeenCalledTimes(1);
    second.dispose();
    t.lock.dispose();
  });

  it('consumes default activation and window capture while a request is pending', () => {
    const t = fixture({ lockOnPress: () => true });
    const capture = vi.fn();
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      t.win.addEventListener(type, capture, true);
      expect(t.send(type, {}, t.button).defaultPrevented).toBe(true);
    }
    expect(capture).not.toHaveBeenCalled();
    t.win.dispatchEvent(new Event('blur'));
    expect(t.lock.pending).toBe(false);
    t.answers[0].grant();
    expect(t.changed).not.toHaveBeenCalled();
    expect(t.doc.pointerLockElement).toBeNull();
  });

  it('consumes the locking press, its release and its click, but not the next one', () => {
    const t = fixture({ lockOnPress: e => e.target === t.field as unknown });
    const seen = t.log(t.field, 'pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click');
    t.send('pointerdown', { buttons: 1, clientX: 30, clientY: 40 }, t.field);
    t.send('mousedown', { buttons: 1 }, t.field);
    t.answers[0].grant();
    expect(t.lock.position).toEqual({ x: 30, y: 40 });
    t.send('pointerup');
    t.send('click');
    expect(seen).toEqual([]);
    t.send('pointerdown', { buttons: 1 });
    t.send('pointerup');
    expect(seen).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  });
});

describe('forwarding', () => {
  it('replaces real events with ones at the virtual position on the element below', () => {
    const t = fixture();
    t.engage();
    const at: unknown[] = [], real = vi.fn();
    t.root.addEventListener('pointermove', e => {
      const p = e as PointerEvent;
      if (e.target === t.root as unknown) real();
      else at.push([p.clientX, p.clientY, p.pointerType, p.shiftKey]);
    });
    t.send('pointermove', { movementX: 7, movementY: -9, shiftKey: true });
    expect(at).toEqual([[507, 391, 'mouse', true]]);
    expect(real).not.toHaveBeenCalled();
  });

  it('overrides a browser that freezes the position of constructed events', () => {
    const t = fixture();
    t.engage();
    const Base = PointerEvent;
    vi.stubGlobal('PointerEvent', class extends Base {
      override get clientX() { return 100; }
      override get clientY() { return 100; }
    });
    const at: number[][] = [];
    t.field.addEventListener('pointermove', e => at.push([(e as PointerEvent).clientX, (e as PointerEvent).clientY]));
    t.send('pointermove', { movementX: 1 });
    expect(at).toEqual([[501, 400]]);
  });

  it('never intercepts touch, pen or the clicks browsers derive from them', () => {
    const t = fixture({ lockOnPress: () => true });
    const seen = t.log(t.panel, 'pointerdown', 'pointerup', 'mousedown', 'click');
    const tap = () => {
      t.send('pointerdown', { pointerId: 7, pointerType: 'touch' }, t.panel);
      t.send('pointerup', { pointerId: 7, pointerType: 'touch' }, t.panel);
      t.send('mousedown', { pointerType: undefined }, t.panel);
      t.send('click', {}, t.panel);
    };
    tap();
    expect(t.lock.pending).toBe(false);
    t.engage();
    tap();
    expect(seen).toEqual([...Array(2)].flatMap(() => ['pointerdown', 'pointerup', 'mousedown', 'click']));
  });

  it('forwards a mouse press just after touch exactly once and respects prevented focus', () => {
    const t = fixture();
    t.engage();
    t.aim(t.button);
    const clicks: unknown[] = [];
    t.win.addEventListener('click', e => clicks.push(e.target));
    t.send('pointerdown', { pointerType: 'touch', pointerId: 7 }, t.panel);
    t.send('pointerup', { pointerType: 'touch', pointerId: 7 }, t.panel);
    t.send('click', {}, t.panel);
    const move = vi.fn();
    t.win.addEventListener('mousemove', move);
    t.send('pointermove', { movementX: 8 });
    t.send('mousemove', { pointerType: undefined, movementX: 8 });
    expect(move).toHaveBeenCalledTimes(1);
    t.send('pointerdown', { buttons: 1 });
    t.send('pointerup');
    t.send('click');
    expect(clicks).toEqual([t.panel, t.button]);
    t.button.focus.mockClear();
    t.button.addEventListener('pointerdown', e => e.preventDefault());
    t.send('pointerdown', { buttons: 1 });
    expect(t.button.focus).not.toHaveBeenCalled();
    t.win.dispatchEvent(new Event('blur'));
    t.send('pointerup');
    const moves = t.log(t.button, 'mousemove');
    t.send('pointermove');
    expect(moves).toEqual(['mousemove']);
  });

  it('lets the keyboard and scripts activate controls while locked', () => {
    const t = fixture();
    t.engage();
    const seen = t.log(t.button, 'click');
    t.send('click', { detail: 0 }, t.button);
    expect(seen).toEqual(['click']);
  });

  it('clicks, double-clicks and focuses like a mouse, skipping disabled controls', () => {
    const t = fixture();
    t.engage();
    t.aim(t.button);
    const details: unknown[] = [];
    for (const type of ['click', 'dblclick', 'auxclick']) {
      t.button.addEventListener(type, e => details.push([type, (e as MouseEvent).detail]));
    }
    const press = (button = 0) => {
      t.send('pointerdown', { button, buttons: button ? 4 : 1 });
      t.send('pointerup', { button });
    };
    press();
    press();
    press(1);
    expect(details).toEqual([['click', 1], ['click', 2], ['dblclick', 2], ['auxclick', 1]]);
    expect(t.button.focus).toHaveBeenCalled();
    t.button.disabled = true;
    press();
    expect(details).toHaveLength(4);
  });

  it('sends a drag that ends elsewhere to the common ancestor', () => {
    const t = fixture();
    t.engage();
    const inner = t.log(t.button, 'click'), outer = t.log(t.panel, 'click');
    t.aim(t.button);
    t.send('pointerdown', { buttons: 1 });
    t.aim(t.panel);
    t.send('pointerup');
    expect([inner, outer]).toEqual([[], ['click']]);
  });

  it('keeps the wheel fields that tell a mouse from a trackpad, and scrolls panels that ignore it', () => {
    const t = fixture();
    t.engage();
    const deltas: unknown[] = [];
    t.field.addEventListener('wheel', e => {
      deltas.push((e as WheelEvent & { wheelDeltaY: number }).wheelDeltaY);
      e.preventDefault();
    });
    Object.assign(t.panel, { scrollHeight: 300, style: { overflowY: 'auto' } });
    const wheel = { deltaX: 0, deltaY: 3, deltaMode: 1, wheelDeltaY: -120, pointerType: undefined };
    expect(t.send('wheel', wheel).defaultPrevented).toBe(true);
    expect(deltas).toEqual([-120]);
    t.aim(t.button);
    t.send('wheel', wheel);
    expect(t.panel.scrollTop).toBe(48);
    t.send('wheel', { ...wheel, ctrlKey: true });
    expect(t.panel.scrollTop).toBe(48);
  });
});

it('scrolls a page that overflows, unless the root or the body forbids it', () => {
  const t = fixture();
  t.engage();
  t.root.scrollHeight = 2000;
  const wheel = () => {
    t.send('wheel', { deltaX: 0, deltaY: 100, deltaMode: 0, pointerType: undefined });
    return t.root.scrollTop;
  };
  expect(wheel()).toBe(100);
  t.doc.body.style.overflowY = 'hidden';
  expect(wheel()).toBe(100);
  t.root.style.overflowY = 'auto';
  expect(wheel()).toBe(200);
  t.root.style.overflowY = 'clip';
  expect(wheel()).toBe(200);
});

describe('hover', () => {
  it('announces each change once and restores a class the interface rewrote', () => {
    const t = fixture({ hoverClass: 'hover' });
    t.engage();
    const seen = t.log(t.panel, 'pointerenter', 'pointerleave');
    t.aim(t.button);
    t.frame();
    expect(t.button.classes.has('hover') && t.panel.classes.has('hover')).toBe(true);
    t.button.classes.clear();
    t.frame();
    expect(t.button.classes.has('hover')).toBe(true);
    t.aim(t.panel);
    t.frame();
    expect(t.button.classes.has('hover')).toBe(false);
    expect(seen).toEqual(['pointerenter']);
    t.aim(t.field);
    t.frame();
    expect(seen).toEqual(['pointerenter', 'pointerleave']);
  });

  it('leaves a class the page had set itself', () => {
    const t = fixture({ hoverClass: 'hover' });
    t.panel.classes.add('hover');
    t.engage();
    t.aim(t.button);
    t.frame();
    t.lock.exit();
    expect([t.panel.classes.has('hover'), t.button.classes.has('hover')]).toEqual([true, false]);
  });

  it('returns the hover to the real mouse without looking like it left the page', () => {
    const t = fixture({ hoverClass: 'hover' });
    t.send('pointermove', {}, t.field);
    t.engage();
    t.aim(t.button);
    t.frame();
    const related: unknown[] = [];
    t.win.addEventListener('pointerout', e => related.push((e as PointerEvent).relatedTarget));
    t.aim(t.field);
    t.lock.exit();
    expect(related).toEqual([t.field]);
    expect(t.panel.classes.size + t.button.classes.size + t.field.classes.size + t.root.classes.size).toBe(0);
  });
});

describe('capture', () => {
  it('works through the standard methods, on the capturing element only, and leaves no trace', () => {
    const t = fixture();
    t.engage();
    const prototype = Object.getPrototypeOf(Object.getPrototypeOf(t.panel)) as object;
    const before = Object.getOwnPropertyDescriptors(prototype);
    const own = () => [t.button, t.panel, t.field, t.root].filter(el => Object.hasOwn(el, 'setPointerCapture'));
    const seen = t.log(t.panel, 'gotpointercapture', 'pointermove', 'pointerup', 'lostpointercapture');
    t.panel.addEventListener('pointerdown', e => t.panel.setPointerCapture((e as PointerEvent).pointerId));
    t.aim(t.button);
    t.send('pointerdown', { buttons: 1 });
    expect(own()).toEqual([t.panel]);
    // Finger ids keep going to the browser.
    expect(() => t.panel.setPointerCapture(7)).toThrow('NotFoundError');
    t.aim(t.field);
    t.send('pointermove', { buttons: 1 });
    expect(t.panel.hasPointerCapture(1)).toBe(true);
    t.send('pointerup');
    expect(seen).toEqual(['gotpointercapture', 'pointermove', 'pointerup', 'lostpointercapture']);
    expect(own()).toEqual([]);
    expect(Object.getOwnPropertyDescriptors(prototype)).toEqual(before);
  });

  it('survives wheel and context menu events, which may lack a pointer id', () => {
    const t = fixture();
    t.engage();
    t.panel.addEventListener('pointerdown', () => t.panel.setPointerCapture(5));
    t.aim(t.panel);
    t.send('pointerdown', { buttons: 1, pointerId: 5 });
    t.send('wheel', { deltaX: 0, deltaY: 1, deltaMode: 0, buttons: 1, pointerId: undefined, pointerType: undefined });
    t.send('contextmenu', { button: 2, buttons: 1, pointerId: undefined, pointerType: undefined });
    expect(t.panel.hasPointerCapture(5)).toBe(true);
    const ids: unknown[] = [];
    t.panel.addEventListener('pointercancel', e => {
      const { pointerId } = e as PointerEvent;
      ids.push(pointerId, t.panel.hasPointerCapture(pointerId));
    });
    t.win.dispatchEvent(new Event('blur'));
    expect(ids).toEqual([5, true]);
  });

  it('skips elements that cannot be extended and restores all others, their own methods included', () => {
    const t = fixture();
    t.engage();
    const own = () => false;
    t.panel.hasPointerCapture = own;
    Object.preventExtensions(t.button);
    t.aim(t.button);
    const seen = t.log(t.button, 'pointermove');
    t.send('pointermove');
    expect(seen).toEqual(['pointermove']);
    expect(t.panel.hasPointerCapture).toBe(own);
    expect(Object.hasOwn(t.panel, 'setPointerCapture')).toBe(false);
  });

  it('can be released between events', () => {
    const t = fixture();
    t.engage();
    t.panel.addEventListener('pointerdown', () => t.panel.setPointerCapture(1));
    t.aim(t.panel);
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { buttons: 1 });
    t.panel.releasePointerCapture(1);
    t.aim(t.field);
    const panel = t.log(t.panel, 'lostpointercapture', 'pointermove'), field = t.log(t.field, 'pointermove');
    t.send('pointermove', { buttons: 1 });
    expect([panel, field]).toEqual([['lostpointercapture'], ['pointermove']]);
  });

  it('falls back to the element below when the capturing one is removed', () => {
    const t = fixture();
    t.engage();
    t.panel.addEventListener('pointerdown', () => t.panel.setPointerCapture(1));
    t.aim(t.panel);
    t.send('pointerdown', { buttons: 1 });
    t.panel.isConnected = false;
    t.aim(t.field);
    const seen = t.log(t.field, 'pointermove');
    t.send('pointermove', { buttons: 1 });
    expect(seen).toEqual(['pointermove']);
  });
});

describe('interruption', () => {
  function held() {
    const t = fixture();
    t.engage();
    t.panel.addEventListener('pointerdown', () => t.panel.setPointerCapture(1));
    t.aim(t.panel);
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { buttons: 1 });
    const seen = t.log(t.panel, 'pointercancel', 'lostpointercapture', 'pointerup', 'click');
    return { ...t, seen };
  }

  it.each([
    ['Escape', (t: ReturnType<typeof held>) => t.doc.settle(null)],
    ['exit', (t: ReturnType<typeof held>) => t.lock.exit()],
    ['dispose', (t: ReturnType<typeof held>) => t.lock.dispose()],
    ['blur', (t: ReturnType<typeof held>) => { t.win.dispatchEvent(new Event('blur')); }],
  ])('%s cancels the press before letting go of it, exactly once', (_name, interrupt) => {
    const t = held();
    t.changed.mockImplementation(() => t.seen.push('changed'));
    interrupt(t);
    expect(t.seen.slice(0, 2)).toEqual(['pointercancel', 'lostpointercapture']);
    t.lock.dispose();
    t.lock.dispose();
    expect(t.seen).toEqual(['pointercancel', 'lostpointercapture', 'changed']);
    expect(Object.hasOwn(t.panel, 'setPointerCapture')).toBe(false);
    expect(t.win.entries).toEqual([]);
  });

  it('drops the release and click of a press that outlived the lock', () => {
    const t = held();
    t.doc.settle(null);
    t.send('pointerup', {}, t.panel);
    t.send('click', {}, t.panel);
    expect(t.seen).toEqual(['pointercancel', 'lostpointercapture']);
    t.send('pointerup', {}, t.panel);
    t.send('click', {}, t.panel);
    expect(t.seen.slice(2)).toEqual(['pointerup', 'click']);
  });

  it('cancels a real press that is still held when the lock starts', () => {
    const t = fixture();
    const seen = t.log(t.button, 'pointerdown', 'pointercancel', 'pointerup', 'click');
    t.send('pointerdown', { buttons: 1 }, t.button);
    t.engage();
    t.send('pointerup');
    expect(seen).toEqual(['pointerdown', 'pointercancel']);
  });

  it.each(['pointerover', 'pointerdown', 'pointercancel', 'pointerup', 'click'])('can be disposed from %s', type => {
    const t = fixture();
    t.engage();
    t.aim(t.button);
    t.button.addEventListener(type, () => t.lock.dispose());
    if (type === 'pointercancel') t.button.addEventListener('pointermove', () => t.lock.exit());
    t.send('pointermove');
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { buttons: 1 });
    t.send('pointerup');
    t.lock.dispose();
    expect(t.changed.mock.calls).toEqual([[true], [false]]);
    expect(t.win.entries).toEqual([]);
    expect(t.doc.pointerLockElement).toBeNull();
  });
});

it('hands Escape to the page only on request, in fullscreen and while locked', async () => {
  const plain = fixture();
  plain.doc.fullscreenElement = plain.root;
  plain.engage();
  expect(plain.keyboard.lock).not.toHaveBeenCalled();
  const game = vi.fn();
  plain.win.addEventListener('keydown', game, true);
  const escape = () => Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' });
  plain.field.dispatchEvent(escape());
  expect(plain.lock.locked).toBe(false);
  expect(game).not.toHaveBeenCalled();
  plain.field.dispatchEvent(escape());
  expect(game).toHaveBeenCalledTimes(1);
  plain.lock.dispose();

  const t = fixture({ keyboardLock: true });
  t.engage();
  expect(t.keyboard.lock).not.toHaveBeenCalled();
  t.doc.fullscreenElement = t.root;
  t.doc.dispatchEvent(new Event('fullscreenchange'));
  expect(t.keyboard.lock).toHaveBeenCalledWith(['Escape']);
  await flush();
  t.win.addEventListener('keydown', game, true);
  t.field.dispatchEvent(escape());
  expect(t.lock.locked).toBe(true);
  expect(game).toHaveBeenCalledTimes(2);
  t.lock.exit();
  expect(t.keyboard.unlock).toHaveBeenCalledTimes(1);
});

it('releases the mouse while keyboard permission is pending and ignores a late grant', async () => {
  const t = fixture({ keyboardLock: true });
  t.doc.fullscreenElement = t.root;
  let grant!: () => void;
  t.keyboard.lock.mockReturnValueOnce(new Promise<undefined>(resolve => { grant = () => resolve(undefined); }));
  const escape = () => t.field.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' }));
  t.engage();
  escape();
  expect(t.lock.locked).toBe(false);
  expect(t.keyboard.unlock).toHaveBeenCalledTimes(1);
  grant();
  await flush();
  t.doc.fullscreenElement = null;
  t.engage();
  escape();
  expect(t.lock.locked).toBe(false);
});

it('falls back to Escape release when the keyboard lock is refused', async () => {
  const t = fixture({ keyboardLock: true });
  t.doc.fullscreenElement = t.root;
  t.keyboard.lock.mockRejectedValueOnce(new Error('refused'));
  t.engage();
  await flush();
  t.field.dispatchEvent(Object.assign(new Event('keydown', { bubbles: true }), { key: 'Escape' }));
  expect(t.lock.locked).toBe(false);
  expect(t.keyboard.unlock).not.toHaveBeenCalled();
});

describe('with the other controls', () => {
  it('keeps a nested overflow row from zooming the camera, including at its edge', () => {
    const t = fixture();
    const camera = new CameraController(topDown());
    const wheel = vi.spyOn(camera, 'wheel');
    const detach = attachCamera(Object.assign(asElement(t.root), { contains: () => true }), camera,
      { window: t.win, toScreen: (x, y) => ({ x, y }) });
    const row = Object.assign(t.panel, { scrollWidth: 300 });
    const scroll = mountHorizontalScroll(asElement(row));
    t.aim(t.button);
    t.engage();
    const roll = (ctrlKey = false) => t.send('wheel', { deltaY: 20, deltaX: 0, deltaMode: 0, ctrlKey });
    roll();
    expect(row.scrollLeft).toBe(20);
    row.scrollLeft = 200;
    roll();
    expect(wheel).not.toHaveBeenCalled();
    roll(true);
    expect(wheel).toHaveBeenCalledTimes(1);
    row.scrollWidth = row.clientWidth;
    roll();
    expect(wheel).toHaveBeenCalledTimes(2);
    scroll.dispose();
    detach();
    t.lock.dispose();
  });

  it('runs battlefield selections and orders, and cancels them on release', () => {
    const t = fixture();
    const intent = vi.fn(), cancelled = vi.fn();
    const camera = new CameraController(topDown({ yaw: 0 }));
    const commit = vi.fn();
    const battlefield = mountBattlefield(asElement(t.field), { camera, intent, cancelled,
      press: (e, _at, defaults) => e.button === 2 ? { ...defaults, drag: { commit } } : defaults });
    t.engage();
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { buttons: 1, movementX: 80, movementY: 60 });
    expect(battlefield.box).not.toBeNull();
    t.aim(t.panel);
    t.send('pointerup');
    t.aim(t.field);
    t.send('pointerdown', { button: 2, buttons: 2 });
    t.send('pointermove', { buttons: 2, movementX: 80 });
    t.send('pointerup', { button: 2 });
    expect(intent).toHaveBeenCalledExactlyOnceWith(
      { kind: 'box', from: { x: 500, y: 400 }, to: { x: 580, y: 460 }, extend: false }, expect.anything());
    expect(commit).toHaveBeenCalledExactlyOnceWith({ from: { x: 580, y: 460 }, to: { x: 660, y: 460 } });
    expect(cancelled).not.toHaveBeenCalled();
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { button: 2, buttons: 3 });
    expect([battlefield.active, cancelled.mock.calls.length]).toEqual([false, 1]);
    t.send('pointerup');
    t.send('pointerdown', { buttons: 1 });
    t.send('pointermove', { buttons: 1, movementX: -90 });
    t.lock.exit();
    expect([battlefield.active, cancelled.mock.calls.length, intent.mock.calls.length]).toEqual([false, 2, 1]);
    battlefield.dispose();
  });

  it.each(['exit', 'dispose'] as const)('keeps scrolling at the border and stops on %s', end => {
    const t = fixture();
    const camera = new CameraController(topDown({ yaw: 0 }), { rotate: true });
    const hover = vi.spyOn(camera, 'hoverAt'), leave = vi.spyOn(camera, 'leave'), orbit = vi.spyOn(camera, 'orbit');
    const { width, height } = camera.rig;
    Object.assign(t.root, { clientWidth: width, clientHeight: height });
    const detach = attachCamera(Object.assign(asElement(t.field), { contains: (n: unknown) => n === t.field }), camera,
      { window: t.win, toScreen: (x, y) => ({ x, y }) });
    t.send('pointermove', { clientX: 400, clientY: 300 }, t.field);
    t.engage();
    t.send('pointermove', { movementX: 9999 });
    expect(hover).toHaveBeenLastCalledWith(width - 1, expect.any(Number), false);
    t.send('pointerdown', { button: 1, buttons: 4 });
    t.send('pointermove', { buttons: 4, movementX: -20 });
    expect(orbit).toHaveBeenCalledWith(-20, 0);
    t.send('pointerup', { button: 1 });
    t.send('pointermove', { movementX: 100 });
    camera.update(0.1);
    expect(camera.rig.x).toBeGreaterThan(5000);
    const x = camera.rig.x;
    t.lock[end]();
    camera.update(0.1);
    expect(camera.rig.x).toBe(x);
    expect(leave).not.toHaveBeenCalled();
    detach();
  });
});

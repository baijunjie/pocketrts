import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountBackGuard, mountEdgeSwipeGuard, mountZoomReset } from '../src/pageKit.js';

type Listener = (event: never) => void;
type Options = { passive?: boolean } | undefined;

/** An event target that also shows what is still registered and how. */
class Target {
  readonly listeners: { type: string; run: Listener; options: Options }[] = [];
  addEventListener(type: string, run: Listener, options?: Options) { this.listeners.push({ type, run, options }); }
  removeEventListener(type: string, run: Listener) {
    const at = this.listeners.findIndex(l => l.type === type && l.run === run);
    if (at >= 0) this.listeners.splice(at, 1);
  }
  emit(type: string, event: object = {}) {
    for (const l of [...this.listeners]) if (l.type === type) l.run(event as never);
  }
}

class Page extends Target {
  innerWidth = 400;
  visualViewport: (Target & { scale: number; offsetLeft: number; width: number }) | null =
    Object.assign(new Target(), { scale: 1, offsetLeft: 0, width: 400 });
}

let page: Page;
beforeEach(() => {
  page = new Page();
  vi.stubGlobal('window', page);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('zoom reset', () => {
  const ORIGINAL = 'width=device-width, initial-scale=1, minimum-scale=0.5, Maximum-Scale=5, viewport-fit=cover';
  // The original properties without any scale, held at the current one
  const pinned = (scale: number) => `width=device-width, viewport-fit=cover, minimum-scale=${scale}, maximum-scale=${scale}`;
  const LIMITED = 'width=device-width, initial-scale=1, minimum-scale=0.5, viewport-fit=cover, maximum-scale=1';
  let meta: { content: string } | null;
  let written: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    let content = ORIGINAL;
    written = [];
    meta = { get content() { return content; }, set content(value) { written.push(content = value); } };
    vi.stubGlobal('document', { querySelector: () => meta });
  });
  const zoom = (scale: number) => {
    page.visualViewport!.scale = scale;
    page.visualViewport!.emit('resize');
  };
  const touches = (type: string, count: number) => page.emit(type, { touches: { length: count } });

  it('waits for the zoom to settle, limits it for a moment and restores the viewport', () => {
    mountZoomReset();
    zoom(1.4);
    vi.advanceTimersByTime(200);
    zoom(1.8);
    vi.advanceTimersByTime(200);
    expect(written).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(written).toEqual([LIMITED]);
    zoom(1);
    vi.advanceTimersByTime(1000);
    expect(written).toEqual([LIMITED, ORIGINAL]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pins the zoom and lifts the pin when the limit alone changes nothing', () => {
    mountZoomReset();
    zoom(1.8);
    vi.advanceTimersByTime(600);
    expect(written).toEqual([LIMITED, pinned(1.8)]);
    vi.advanceTimersByTime(300);
    expect(written).toEqual([LIMITED, pinned(1.8), ORIGINAL]);
  });

  it('keeps the mobile layout of a page whose viewport names no width', () => {
    meta!.content = 'initial-scale=1';
    written.length = 0;
    mountZoomReset();
    zoom(2);
    vi.advanceTimersByTime(600);
    expect(written[1]).toBe('width=device-width, minimum-scale=2, maximum-scale=2');
  });

  it('gives up on a zoom the browser keeps until the next pinch', () => {
    // Changing the viewport can itself make the browser report a resize
    let content = ORIGINAL;
    meta = { get content() { return content; }, set content(value) { written.push(content = value); page.visualViewport!.emit('resize'); } };
    mountZoomReset();
    zoom(2);
    vi.advanceTimersByTime(60_000);
    expect(written).toEqual([LIMITED, pinned(2), ORIGINAL]);
    zoom(2);
    vi.advanceTimersByTime(60_000);
    expect(written).toHaveLength(3);
    touches('touchstart', 2);
    zoom(2);
    touches('touchend', 0);
    vi.advanceTimersByTime(60_000);
    expect(written).toEqual([LIMITED, pinned(2), ORIGINAL, LIMITED, pinned(2), ORIGINAL]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resets the same zoom again after it was recovered', () => {
    mountZoomReset();
    for (let i = 0; i < 2; i++) {
      zoom(2);
      vi.advanceTimersByTime(300);
      zoom(1);
      vi.advanceTimersByTime(1000);
    }
    expect(written).toEqual([LIMITED, ORIGINAL, LIMITED, ORIGINAL]);
  });

  it.each([1, 1.005, 0.995])('leaves the viewport alone at scale %d', scale => {
    mountZoomReset();
    zoom(scale);
    vi.advanceTimersByTime(1000);
    expect(written).toEqual([]);
  });

  it('changes the values even when the page already limits the zoom itself', () => {
    meta!.content = 'width=device-width, maximum-scale=1';
    written.length = 0;
    mountZoomReset();
    zoom(2);
    vi.advanceTimersByTime(1000);
    expect(written[1]).toBe('width=device-width, minimum-scale=2, maximum-scale=2');
    expect(meta!.content).toBe('width=device-width, maximum-scale=1');
  });

  it('recovers a page that was zoomed before mounting', () => {
    page.visualViewport!.scale = 2;
    mountZoomReset();
    vi.advanceTimersByTime(300);
    expect(written).toEqual([LIMITED]);
  });

  it('does not touch the viewport while two fingers are down, even if they rest', () => {
    mountZoomReset();
    touches('touchstart', 2);
    zoom(1.6);
    vi.advanceTimersByTime(5000);
    expect(written).toEqual([]);
    // A finger left on a joystick does not hold the recovery back
    touches('touchend', 1);
    vi.advanceTimersByTime(300);
    expect(written).toEqual([LIMITED]);
    touches('touchstart', 2);
    vi.advanceTimersByTime(5000);
    expect(written).toHaveLength(1);
    touches('touchcancel', 0);
    vi.advanceTimersByTime(1000);
    expect(written).toEqual([LIMITED, pinned(1.6), ORIGINAL]);
  });

  it('keeps the original content and tries again when the zoom changed before the restore', () => {
    mountZoomReset();
    zoom(2);
    vi.advanceTimersByTime(600);
    zoom(1.5);
    vi.advanceTimersByTime(5000);
    expect(written).toEqual([LIMITED, pinned(2), ORIGINAL, LIMITED, pinned(1.5), ORIGINAL]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps content the application sets during the recovery', () => {
    mountZoomReset();
    zoom(2);
    vi.advanceTimersByTime(300);
    meta!.content = 'width=600';
    vi.advanceTimersByTime(1000);
    expect(meta!.content).toBe('width=600');
  });

  it.each([300, 600])('restores the viewport and leaves no listeners or timers when disposed after %d ms', ms => {
    const guard = mountZoomReset(), viewport = page.visualViewport!;
    zoom(2);
    vi.advanceTimersByTime(ms);
    expect(meta!.content).not.toBe(ORIGINAL);
    guard.dispose();
    guard.dispose();
    expect(meta!.content).toBe(ORIGINAL);
    expect([...page.listeners, ...viewport.listeners]).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stays quiet without a visual viewport or a meta element', () => {
    meta = null;
    const guard = mountZoomReset();
    zoom(2);
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow();
    guard.dispose();
    page.visualViewport = null;
    mountZoomReset().dispose();
    expect(page.listeners).toEqual([]);
  });
});

describe('back guard', () => {
  type Entry = { state: unknown; href: string };
  let entries: Entry[], at: number, refuse: boolean;
  let activation: { isActive: boolean } | undefined;
  beforeEach(() => {
    entries = [{ state: null, href: '/game' }];
    at = 0;
    refuse = false;
    activation = { isActive: true };
    vi.stubGlobal('location', { get href() { return entries[at].href; } });
    vi.stubGlobal('navigator', { get userActivation() { return activation; } });
    vi.stubGlobal('history', {
      get state() { return entries[at].state; },
      pushState(state: unknown) {
        if (refuse) throw new Error('SecurityError');
        entries.splice(++at, Infinity, { state, href: entries[at - 1].href });
      },
    });
  });
  const travel = (by: number) => {
    at += by;
    page.emit('popstate');
  };

  it.each(['pointerdown', 'pointerup', 'keydown'])('arms on %s, absorbs one back and arms again', type => {
    const blocked = vi.fn(), guard = mountBackGuard({ marker: 'hold', blocked });
    expect([entries.length, guard.armed]).toEqual([1, false]);
    page.emit(type);
    page.emit(type);
    expect([entries.length, guard.armed]).toEqual([2, true]);
    travel(-1);
    expect([at, guard.armed]).toEqual([0, false]);
    expect(blocked).toHaveBeenCalledTimes(1);
    page.emit(type);
    expect([entries.length, guard.armed]).toEqual([2, true]);
    travel(-1);
    expect(blocked).toHaveBeenCalledTimes(2);
  });

  it('adds nothing without user activation, unless the browser cannot tell', () => {
    activation = { isActive: false };
    const guard = mountBackGuard({ marker: 'hold' });
    page.emit('pointerdown');
    expect(guard.armed).toBe(false);
    activation.isActive = true;
    page.emit('pointerup');
    expect(guard.armed).toBe(true);
    travel(-1);
    activation = undefined;
    page.emit('keydown');
    expect(guard.armed).toBe(true);
  });

  it('continues on a guard entry kept through a reload', () => {
    entries = [{ state: null, href: '/game' }, { state: { hold: true }, href: '/game' }];
    at = 1;
    const blocked = vi.fn(), guard = mountBackGuard({ marker: 'hold', blocked });
    page.emit('pointerdown');
    expect([entries.length, guard.armed]).toEqual([2, true]);
    travel(-1);
    expect(blocked).toHaveBeenCalledTimes(1);
  });

  it('keeps the state of the application in its entry', () => {
    entries[0].state = { route: 7 };
    mountBackGuard({ marker: 'hold' });
    page.emit('pointerdown');
    expect(entries.map(e => e.state)).toEqual([{ route: 7 }, { route: 7, hold: true }]);
  });

  it('does not report forward navigation or fragment links', () => {
    const blocked = vi.fn(), guard = mountBackGuard({ marker: 'hold', blocked });
    page.emit('pointerdown');
    entries.push({ state: null, href: '/game#help' });
    travel(1);
    expect(blocked).not.toHaveBeenCalled();
    travel(-1);
    expect([blocked.mock.calls.length, guard.armed]).toEqual([0, true]);
    travel(-1);
    expect(blocked).toHaveBeenCalledTimes(1);
    travel(1);
    expect([blocked.mock.calls.length, guard.armed]).toEqual([1, true]);
  });

  it('survives a refused entry and tries again on the next press', () => {
    const guard = mountBackGuard({ marker: 'hold' });
    refuse = true;
    expect(() => page.emit('pointerdown')).not.toThrow();
    expect(guard.armed).toBe(false);
    refuse = false;
    page.emit('pointerup');
    expect(guard.armed).toBe(true);
  });

  it('stops without navigating and leaves its entry behind', () => {
    const blocked = vi.fn(), guard = mountBackGuard({ marker: 'hold', blocked });
    page.emit('pointerdown');
    guard.dispose();
    guard.dispose();
    expect([entries.length, at]).toEqual([2, 1]);
    expect(page.listeners).toEqual([]);
    travel(-1);
    expect(blocked).not.toHaveBeenCalled();
  });
});

describe('edge swipe guard', () => {
  const surface = { name: 'surface' }, button = { name: 'button' };
  const owns = (target: unknown) => target === surface;
  const press = (clientX: number, target: object = surface, cancelable = true) => {
    const preventDefault = vi.fn();
    page.emit('touchstart', { cancelable, target, changedTouches: [{ clientX }], preventDefault });
    return preventDefault.mock.calls.length === 1;
  };

  it('prevents touches at both sides of the screen only', () => {
    mountEdgeSwipeGuard({ owns });
    expect([0, 24, 25, 200, 375, 376, 400].map(x => press(x))).toEqual([true, true, false, false, false, true, true]);
    page.visualViewport = null;
    expect([10, 200, 390].map(x => press(x))).toEqual([true, false, true]);
  });

  it('leaves elements outside the owned surfaces their clicks', () => {
    mountEdgeSwipeGuard({ owns });
    expect(press(5, button)).toBe(false);
    expect(press(5)).toBe(true);
  });

  it('measures the edge on the screen when the page is zoomed', () => {
    Object.assign(page.visualViewport!, { scale: 2, offsetLeft: 100, width: 200 });
    mountEdgeSwipeGuard({ owns });
    expect([5, 100, 112, 113, 287, 288, 300].map(x => press(x))).toEqual([true, true, true, false, false, true, true]);
  });

  it('can prevent the default: its listener is not passive', () => {
    mountEdgeSwipeGuard({ owns });
    expect(page.listeners.map(l => [l.type, l.options?.passive])).toEqual([['touchstart', false]]);
    expect(press(5, surface, false)).toBe(false);
  });

  it('takes its own edge width and rejects an invalid one', () => {
    mountEdgeSwipeGuard({ owns, edgePx: 40 });
    expect([40, 41].map(x => press(x))).toEqual([true, false]);
    for (const edgePx of [-1, NaN, Infinity]) expect(() => mountEdgeSwipeGuard({ owns, edgePx })).toThrow(RangeError);
  });

  it('works apart from the other guards and leaves nothing on disposal', () => {
    vi.stubGlobal('history', { state: null });
    const edge = mountEdgeSwipeGuard({ owns }), back = mountBackGuard({ marker: 'hold' });
    back.dispose();
    expect(press(5)).toBe(true);
    edge.dispose();
    edge.dispose();
    expect(page.listeners).toEqual([]);
  });
});

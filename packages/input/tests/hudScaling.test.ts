import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HudLayout, Size } from '../src/hud.js';
import { elementFrame, mountHudScaling } from '../src/hudKit.js';

/** Inline styles with priorities, longhand names only. */
class Style {
  readonly map = new Map<string, [value: string, priority: string]>();
  cssText = '';
  getPropertyValue(name: string) { return this.map.get(name)?.[0] ?? ''; }
  getPropertyPriority(name: string) { return this.map.get(name)?.[1] ?? ''; }
  setProperty(name: string, value: string, priority = '') { this.map.set(name, [value, priority]); }
  removeProperty(name: string) { this.map.delete(name); }
}

class Box {
  readonly style = new Style();
  readonly children: Box[] = [];
  parentElement: Box | null = null;
  offsetWidth = 0;
  offsetHeight = 0;
  rect = { left: 0, top: 0, width: 0, height: 0 };
  ownerDocument = { createElement: () => new Box() };
  get clientWidth() { return viewport.width; }
  get clientHeight() { return viewport.height; }
  get el() { return this as unknown as HTMLElement; }
  setAttribute() {}
  getBoundingClientRect() { return this.rect; }
  append(child: Box) {
    child.parentElement = this;
    this.children.push(child);
  }
  remove() {
    this.parentElement!.children.splice(this.parentElement!.children.indexOf(this), 1);
  }
}

let viewport: Size;
let observers: { run: () => void; targets: unknown[] }[];
beforeEach(() => {
  viewport = { width: 1200, height: 800 };
  observers = [];
  vi.stubGlobal('ResizeObserver', class {
    readonly entry: { run: () => void; targets: unknown[] };
    constructor(run: () => void) { observers.push(this.entry = { run, targets: [] }); }
    observe(target: unknown) { this.entry.targets.push(target); }
    disconnect() { this.entry.targets.length = 0; }
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function fixture() {
  const body = new Box(), root = new Box();
  body.append(root);
  const inline: [string, string, string][] = [['position', 'relative', ''], ['left', '3px', ''], ['width', '100%', 'important'], ['color', 'red', '']];
  for (const [name, value, priority] of inline) root.style.setProperty(name, value, priority);
  const before = [...root.style.map];
  const resize = (width: number, height: number) => {
    viewport = { width, height };
    for (const o of observers) if (o.targets.length) o.run();
  };
  return { body, root, resize, css: (name: string) => root.style.getPropertyValue(name), untouched: () => [...root.style.map].sort(), before: before.sort() };
}
const minimum = () => ({ width: 1000, height: 500 });

it('scales a root that is too small and follows the viewport in both directions', () => {
  const { root, resize, css, untouched, before } = fixture(), changed = vi.fn();
  const scaling = mountHudScaling(root.el, { minimum, changed });
  expect(untouched()).toEqual(before);
  expect(scaling.layout).toMatchObject({ scale: 1, width: 1200, height: 800 });
  resize(500, 400);
  expect(scaling.layout).toMatchObject({ scale: 0.5, width: 1000, height: 800 });
  expect([css('width'), css('height'), css('transform'), css('transform-origin')]).toEqual(['1000px', '800px', 'scale(0.5)', '0 0']);
  expect([css('--hud-width'), css('--hud-height'), css('--hud-scale')]).toEqual(['1000px', '800px', '0.5']);
  resize(800, 200);
  expect(css('transform')).toBe('scale(0.4)');
  expect(css('--hud-width')).toBe('2000px');
  const calls = changed.mock.calls.length;
  resize(800, 200);
  expect(changed).toHaveBeenCalledTimes(calls);
  resize(1000, 500);
  expect(untouched()).toEqual(before);
  expect(changed).toHaveBeenLastCalledWith(scaling.layout);
});

it('chooses the tier from the viewport and takes a new minimum on refresh', () => {
  const { root, resize, css, untouched, before } = fixture();
  let playing = true;
  const scaling = mountHudScaling(root.el, {
    minimum: ({ height }) => playing ? height <= 400 ? { width: 700, height: 300 } : { width: 1000, height: 600 } : null,
  });
  resize(500, 600);
  expect(css('--hud-scale')).toBe('0.5');
  resize(350, 400);
  expect(css('--hud-scale')).toBe('0.5');
  expect(css('--hud-width')).toBe('700px');
  playing = false;
  scaling.refresh();
  expect(scaling.layout).toBeNull();
  expect(untouched()).toEqual(before);
});

it('does not scale while the viewport has no size and recovers afterwards', () => {
  const { root, resize, css, untouched, before } = fixture(), ask = vi.fn(minimum);
  viewport = { width: 0, height: 0 };
  const scaling = mountHudScaling(root.el, { minimum: ask });
  expect(ask).not.toHaveBeenCalled();
  expect(scaling.layout).toBeNull();
  resize(500, 500);
  expect(css('transform')).toBe('scale(0.5)');
  resize(0, 500);
  expect(untouched()).toEqual(before);
  resize(500, 500);
  expect(css('transform')).toBe('scale(0.5)');
});

it('enlarges only when asked to', () => {
  const { root, css } = fixture();
  viewport = { width: 3000, height: 3000 };
  const layouts: (HudLayout | null)[] = [];
  mountHudScaling(root.el, { minimum, maxScale: 2, changed: l => layouts.push(l) });
  expect(css('transform')).toBe('scale(2)');
  expect(layouts).toHaveLength(1);
});

it('leaves no styles behind when the game disposes while it is asked for the minimum', () => {
  const { root, resize, untouched, before } = fixture();
  let leaving = false;
  const scaling = mountHudScaling(root.el, {
    minimum() {
      if (leaving) scaling.dispose();
      return minimum();
    },
  });
  leaving = true;
  resize(500, 400);
  expect(untouched()).toEqual(before);
});

it('removes its probe, observer and styles on disposal and when mounting fails', () => {
  const { body, root, resize, untouched, before } = fixture();
  viewport = { width: 500, height: 400 };
  const scaling = mountHudScaling(root.el, { minimum });
  expect(body.children).toHaveLength(2);
  scaling.dispose();
  scaling.dispose();
  expect(body.children).toEqual([root]);
  expect(observers[0].targets).toEqual([]);
  expect(untouched()).toEqual(before);
  resize(400, 400);
  scaling.refresh();
  expect(untouched()).toEqual(before);

  expect(() => mountHudScaling(root.el, { minimum: () => ({ width: 0, height: 5 }) })).toThrow(RangeError);
  expect(body.children).toEqual([root]);
  expect(() => mountHudScaling(root.el, { minimum, maxScale: 0 })).toThrow(RangeError);
  expect(() => mountHudScaling(new Box().el, { minimum })).toThrow('parent element');
});

it('converts between client and element coordinates with and without scaling', () => {
  const root = Object.assign(new Box(), { offsetWidth: 1000, offsetHeight: 800, rect: { left: 0, top: 0, width: 500, height: 200 } });
  const panel = Object.assign(new Box(), { offsetWidth: 200, offsetHeight: 80, rect: { left: 100, top: 50, width: 100, height: 20 } });
  root.append(panel);
  const frame = elementFrame(panel.el);
  expect(frame).toMatchObject({ scaleX: 0.5, scaleY: 0.25 });
  expect(frame.toLocal({ x: 200, y: 70 })).toEqual({ x: 200, y: 80 });
  expect(frame.toScreen({ x: 10, y: 20 })).toEqual({ x: 105, y: 55 });
  const back = frame.toScreen(frame.toLocal({ x: 137.3, y: -20.6 }));
  expect(back.x).toBeCloseTo(137.3);
  expect(back.y).toBeCloseTo(-20.6);
  // Layout sizes are rounded: 10.4 wide is reported as 10, but nothing here is scaled by 1.04
  const page = Object.assign(new Box(), { offsetWidth: 1000, offsetHeight: 800, rect: { left: 0, top: 0, width: 1000, height: 800 } });
  const label = Object.assign(new Box(), { offsetWidth: 10, offsetHeight: 20, rect: { left: 0, top: 0, width: 10.4, height: 20 } });
  page.append(label);
  expect(elementFrame(label.el).toLocal({ x: 500, y: 0 }).x).toBeCloseTo(500);
  Object.assign(label, { offsetWidth: 11, rect: { left: 0, top: 0, width: 10.5, height: 20 } });
  expect(elementFrame(label.el).scaleX).toBeCloseTo(1);
  // A control scaled on its own keeps its own ratio
  const pressed = Object.assign(new Box(), { offsetWidth: 100, offsetHeight: 40, rect: { left: 0, top: 0, width: 90, height: 36 } });
  page.append(pressed);
  expect(elementFrame(pressed.el).scaleX).toBeCloseTo(0.9);
  // An empty marker inherits the scale of the elements around it
  const marker = Object.assign(new Box(), { rect: { left: 120, top: 60, width: 0, height: 0 } });
  panel.append(marker);
  expect(elementFrame(marker.el).toLocal({ x: 130, y: 70 })).toEqual({ x: 20, y: 40 });
  const plain = elementFrame(Object.assign(new Box(), { offsetWidth: 50, offsetHeight: 40, rect: { left: 7, top: 9, width: 50, height: 40 } }).el);
  expect(plain.toLocal({ x: 17, y: 19 })).toEqual({ x: 10, y: 10 });
});

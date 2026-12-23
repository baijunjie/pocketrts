import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { placeTooltip } from '../src/hud.js';
import { mountActionMenu, mountCards, mountHorizontalScroll, mountTooltips, type CardIntent } from '../src/hudKit.js';

function send(target: EventTarget, type: string, fields: Record<string, unknown> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}

class Control extends EventTarget {
  parentElement?: Control;
  children: Control[] = [];
  dataset: Record<string, string> = {};
  style = { touchAction: 'auto' };
  attrs = new Map<string, string>();
  classes = new Set<string>();
  classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name) };
  disabled = false;
  hidden = false;
  textContent = '';
  offsetWidth = 80;
  offsetHeight = 20;
  left = 50;
  top = 20;
  scale = 1;
  captured: number | null = null;
  ownerDocument!: EventTarget;
  get el() { return this as unknown as HTMLElement; }
  get isConnected(): boolean { return !this.parentElement || this.parentElement.isConnected; }
  setPointerCapture(id: number) { this.captured = id; }
  hasPointerCapture(id: number) { return this.captured === id; }
  releasePointerCapture() { this.captured = null; }
  getBoundingClientRect() {
    const { left, top, scale } = this, width = this.offsetWidth * scale, height = this.offsetHeight * scale;
    return { left, top, width, height, right: left + width, bottom: top + height };
  }
  contains(node: Control | null): boolean { return !!node && (this === node || this.contains(node.parentElement ?? null)); }
  matches(selector: string) { return selector === ':focus-visible'; }
  closest() { return this; }
  querySelectorAll() { return this.children.filter(c => c.disabled && c.dataset.tooltip); }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  append(child: Control) {
    child.remove();
    child.parentElement = this;
    this.children.push(child);
  }
  remove() {
    if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
    this.parentElement = undefined;
  }
}

function fixture() {
  const win = new EventTarget();
  const root = Object.assign(new Control(), { offsetWidth: 400, offsetHeight: 240, scale: 0.5 });
  const button = new Control();
  root.append(button);
  button.dataset.tooltip = 'Inspect';
  const doc = Object.assign(new EventTarget(), {
    defaultView: win, activeElement: button, hit: button as Control | null,
    documentElement: { clientWidth: 300, clientHeight: 200 },
    createElement: () => new Control(), elementFromPoint: (): Control | null => doc.hit,
  });
  root.ownerDocument = doc;
  const fire = (target: EventTarget, type: string, x = 60, id = 1, extra: Record<string, unknown> = {}) =>
    send(target, type, { pointerId: id, pointerType: 'touch', button: 0, buttons: type === 'pointerup' ? 0 : 1,
      isPrimary: true, target: button, clientX: x, clientY: 30, ...extra });
  return { root, button, doc, win, fire };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('flips around the whole anchor and keeps an oversized tooltip inside the available corner', () => {
  const bounds = { width: 300, height: 200 }, anchor = { x: 270, y: 150, width: 30, height: 50 };
  const label = { width: 80, height: 24 };
  const normal = placeTooltip(anchor, label, bounds);
  expect(normal.x + label.width).toBeLessThan(anchor.x);
  expect(normal.y + label.height).toBeLessThan(anchor.y);
  expect(placeTooltip(anchor, { width: 500, height: 300 }, bounds)).toMatchObject({ x: 0, y: 0 });
});

it('shows the disabled explanation under a scaled pointer and transfers only its own ARIA token on redraw', () => {
  const { root, doc, fire, button } = fixture();
  const tips = mountTooltips(root.el, { key: s => s.dataset.id });
  button.disabled = true;
  button.dataset.id = 'inspect';
  button.setAttribute('aria-describedby', 'help');
  doc.hit = root;
  fire(doc, 'pointerover', 60, 1, { pointerType: 'mouse', buttons: 0 });
  vi.advanceTimersByTime(399);
  expect(tips.element.hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(tips.element.textContent).toBe('Inspect');
  expect(tips.element.style.transform).toBe('translate(28px, 28px)');
  expect(button.getAttribute('aria-describedby')).toBe('help ' + tips.element.id);
  button.remove();
  const next = new Control();
  next.dataset = { id: 'inspect', tooltip: 'Updated' };
  root.append(next);
  doc.hit = next;
  vi.advanceTimersByTime(150);
  expect(button.getAttribute('aria-describedby')).toBe('help');
  expect(tips.element.textContent).toBe('Updated');
  expect(next.getAttribute('aria-describedby')).toBe(tips.element.id);
  next.setAttribute('aria-describedby', 'details');
  tips.refresh();
  expect(next.getAttribute('aria-describedby')).toBe('details ' + tips.element.id);
  tips.dispose();
  tips.dispose();
  expect(next.getAttribute('aria-describedby')).toBe('details');
  expect(root.children).toEqual([next]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['lostpointercapture', 'pointercancel'])('clears a redrawn hold on %s', type => {
  const { root, doc, fire, button } = fixture();
  const tips = mountTooltips(root.el, { key: () => 'stable' });
  fire(doc, 'pointerdown');
  vi.advanceTimersByTime(500);
  button.remove();
  const next = doc.hit = new Control();
  next.dataset.tooltip = 'Updated';
  root.append(next);
  tips.refresh();
  expect(next.getAttribute('aria-describedby')).toBe(tips.element.id);
  fire(doc, type);
  expect(tips.element.hidden).toBe(true);
  expect(next.getAttribute('aria-describedby')).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  tips.dispose();
});

it('switches from keyboard to touch, consumes a held release and blocks only the matching compatibility click', () => {
  const { root, doc, button, win, fire } = fixture();
  const tips = mountTooltips(root.el, { key: s => s.dataset.id });
  send(doc, 'focusin', { target: button });
  expect(tips.element.hidden).toBe(false);
  send(doc, 'focusout');
  expect(tips.element.hidden).toBe(true);
  fire(doc, 'pointerdown');
  send(doc, 'focusin', { target: button });
  expect(tips.element.hidden).toBe(true);
  vi.advanceTimersByTime(500);
  expect(tips.element.hidden).toBe(false);
  send(win, 'keydown', { key: 'Escape' });
  expect(tips.element.hidden).toBe(true);
  expect(fire(win, 'pointerup').defaultPrevented).toBe(true);
  expect(fire(doc, 'click', 60, 1, { detail: 0 }).defaultPrevented).toBe(false);
  expect(fire(doc, 'click', 60, 1, { detail: 1 }).defaultPrevented).toBe(true);
  fire(doc, 'pointerdown');
  button.dataset.id = 'different';
  vi.advanceTimersByTime(500);
  expect(tips.element.hidden).toBe(true);
  expect(fire(win, 'pointerup').defaultPrevented).toBe(true);
  tips.dispose();
});

it('lets a held card take over the release, projects again on refresh and commits at the final client point', () => {
  const { root, doc, win, fire, button } = fixture();
  let offset = 4;
  const events: CardIntent<string, number>[] = [];
  const deck = mountCards<string, number>(root.el, {
    resolve: () => ({ element: button.el, value: 'scout', hold: true, drag: true, pressedClass: 'hot' }),
    project: at => at.x < 80 ? null : at.x - offset, intent: e => events.push(e),
  });
  const tips = mountTooltips(root.el, { blocked: () => deck.dragging });
  fire(doc, 'pointerdown');
  fire(root, 'pointerdown');
  fire(root, 'pointerdown', 70, 2);
  fire(root, 'pointercancel', 70, 2);
  expect(root.captured).toBe(1);
  vi.advanceTimersByTime(500);
  expect(tips.element.hidden).toBe(false);
  expect(button.classes.has('hot')).toBe(false);
  fire(root, 'pointermove', 70);
  expect(events.at(-1)).toMatchObject({ kind: 'preview', drop: null });
  fire(root, 'pointermove', 90);
  expect(events.at(-1)).toMatchObject({ kind: 'preview', drop: 86 });
  offset = 6;
  deck.refresh();
  expect(events.at(-1)).toMatchObject({ kind: 'preview', drop: 84 });
  expect(fire(win, 'pointerup', 92).defaultPrevented).toBe(false);
  expect(tips.element.hidden).toBe(true);
  fire(root, 'pointerup', 92);
  expect(events.map(e => e.kind)).toEqual(['hold', 'drag-start', 'preview', 'preview', 'preview', 'end', 'drop']);
  expect(events.at(-1)).toMatchObject({ pointer: 1, drop: 86 });
  expect(root.captured).toBeNull();
  tips.dispose();
  deck.dispose();
});

it('handles virtual capture when only the event router knows the locked mouse id', () => {
  const { root, doc, button, fire } = fixture();
  Object.assign(doc, { pointerLockElement: root });
  root.hasPointerCapture = () => false;
  const intent = vi.fn();
  const cards = mountCards(root.el, { resolve: () => ({ element: button.el, value: 1, drag: true }), intent });
  const sendMouse = (type: string, x: number) => fire(root, type, x, 1, { pointerType: 'mouse' });
  sendMouse('pointerdown', 0);
  sendMouse('pointermove', 50);
  sendMouse('pointerup', 60);
  expect(intent.mock.calls.map(([e]) => e.kind)).toEqual(['drag-start', 'preview', 'end', 'drop']);
  root.setPointerCapture = () => { throw new DOMException('Pointer ended', 'NotFoundError'); };
  sendMouse('pointerdown', 0);
  expect(cards.active).toBe(false);
  cards.dispose();
});

it('pairs by card and pointer kind across finger ids, interrupting pairs on outside presses and keys', () => {
  const { root, win, button, fire } = fixture();
  const actions: string[] = [];
  const deck = mountCards(root.el, {
    resolve: () => ({ element: button.el, value: 1, doubleTap: true }),
    intent: e => { if (e.kind !== 'end') actions.push(e.kind); },
  });
  const tap = (id: number, pointerType = 'touch') => {
    fire(root, 'pointerdown', 60, id, { pointerType });
    fire(root, 'pointerup', 60, id, { pointerType });
  };
  tap(1);
  vi.advanceTimersByTime(300);
  tap(2);
  tap(3);
  tap(4, 'mouse');
  send(win, 'pointerdown', { target: new Control() });
  tap(4, 'mouse');
  send(win, 'keydown', { key: 'a' });
  tap(4, 'mouse');
  vi.advanceTimersByTime(301);
  tap(4, 'mouse');
  expect(actions).toEqual(['tap', 'double-tap', 'tap', 'tap', 'tap', 'tap', 'tap']);
  deck.dispose();
});

it.each(['blur', 'pointerlockchange', 'pointercancel', 'lostpointercapture', 'remove', 'dispose'])(
  'clears holds, capture and previews on %s without committing the stale release', reason => {
    const { root, win, doc, button, fire } = fixture();
    const actions: string[] = [];
    const deck = mountCards(root.el, {
      resolve: () => ({ element: button.el, value: 1, hold: true, drag: true, pressedClass: 'hot' }),
      intent: e => actions.push(e.kind),
    });
    const tips = mountTooltips(root.el);
    fire(doc, 'pointerdown');
    fire(root, 'pointerdown');
    if (reason === 'blur' || reason === 'pointerlockchange') {
      vi.advanceTimersByTime(500);
      expect(tips.element.hidden).toBe(false);
      fire(root, 'pointermove', 90);
      send(reason === 'blur' ? win : doc, reason);
      expect(tips.element.hidden).toBe(true);
      expect(fire(win, 'pointerup').defaultPrevented).toBe(false);
    } else if (reason === 'remove') button.remove();
    else if (reason === 'dispose') deck.dispose();
    else {
      fire(doc, reason);
      fire(root, reason);
      expect(vi.getTimerCount()).toBe(0);
    }
    vi.advanceTimersByTime(500);
    fire(root, 'pointerup');
    expect(actions.at(-1)).toBe('end');
    expect(actions.filter(a => ['tap', 'double-tap', 'drop'].includes(a))).toEqual([]);
    expect(root.captured).toBeNull();
    expect(button.classes.has('hot')).toBe(false);
    expect(deck.active).toBe(false);
    tips.dispose();
    deck.dispose();
    deck.dispose();
    expect(root.style.touchAction).toBe('auto');
    expect(vi.getTimerCount()).toBe(0);
  });

it('does not resurrect a cancelled press or schedule work after disposal inside application callbacks', () => {
  const { root, doc, fire, button } = fixture();
  const tips = mountTooltips(root.el, { render() { tips.dispose(); } });
  const events: string[] = [];
  const deck = mountCards(root.el, {
    resolve: () => ({ element: button.el, value: 1, drag: true }),
    intent(e) {
      events.push(e.kind);
      if (e.kind === 'preview') deck.refresh();
      if (e.kind === 'end') deck.dispose();
    },
  });
  fire(doc, 'pointerdown');
  vi.advanceTimersByTime(500);
  expect(button.getAttribute('aria-describedby')).toBeNull();
  fire(root, 'pointerdown');
  fire(root, 'pointermove', 100);
  fire(root, 'pointerup', 110);
  fire(root, 'pointerdown');
  expect(events).toEqual(['drag-start', 'preview', 'end']);
  expect(root.captured).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('converts only the dominant wheel axis, keeps pinch free and scrolls by scaled card drag without a tap', () => {
  const { root, button, fire } = fixture();
  const row = Object.assign(root, { scrollLeft: 0, scrollWidth: 500, clientWidth: 100 });
  const edges = vi.fn(), intent = vi.fn();
  const scroll = mountHorizontalScroll(row.el, { edges, linePx: 20 });
  expect(edges).toHaveBeenCalledWith({ overflow: true, atStart: true, atEnd: false });
  const stopPropagation = vi.fn();
  const wheel = (deltaX: number, deltaY: number, deltaMode = 0, ctrlKey = false) =>
    send(row, 'wheel', { deltaX, deltaY, deltaMode, ctrlKey, stopPropagation }).defaultPrevented;
  expect(wheel(1, 2, 1)).toBe(true);
  expect(wheel(1, 0.5, 2)).toBe(true);
  expect(wheel(-10, 5)).toBe(true);
  expect(wheel(1, 5, 0, true)).toBe(false);
  expect(stopPropagation).toHaveBeenCalledTimes(3);
  expect(row.scrollLeft).toBe(130);
  const deck = mountCards(row.el, {
    resolve: () => ({ element: button.el, value: 1, scroll, hold: true }), intent,
  });
  fire(row, 'pointerdown');
  fire(row, 'pointermove', 40);
  expect(scroll.left).toBe(170);
  fire(row, 'pointerup', 40);
  expect(intent.mock.calls.map(([e]) => e.kind)).toEqual(['end']);
  row.scrollLeft = 399.5;
  send(row, 'scroll');
  expect(edges).toHaveBeenLastCalledWith({ overflow: true, atStart: false, atEnd: true });
  row.scrollWidth = 100;
  scroll.refresh();
  expect(edges).toHaveBeenLastCalledWith({ overflow: false, atStart: true, atEnd: true });
  expect(wheel(0, 20)).toBe(false);
  deck.dispose();
  scroll.dispose();
  row.scrollWidth = 500;
  expect(wheel(0, 20)).toBe(false);
});

it('aborts immediately when a captured card is replaced and accepts the replacement on the next mouse press', () => {
  let mutation!: () => void;
  const disconnect = vi.fn();
  vi.stubGlobal('MutationObserver', class {
    constructor(notify: () => void) { mutation = notify; }
    observe() {}
    disconnect = disconnect;
  });
  const { root, button, fire } = fixture();
  const actions: string[] = [];
  const deck = mountCards(root.el, {
    resolve: e => ({ element: e.target as HTMLElement, value: 1, drag: true, hold: true }),
    intent: e => actions.push(e.kind),
  });
  fire(root, 'pointerdown', 60, 4, { pointerType: 'mouse' });
  button.remove();
  const next = new Control();
  root.append(next);
  mutation();
  expect(deck.active).toBe(false);
  expect(root.captured).toBeNull();
  expect(disconnect).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  const mouse = { pointerType: 'mouse', target: next };
  fire(root, 'pointerup', 60, 4, mouse);
  fire(root, 'pointerdown', 60, 4, mouse);
  fire(root, 'pointerup', 60, 4, mouse);
  expect(actions).toEqual(['end', 'end', 'tap']);
  deck.dispose();
});

it('keeps a pending tooltip out of a new pointer-lock session and releases a fresh hover on cancellation', () => {
  const { root, doc, win, fire } = fixture();
  const tips = mountTooltips(root.el);
  fire(doc, 'pointerdown');
  send(doc, 'pointerlockchange');
  expect(vi.getTimerCount()).toBe(0);
  expect(fire(win, 'pointerup', 60, 1, { pointerType: 'mouse' }).defaultPrevented).toBe(false);
  fire(doc, 'pointermove', 60, 1, { buttons: 0, pointerType: 'mouse' });
  vi.advanceTimersByTime(400);
  expect(tips.element.hidden).toBe(false);
  fire(doc, 'pointercancel', 60, 1, { pointerType: 'mouse' });
  expect(tips.element.hidden).toBe(true);
  tips.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels projection reentry and treats a chord or Escape as a single aborted drag', () => {
  const { root, button, win, fire } = fixture();
  const actions: string[] = [];
  let reject = false;
  const deck = mountCards(root.el, {
    resolve: () => ({ element: button.el, value: 1, drag: true }),
    project(at) {
      if (reject) deck.cancel();
      return at;
    },
    intent: e => actions.push(e.kind),
  });
  for (const reason of ['chord', 'escape', 'cancel']) {
    fire(root, 'pointerdown', 60, 1, { pointerType: 'mouse' });
    fire(root, 'pointermove', 100);
    if (reason === 'escape') expect(send(win, 'keydown', { key: 'Escape' }).defaultPrevented).toBe(true);
    if (reason === 'chord') fire(root, 'pointermove', 100, 1, { buttons: 3 });
    reject = reason === 'cancel';
    fire(root, 'pointerup', 100);
    expect(root.captured).toBeNull();
  }
  expect(actions.filter(kind => kind === 'end')).toHaveLength(3);
  expect(actions).not.toContain('drop');
  deck.dispose();
});

function menuFixture(closed?: () => void) {
  const { root, button: anchor, doc, win, fire } = fixture();
  const panel = Object.assign(new Control(), {
    ownerDocument: doc, hidden: true, offsetHeight: 100, offsetWidth: 150, clientHeight: 100,
    scrollHeight: 100, scrollTop: 0, focus() { doc.activeElement = panel; },
  });
  root.append(panel);
  anchor.top = 120;
  anchor.scale = 0.5;
  anchor.el.focus = () => { doc.activeElement = anchor; };
  function add(key: string) {
    const b = Object.assign(new Control(), { key, offsetTop: 0 });
    b.el.focus = () => { doc.activeElement = b; };
    panel.append(b);
    return b;
  }
  const a = add('a'), b = add('b');
  let rows = [a, b], price = 10;
  let rebuild = false;
  const render = vi.fn(() => {
    if (rebuild) {
      a.remove();
      rows = [b, add('a')];
      rebuild = false;
    }
    return rows.map(row => ({ key: row.key, button: row.el as HTMLButtonElement, value: row.key + price }));
  });
  const activate = vi.fn();
  const menu = mountActionMenu<string>(root.el, panel.el, { render, activate, closed, outside: () => 'consume' });
  menu.open(anchor.el);
  const down = (target = a, id = 1) => fire(panel, 'pointerdown', 60, id, { target });
  const up = (target = a, id = 1) => {
    doc.hit = target;
    fire(win, 'pointerup', 60, id, { target: a });
  };
  const keyDown = (target = a, key = ' ', repeat = false) => send(panel, 'keydown', { target, key, repeat });
  const keyUp = (key = ' ') => send(win, 'keyup', { target: doc.activeElement, key });
  const click = (target = a, detail = 0) => send(panel, 'click', { target, detail });
  return { menu, root, panel, anchor, a, b, render, activate, doc, win, fire, down, up, keyDown, keyUp, click,
    update(next: number) { price = next; menu.refresh(); },
    replace() { rebuild = true; menu.refresh(); return rows[1]; } };
}

it('locks the pressed snapshot and placement across refresh, other touches, outside presses and invalidation', () => {
  const m = menuFixture();
  const before = m.panel.el.style.transform;
  m.down();
  m.anchor.left += 100;
  m.update(20);
  expect(m.render).toHaveBeenCalledTimes(1);
  expect(m.panel.el.style.transform).toBe(before);
  expect(m.menu.open(m.b.el)).toBe(false);
  m.down(m.b, 2);
  m.up(m.b, 2);
  m.click(m.b, 1);
  expect(m.fire(m.win, 'pointerdown', 120, 3, { target: m.root }).defaultPrevented).toBe(false);
  m.menu.invalidate();
  m.click(m.b);
  m.keyDown(m.b);
  m.keyUp();
  expect(m.activate).not.toHaveBeenCalled();
  m.up();
  m.click(m.a, 1);
  m.click();
  expect(m.activate.mock.calls).toEqual([['a10', true]]);
  expect(m.menu.visible).toBe(false);
});

it.each(['key', 'pointer'])('settles simultaneous holds exactly once when %s confirms first', first => {
  const m = menuFixture();
  m.keyDown(m.b);
  m.down();
  m.update(20);
  m.a.el.focus();
  if (first === 'key') m.keyUp();
  m.up();
  m.keyUp();
  expect(m.activate.mock.calls).toEqual([[first === 'key' ? 'b10' : 'a10', false]]);
});

it('leaving and returning never buys refreshed contents, including after an asynchronous redraw', async () => {
  const m = menuFixture();
  m.down();
  m.fire(m.win, 'pointermove', 300);
  await Promise.resolve();
  m.update(25);
  expect(m.render).toHaveBeenCalledTimes(2);
  m.fire(m.win, 'pointermove', 75);
  m.up();
  m.click(m.a, 1);
  expect(m.activate).not.toHaveBeenCalled();
  m.down();
  m.up(m.b);
  expect(m.activate).not.toHaveBeenCalled();
  m.down();
  m.up();
  expect(m.activate.mock.calls).toEqual([['a25', false]]);
});

it.each(['pointercancel', 'lostpointercapture', 'blur', 'chord', 'pointerleave', 'pointerlockchange', 'visibilitychange'])(
  'drops an invalidated hold on %s, including a late release', reason => {
    const m = menuFixture();
    m.down();
    m.menu.invalidate();
    if (reason === 'chord') m.fire(m.win, 'pointermove', 60, 1, { buttons: 3 });
    else if (reason === 'visibilitychange' || reason === 'pointerlockchange') {
      Object.assign(m.doc, { hidden: reason === 'visibilitychange' });
      send(m.doc, reason);
    } else m.fire(reason === 'pointerleave' ? m.panel : m.win, reason);
    expect(m.menu.visible).toBe(false);
    m.up();
    expect(m.activate).not.toHaveBeenCalled();
  },
);

it('locks Space across a focus change, ignores repeats and cancels on Tab without stealing focus', () => {
  const m = menuFixture();
  m.a.el.focus();
  m.keyDown();
  m.b.el.focus();
  expect(m.keyDown(m.b, 'Enter').defaultPrevented).toBe(true);
  m.keyUp('Enter');
  m.update(50);
  m.keyUp();
  expect(m.activate.mock.calls).toEqual([['a10', false]]);
  expect(m.doc.activeElement).toBe(m.anchor);
  m.menu.open(m.anchor.el, true);
  m.keyDown();
  m.menu.invalidate();
  send(m.win, 'keydown', { key: 'Tab' });
  m.keyUp();
  expect(m.menu.visible).toBe(false);
  expect(m.activate).toHaveBeenCalledTimes(1);
});

it('keeps focus by key, parks it on the panel when disabled and accepts a screen-reader click', () => {
  const m = menuFixture();
  m.a.el.focus();
  const replacement = m.replace();
  m.update(20);
  expect(m.doc.activeElement).toBe(replacement);
  replacement.disabled = true;
  m.update(30);
  expect(m.doc.activeElement).toBe(m.panel);
  m.down(replacement);
  expect(m.menu.held).toBe(false);
  m.click(replacement);
  m.click(m.b);
  expect(m.activate.mock.calls).toEqual([['b30', false]]);
});

it('reveals a clipped action before Enter can confirm and preserves scrolling through relayout', () => {
  const m = menuFixture();
  Object.assign(m.panel, { offsetHeight: 320, scrollHeight: 320, clientHeight: 184 });
  m.b.offsetTop = 240;
  m.update(20);
  expect(m.panel.el.style.maxHeight).toBe('184px');
  expect(m.keyDown(m.b, 'Enter').defaultPrevented).toBe(true);
  expect(m.panel.scrollTop).toBe(79);
  expect(m.keyDown(m.b, 'Enter', true).defaultPrevented).toBe(true);
  m.keyUp('Enter');
  m.panel.offsetHeight = 150;
  m.menu.refresh();
  m.panel.scrollTop = 0;
  m.panel.offsetHeight = 320;
  m.menu.refresh();
  expect(m.panel.scrollTop).toBe(79);
  expect(m.activate).not.toHaveBeenCalled();
  expect(m.keyDown(m.b, 'Enter').defaultPrevented).toBe(false);
  m.click(m.b);
  expect(m.activate.mock.calls).toEqual([['b20', false]]);
});

it('clamps a scaled menu, consumes outside dismissal, restores focus on Escape and disposes while held', () => {
  const m = menuFixture();
  m.anchor.left = 240;
  m.menu.refresh();
  expect(m.panel.el.style.transform).toBe('translate(242px, 92px)');
  expect(m.fire(m.win, 'pointerdown', 1, 4, { target: m.root }).defaultPrevented).toBe(true);
  expect(m.menu.visible).toBe(false);
  m.menu.open(m.anchor.el, true);
  send(m.win, 'keydown', { key: 'Escape' });
  expect(m.doc.activeElement).toBe(m.anchor);
  m.menu.open(m.anchor.el);
  m.down();
  m.menu.dispose();
  m.menu.dispose();
  m.up();
  expect(m.menu.open(m.anchor.el)).toBe(false);
  expect(m.panel.hidden).toBe(true);
  expect(m.activate).not.toHaveBeenCalled();
});

it('leaves a separate dismiss button focused and keyboard operable across refreshes', () => {
  const m = menuFixture();
  const dismiss = new Control();
  m.panel.append(dismiss);
  m.doc.activeElement = dismiss;
  m.update(20);
  expect(m.doc.activeElement).toBe(dismiss);
  expect(send(m.panel, 'keydown', { key: 'Enter', target: dismiss }).defaultPrevented).toBe(false);
  expect(m.menu.held).toBe(false);
  expect(m.activate).not.toHaveBeenCalled();
});

it('keeps the keyboard tip when scrolling crosses a stationary mouse, then follows actual movement', () => {
  const { doc, root, fire, button } = fixture();
  const other = new Control();
  other.dataset.tooltip = 'Another card';
  root.append(other);
  const tips = mountTooltips(root.el);
  send(doc, 'focusin', { target: button });
  doc.hit = other;
  fire(doc, 'pointerover', 70, 1, { target: other, pointerType: 'mouse', buttons: 0 });
  vi.advanceTimersByTime(500);
  expect(tips.element.textContent).toBe('Inspect');
  expect(button.getAttribute('aria-describedby')).toBe(tips.element.id);
  fire(doc, 'pointermove', 75, 1, { target: other, pointerType: 'mouse', buttons: 0, movementX: 5 });
  vi.advanceTimersByTime(500);
  expect(tips.element.textContent).toBe('Another card');
  tips.dispose();
});

it.each(['pointercancel', 'pointerleave', 'Tab', 'both'])('applies the latest deferred refresh after %s', reason => {
  const m = menuFixture();
  if (reason !== 'Tab') m.down();
  if (reason === 'Tab' || reason === 'both') m.keyDown();
  m.update(20);
  m.update(30);
  if (reason === 'pointerleave') m.fire(m.panel, 'pointerleave');
  else if (reason !== 'Tab') m.fire(m.win, 'pointercancel');
  if (reason === 'Tab' || reason === 'both') {
    expect(m.render).toHaveBeenCalledTimes(1);
    send(m.win, 'keydown', { key: 'Tab' });
  }
  expect(m.render).toHaveBeenCalledTimes(2);
  m.down();
  m.up();
  expect(m.activate.mock.calls).toEqual([['a30', false]]);
});

it('does not reopen a disposed menu when replacing an open one', () => {
  const m = menuFixture(() => m.menu.dispose());
  expect(m.menu.open(m.anchor.el)).toBe(false);
  expect(m.menu.visible).toBe(false);
  expect(m.panel.hidden).toBe(true);
});

it('returns focus on Escape after Tab moves outside the panel', () => {
  const m = menuFixture();
  m.menu.open(m.anchor.el, true);
  send(m.win, 'keydown', { key: 'Tab' });
  m.doc.activeElement = m.root;
  send(m.win, 'keydown', { key: 'Escape' });
  expect(m.doc.activeElement).toBe(m.anchor);
});

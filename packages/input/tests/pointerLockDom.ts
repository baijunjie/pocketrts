import { vi } from 'vitest';

type Fn = (e: Event) => void;
interface Entry { type: string; fn: Fn; capture: boolean }

/** Event target with browser propagation (window, document, ancestors), which Node's own does not have. */
class FakeNode {
  parent: FakeNode | null = null;
  readonly entries: Entry[] = [];

  addEventListener(type: string, fn: Fn, options: boolean | AddEventListenerOptions = {}): void {
    const { capture = false, signal } = typeof options === 'boolean' ? { capture: options } : options;
    if (signal?.aborted) return;
    const entry = { type, fn, capture };
    this.entries.push(entry);
    signal?.addEventListener('abort', () => { this.entries.splice(this.entries.indexOf(entry), 1); });
  }

  removeEventListener(type: string, fn: Fn, options: boolean | AddEventListenerOptions = {}): void {
    const capture = typeof options === 'boolean' ? options : !!options.capture;
    const at = this.entries.findIndex(l => l.type === type && l.fn === fn && l.capture === capture);
    if (at >= 0) this.entries.splice(at, 1);
  }

  dispatchEvent(event: Event): boolean {
    const path: FakeNode[] = [];
    for (let n: FakeNode | null = this; n; n = n.parent) path.push(n);
    let stopped = false, immediate = false;
    Object.defineProperties(event, {
      target: { value: this, configurable: true },
      stopPropagation: { value: () => { stopped = true; }, configurable: true },
      stopImmediatePropagation: { value: () => { stopped = immediate = true; }, configurable: true },
    });
    const run = (node: FakeNode, capture: boolean) => {
      for (const l of [...node.entries]) {
        if (!immediate && l.type === event.type && l.capture === capture) l.fn(event);
      }
    };
    for (const node of [...path].reverse()) if (!stopped) run(node, true);
    for (const node of path) if (!stopped && (event.bubbles || node === this)) run(node, false);
    return !event.defaultPrevented;
  }
}

/** Browsers know no synthetic pointer, so the native capture methods throw. */
class NativeElement extends FakeNode {
  setPointerCapture(_id: number): void { throw new Error('NotFoundError'); }
  hasPointerCapture(_id: number): boolean { return false; }
  releasePointerCapture(_id: number): void { throw new Error('NotFoundError'); }
}

export class FakeElement extends NativeElement {
  readonly nodeType = 1;
  readonly style: Record<string, string> = {};
  readonly classes = new Set<string>();
  readonly classList = {
    add: (c: string) => { this.classes.add(c); },
    remove: (c: string) => { this.classes.delete(c); },
    contains: (c: string) => this.classes.has(c),
  };
  disabled = false;
  isConnected = true;
  clientWidth = 100;
  clientHeight = 100;
  scrollHeight = 100;
  scrollTop = 0;
  scrollLeft = 0;
  focus = vi.fn();

  constructor(readonly name: string, readonly ownerDocument: FakeDocument, parent: FakeNode) {
    super();
    this.parent = parent;
  }
  get parentElement(): FakeElement | null { return this.parent instanceof FakeElement ? this.parent : null; }
  /** Buttons are the only focusable or disabled elements here. */
  closest(selector: string): FakeElement | null {
    if (this.name.startsWith('button') && (!selector.includes(':disabled') || this.disabled)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  getBoundingClientRect() { return { left: 0, top: 0, width: 1000, height: 800 }; }
  scrollBy({ top = 0 }: { top?: number }): void {
    this.scrollTop = Math.min(this.scrollHeight - this.clientHeight, Math.max(0, this.scrollTop + top));
  }
}

class FakeDocument extends FakeNode {
  pointerLockElement: unknown = null;
  fullscreenElement: unknown = null;
  activeElement: unknown = null;
  documentElement!: FakeElement;
  body!: FakeElement;
  get scrollingElement() { return this.documentElement; }
  elementFromPoint = (_x: number, _y: number): FakeElement | null => null;
  exitPointerLock = vi.fn(() => this.settle(null));
  constructor(readonly defaultView: FakeNode) {
    super();
    this.parent = defaultView;
  }
  /** The browser's answer: lock to the element, or release with null. */
  settle(element: unknown): void {
    this.pointerLockElement = element;
    this.dispatchEvent(new Event('pointerlockchange'));
  }
}

class FakeMouseEvent extends Event {
  constructor(type: string, init: Record<string, unknown> = {}) {
    super(type, init);
    for (const [k, value] of Object.entries(init)) {
      if (!(k in this)) Object.defineProperty(this, k, { value, configurable: true });
    }
  }
}

export function fakePage() {
  vi.stubGlobal('PointerEvent', FakeMouseEvent);
  vi.stubGlobal('MouseEvent', FakeMouseEvent);
  vi.stubGlobal('WheelEvent', class extends FakeMouseEvent {
    constructor(type: string, init: Record<string, unknown>) {
      super(type, init);
      Object.defineProperty(this, 'wheelDeltaY', { value: -3 * (init.deltaY as number), configurable: true });
    }
  });
  vi.stubGlobal('getComputedStyle', (el: FakeElement) => ({ overflowY: 'visible', overflowX: 'visible', ...el.style }));
  let frames: (() => void)[] = [];
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => frames.push(fn));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
  const keyboard = { lock: vi.fn(async () => undefined), unlock: vi.fn() };
  const win = Object.assign(new FakeNode(), { navigator: { keyboard } });
  const doc = new FakeDocument(win);
  const root = doc.documentElement = new FakeElement('html', doc, doc);
  root.clientWidth = 1000;
  root.clientHeight = 800;
  root.scrollHeight = 800;
  doc.body = new FakeElement('body', doc, root);
  /** Pending answers of requestPointerLock, oldest first. */
  const answers: { grant(): void; refuse(): void }[] = [];
  function lockable(el: FakeElement) {
    return Object.assign(el, { requestPointerLock: vi.fn(() => new Promise<void>((resolve, reject) => {
      answers.push({
        grant() { doc.settle(el); resolve(); },
        refuse() { reject(new Error('refused')); },
      });
    })) });
  }
  function element(name: string, parent = root) { return new FakeElement(name, doc, parent); }
  /** A real browser event. Its client position is frozen while locked. */
  function send(type: string, init: Record<string, unknown> = {}, target: FakeElement = root) {
    const event = new FakeMouseEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
      clientX: 100, clientY: 100, movementX: 0, movementY: 0, buttons: 0, button: type === 'pointermove' ? -1 : 0,
      detail: type.endsWith('click') ? 1 : 0, ...init });
    target.dispatchEvent(event);
    return event as unknown as PointerEvent;
  }
  return { win, doc, root, keyboard, answers, lockable, element, send,
    frame: () => { for (const fn of frames.splice(0)) fn(); } };
}

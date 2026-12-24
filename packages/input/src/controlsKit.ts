import { ControlInput, JoystickInput, needleDegrees, PressInput, SliderInput, trackFraction, type PressId } from './controls.js';
import type { Point } from './point.js';

export interface Control {
  /** Whether a pointer or key is pressing the control. */
  readonly active: boolean;
  /**
   * Drop the press without completing it, for a layout switch or a dialog. Reports only what the drop changes: a
   * joystick returning to zero, a held button ending. What is left of the press stays with the control, unused.
   */
  release(): void;
  /** Release, remove every listener and restore the elements. */
  dispose(): void;
}

export interface ControlOptions {
  /** Class kept on the control while it is pressed. Default none. */
  pressedClass?: string;
}

interface Binding {
  /** Instead of `input.down`. The event is null for a key. */
  down?(id: PressId, e: PointerEvent | null): void;
  move?(e: PointerEvent): void;
  /** Instead of `input.up`. */
  up?(id: PressId, e: PointerEvent | null): void;
  /** Every frame while pressed. */
  frame?(): void;
  /** Show the input's state on the page, then report what changed since the last call. */
  changed(): void;
  /** A click without a pointer or a handled key, from assistive technology or `element.click()`. */
  click?(): void;
}

function disabled(element: HTMLElement): boolean {
  return (element as HTMLButtonElement).disabled || element.getAttribute('aria-disabled') === 'true'
    || !!element.closest('[inert]');
}

/** Client coordinates to the element's own unscaled CSS pixels, from its top left corner. */
function localPoint(element: HTMLElement, e: PointerEvent): Point {
  const r = element.getBoundingClientRect();
  const sx = r.width && element.offsetWidth ? element.offsetWidth / r.width : 1;
  const sy = r.height && element.offsetHeight ? element.offsetHeight / r.height : 1;
  return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
}

/** Route one element's presses to `input`, whatever way they end. `keys` adds Enter, Space and clicks. */
function bind(element: HTMLElement, input: ControlInput, binding: Binding,
  { pressedClass, keys = false, ownTouch = true }: ControlOptions & { keys?: boolean; ownTouch?: boolean }): Control {
  const doc = element.ownerDocument, win = doc.defaultView!;
  const abort = new AbortController(), { signal } = abort;
  const touchAction = element.style.touchAction;
  if (ownTouch) element.style.touchAction = 'none';
  let frame = 0;
  /** Listeners on the window for a pointer the browser would not capture. */
  let loose: AbortController | undefined;

  function usable(): boolean {
    // Layouts hide controls through ancestors, which no event reports.
    const shown = element.checkVisibility?.({ visibilityProperty: true, checkVisibilityCSS: true })
      ?? element.getClientRects().length > 0;
    return shown && element.isConnected && !doc.hidden && !disabled(element);
  }
  function update(): void {
    const pressed = input.press !== null;
    if (pressedClass) element.classList[pressed ? 'add' : 'remove'](pressedClass);
    if (pressed) frame ||= win.requestAnimationFrame(tick);
    else {
      win.cancelAnimationFrame(frame);
      frame = 0;
      loose?.abort();
    }
    binding.changed();
  }
  function press(id: PressId, e: PointerEvent | null): void {
    if (binding.down) binding.down(id, e);
    else input.down(id);
    update();
  }
  function complete(id: PressId, e: PointerEvent | null): void {
    if (binding.up) binding.up(id, e);
    else input.up(id);
    update();
  }
  function release(): void {
    if (input.release()) update();
  }
  function tick(): void {
    frame = 0;
    if (!usable()) return release();
    binding.frame?.();
    update();
  }

  function move(e: PointerEvent): void {
    if (e.pointerId !== input.press) return;
    // The release was missed, or another button is all that is left of the press.
    if (!(e.buttons & 1) || !usable()) return release();
    binding.move?.(e);
    update();
  }
  function up(e: PointerEvent): void {
    if (e.pointerId !== input.press) return;
    if (e.defaultPrevented || !usable()) return release();
    complete(e.pointerId, e);
  }
  function lost(e: PointerEvent): void {
    if (e.pointerId === input.press) release();
  }
  function follow(target: EventTarget, until: AbortSignal): void {
    const on = (type: string, fn: (e: PointerEvent) => void) =>
      target.addEventListener(type, fn as (e: Event) => void, { signal: until });
    on('pointermove', move);
    on('pointerup', up);
    on('pointercancel', lost);
    on('lostpointercapture', lost);
  }
  follow(element, signal);

  element.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.defaultPrevented || !usable()) return;
    e.preventDefault();
    loose?.abort();
    try {
      element.setPointerCapture(e.pointerId);
    } catch {
      // A real pointer is already gone. One made up by a script is unknown to the browser, but bubbles to the window.
      if (e.isTrusted) return;
      loose = new AbortController();
      follow(win, loose.signal);
    }
    press(e.pointerId, e);
  }, { signal });
  // A long touch opens the menu at about the time a hold is due.
  element.addEventListener('contextmenu', e => e.preventDefault(), { signal });

  if (keys) {
    element.addEventListener('keydown', e => {
      // macOS reports no keyup for a key released while Command is down
      if (e.key === 'Meta' && typeof input.press === 'string') return release();
      if ((e.key !== 'Enter' && e.key !== ' ') || e.target !== element || e.defaultPrevented
        || e.ctrlKey || e.altKey || e.metaKey || !usable()) return;
      // This also keeps the browser from sending a click for the key.
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      press(e.key, null);
    }, { signal });
    element.addEventListener('keyup', e => {
      if (e.key !== input.press) return;
      e.preventDefault();
      complete(e.key, null);
    }, { signal });
    element.addEventListener('blur', () => { if (typeof input.press === 'string') release(); }, { signal });
    element.addEventListener('click', e => {
      if (e.detail !== 0 || e.defaultPrevented || input.press !== null || !usable()) return;
      // Claims it, so that a control around this one stays out
      e.preventDefault();
      binding.click?.();
    }, { signal });
  }

  win.addEventListener('blur', release, { signal });
  // iOS may leave for another app without a blur or the end of the touch.
  win.addEventListener('pagehide', release, { signal });
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) release(); }, { signal });

  return {
    get active() { return input.press !== null; },
    release,
    dispose() {
      if (signal.aborted) return;
      const pointer = input.press;
      abort.abort();
      if (ownTouch) element.style.touchAction = touchAction;
      try {
        release();
      } finally {
        if (typeof pointer === 'number' && element.hasPointerCapture(pointer)) element.releasePointerCapture(pointer);
      }
    },
  };
}

export interface JoystickOptions extends ControlOptions {
  /** Moved within the base through its CSS `translate`, which leaves its own `transform` alone. */
  knob?: HTMLElement;
  /** Share of the radius that reads as no push, and the power of the rest. Default `STICK_DEAD`, `STICK_CURVE`. */
  dead?: number;
  curve?: number;
  /** Runs when the reading changes, back to zero included. Alternatively read `value` every frame. */
  change?(value: Readonly<Point>): void;
}

export interface Joystick extends Control {
  /** Direction on screen, x right and y down, 0 to 1 long. Pass it to `CameraController.holdPan`. */
  readonly value: Readonly<Point>;
}

/** The element is the joystick's base. Its centre reads zero and its nearest edge a full push. */
export function mountJoystick(element: HTMLElement, options: JoystickOptions = {}): Joystick {
  const { knob, change } = options;
  const input = new JoystickInput(options.dead, options.curve);
  const original = knob?.style.translate;
  let { value } = input;
  function read(e: PointerEvent): void {
    const { offsetWidth: width, offsetHeight: height } = element, at = localPoint(element, e);
    const radius = Math.min(width, height) / 2;
    input.move(e.pointerId, at.x - width / 2, at.y - height / 2, radius,
      Math.max(0, radius - (knob?.offsetWidth ?? 0) / 2));
  }
  const control = bind(element, input, {
    down(id, e) {
      input.down(id);
      read(e!);
    },
    move: read,
    changed() {
      if (knob) knob.style.translate = control.active ? `${input.knob.x}px ${input.knob.y}px` : original!;
      const last = value;
      value = input.value;
      if (value.x !== last.x || value.y !== last.y) change?.(value);
    },
  }, options);
  return Object.defineProperty(control, 'value', { get: () => input.value }) as Joystick;
}

export interface SliderOptions extends ControlOptions {
  /** The strip the handle runs along. Default the slider element, whose own area takes the presses either way. */
  track?: HTMLElement;
  /** Its centre follows the pointer, so its size shortens the run. */
  handle?: HTMLElement;
  /** 0 at the bottom and 1 at the top. Default false: from the start to the end of the line, by CSS `direction`. */
  vertical?: boolean;
  /** Initial position, 0 to 1. Default 0. */
  value?: number;
  /** What an arrow key adds or removes. Default 0.125. */
  keyStep?: number;
  /** Text for assistive technology instead of the percentage. */
  text?(value: number): string;
  /** The player moved the slider. `sync` does not report. */
  change(value: number): void;
}

export interface Slider extends Control {
  /** 0 to 1. */
  readonly value: number;
  /** Show a value changed elsewhere, such as `CameraController.zoomFraction` every frame. Ignored while pressed. */
  sync(value: number): void;
  /** Move by a signed amount on the player's behalf, for buttons beside the slider. */
  nudge(amount: number): void;
}

/**
 * The element becomes a focusable ARIA slider. Give it an accessible name, and place the handle in CSS from the
 * `--slider-value` property, 0 to 1.
 */
export function mountSlider(element: HTMLElement, options: SliderOptions): Slider {
  const { track = element, handle, vertical = false, keyStep = 0.125 } = options;
  if (!(keyStep > 0 && keyStep <= 1)) throw new RangeError('keyStep must be greater than 0 and at most 1');
  const input = new SliderInput(options.value, keyStep);
  const original = new Map<string, string | null>();
  function attribute(name: string, value: string): void {
    const now = element.getAttribute(name);
    if (!original.has(name)) original.set(name, now);
    if (now !== value) element.setAttribute(name, value);
  }
  const property = element.style.getPropertyValue('--slider-value');
  let shown = NaN, reported = input.value;
  const rtl = () => element.ownerDocument.defaultView!.getComputedStyle(track).direction === 'rtl';
  function read(e: PointerEvent): void {
    const at = localPoint(track, e);
    const value = vertical ? trackFraction(at.y, track.offsetHeight, handle?.offsetHeight, true)
      : trackFraction(at.x, track.offsetWidth, handle?.offsetWidth, rtl());
    if (value !== null) input.move(e.pointerId, value);
  }
  function changed(): void {
    const { value } = input;
    if (value !== shown) {
      shown = value;
      element.style.setProperty('--slider-value', String(value));
      attribute('aria-valuenow', String(Math.round(value * 100)));
      if (options.text) attribute('aria-valuetext', options.text(value));
    }
    if (value === reported) return;
    reported = value;
    options.change(value);
  }
  attribute('role', 'slider');
  attribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
  attribute('aria-valuemin', '0');
  attribute('aria-valuemax', '100');
  attribute('tabindex', element.getAttribute('tabindex') ?? '0');
  changed();
  const control = bind(element, input, {
    down(id, e) {
      input.down(id);
      read(e!);
    },
    move: read,
    changed,
  }, options);
  const keyboard = new AbortController();
  element.addEventListener('keydown', e => {
    if (e.target !== element || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey || disabled(element)
      || !input.key(e.key, rtl())) return;
    // The arrows would also pan the camera or scroll the page.
    e.preventDefault();
    e.stopPropagation();
    changed();
  }, { signal: keyboard.signal });
  const { dispose } = control;
  return Object.defineProperty(Object.assign(control, {
    sync(value: number): void {
      if (keyboard.signal.aborted) return;
      input.sync(value);
      reported = input.value;
      changed();
    },
    nudge(amount: number): void {
      if (keyboard.signal.aborted) return;
      input.set(input.value + amount);
      changed();
    },
    dispose(): void {
      if (keyboard.signal.aborted) return;
      keyboard.abort();
      dispose();
      for (const [name, value] of original) {
        if (value === null) element.removeAttribute(name);
        else element.setAttribute(name, value);
      }
      if (property) element.style.setProperty('--slider-value', property);
      else element.style.removeProperty('--slider-value');
    },
  }), 'value', { get: () => input.value }) as Slider;
}

export interface HoldButtonOptions extends ControlOptions {
  /** The press began, for example `camera.pressTurn(1)`. */
  start(): void;
  /** It ended, in whatever way, for example `camera.releaseTurn(1)`. Runs exactly once for every start. */
  end(): void;
}

/**
 * A button that acts for as long as it is held, wherever the pointer goes. Enter and Space hold it too. A click from
 * assistive technology starts and ends at once, which `CameraController` takes as a tap.
 */
export function mountHoldButton(element: HTMLElement, options: HoldButtonOptions): Control {
  const input = new ControlInput();
  let on = false;
  function changed(): void {
    const pressed = input.press !== null;
    if (pressed === on) return;
    on = pressed;
    if (on) options.start();
    else options.end();
  }
  return bind(element, input, {
    changed,
    click() {
      input.down('click');
      try { changed(); } finally {
        input.up('click');
        changed();
      }
    },
  }, { pressedClass: options.pressedClass, keys: true });
}

export interface PressOptions extends ControlOptions {
  tap(): void;
  /** Runs once when the press has lasted `holdMs`, and rules out the tap. Without it a press of any length is a tap. */
  hold?(): void;
  /** Default 500 ms. */
  holdMs?: number;
  /** Movement that abandons the press. Default 8 client CSS pixels. */
  tapSlopPx?: number;
}

/**
 * Tell a tap from a hold on any element, without relying on the click that a prevented touch never sends. Enter and
 * Space press it while it has the focus, and a click from assistive technology is a tap. The page's own scrolling
 * still works from the element unless its CSS `touch-action` says otherwise.
 */
export function mountPress(element: HTMLElement, options: PressOptions): Control {
  const { tap, hold, holdMs = 500, tapSlopPx = 8, pressedClass } = options;
  for (const [name, value] of Object.entries({ holdMs, tapSlopPx })) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be finite and nonnegative`);
  }
  const input = new PressInput(hold ? holdMs : Infinity, tapSlopPx);
  let action: 'tap' | 'hold' | undefined;
  const point = (e: PointerEvent): Point => ({ x: e.clientX, y: e.clientY });
  return bind(element, input, {
    down: (id, e) => input.down(id, e ? point(e) : undefined, performance.now()),
    move: e => input.move(e.pointerId, point(e)),
    up(id, e) {
      if (e) input.move(id, point(e));
      action = input.finish(id, performance.now());
    },
    frame() { if (input.held(performance.now())) action = 'hold'; },
    changed() {
      const done = action;
      action = undefined;
      if (done === 'tap') tap();
      else if (done) hold?.();
    },
    click: tap,
  }, { pressedClass, keys: true, ownTouch: false });
}

export interface CompassOptions extends Omit<PressOptions, 'tap' | 'hold' | 'holdMs'> {
  /** Turned through its CSS `rotate`, which leaves its own `transform` alone. */
  needle: HTMLElement | SVGElement;
  /** The camera's yaw at which the needle points up. Default 0. */
  northYaw?: number;
  /** The compass was tapped, for example `camera.reset(true)`. */
  reset(): void;
}

export interface Compass extends Control {
  /** Point the needle for the camera's yaw. Call it every frame. */
  update(yaw: number): void;
}

/** A button whose needle keeps pointing north as the camera turns. */
export function mountCompass(element: HTMLElement, options: CompassOptions): Compass {
  const { needle, northYaw, reset, ...press } = options;
  const original = needle.style.rotate;
  const control = mountPress(element, { ...press, tap: reset });
  const { dispose } = control;
  let shown = NaN, disposed = false;
  return Object.assign(control, {
    update(yaw: number): void {
      const degrees = needleDegrees(yaw, northYaw);
      if (disposed || degrees === shown) return;
      shown = degrees;
      needle.style.rotate = `${degrees}deg`;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      dispose();
      needle.style.rotate = original;
    },
  });
}

/**
 * Which set of controls the screen is laid out for: `desktop` (mouse, keyboard, trackpad; fingers on a touch laptop or
 * a landscape tablet work too) or `mobile` (fingers only, with on-screen controls).
 */
export type Layout = 'desktop' | 'mobile';

/** The player's layout setting: `auto`, or a layout chosen by hand (which is kept, whatever the device). */
export type LayoutChoice = 'auto' | Layout;

/**
 * The layout to use: the player's choice, or for `auto` `mobile` when `touchFirst` and `desktop` otherwise. What counts
 * as touch-first is the game's call: a coarse primary pointer, perhaps only in portrait
 * (`matchMedia('(pointer: coarse) and (orientation: portrait)')`), say.
 */
export function resolveLayout(choice: LayoutChoice, touchFirst: boolean): Layout {
  return choice === 'auto' ? (touchFirst ? 'mobile' : 'desktop') : choice;
}

/**
 * Whether a pointer of this `PointerEvent.pointerType` on the battlefield goes to the gesture recognizer (taps, box
 * drags, two-finger pinches) rather than the desktop mouse rules. On a mobile layout every pointer does (the mouse's
 * left button stands in for a finger); on a desktop layout only fingers do, while the mouse and the pen keep the
 * desktop pointer rules, whatever pointer came before.
 */
export function usesGestures(layout: Layout, pointerType: string): boolean {
  return layout === 'mobile' || pointerType === 'touch';
}

/**
 * What the player is using right now on a desktop layout: `mouse` (trackpads included) or `touch` (fingers and pens).
 * It only chooses hints and wording; how each event is handled goes by its own `pointerType` (see `usesGestures`).
 */
export type InputKind = 'mouse' | 'touch';

/** How far, in pixels, a mouse with no button down must travel to count as switching back to the mouse. */
export const MOUSE_SWITCH_PX = 30;
/**
 * Seconds after a finger goes up during which mouse events count as the finger's: WebKit follows a touch with
 * compatibility events whose `pointerType` is `mouse`.
 */
export const MOUSE_COMPAT_TIME = 0.8;
/** Seconds without mouse movement after which the travel counted towards switching starts again from zero. */
export const MOUSE_TRAVEL_GAP = 1;

/**
 * Keeps track of the last input kind. A finger or pen going down switches to `touch` at once; a mouse button going
 * down, or mouse moves passed to `move` (usually those with no button down) adding up to more than `MOUSE_SWITCH_PX`,
 * switches back to `mouse`. Mouse events while a finger is down, or within `MOUSE_COMPAT_TIME` of one going up, are
 * ignored (see `mouseIgnored`). `down` and `move` return whether the kind changed. Times are in seconds.
 */
export class InputKindTracker {
  private readonly fingers = new Set<number>();
  private lastFingerUp = -Infinity;
  private travel = 0;
  private lastMove = -Infinity;

  constructor(public kind: InputKind) {}

  down(id: number, pointerType: string, now: number): boolean {
    if (pointerType !== 'mouse') {
      this.fingers.add(id);
      this.travel = 0;
      return this.set('touch');
    }
    return !this.mouseIgnored(now) && this.set('mouse');
  }

  move(pointerType: string, dx: number, dy: number, now: number): boolean {
    if (pointerType !== 'mouse' || this.kind === 'mouse' || this.mouseIgnored(now)) return false;
    if (now - this.lastMove > MOUSE_TRAVEL_GAP) this.travel = 0;
    this.lastMove = now;
    this.travel += Math.hypot(dx, dy);
    return this.travel > MOUSE_SWITCH_PX && this.set('mouse');
  }

  up(id: number, pointerType: string, now: number): void {
    if (pointerType === 'mouse') return;
    this.fingers.delete(id);
    this.lastFingerUp = now;
  }

  /** The window lost focus: finger ups missed meanwhile must not keep the mouse locked out. */
  blur(): void {
    this.fingers.clear();
    this.travel = 0;
  }

  /** Whether mouse events now are a finger's: one is down, or one went up less than `MOUSE_COMPAT_TIME` ago. */
  mouseIgnored(now: number): boolean {
    return this.fingers.size > 0 || now - this.lastFingerUp < MOUSE_COMPAT_TIME;
  }

  private set(k: InputKind): boolean {
    this.travel = 0;
    if (k === this.kind) return false;
    this.kind = k;
    return true;
  }
}

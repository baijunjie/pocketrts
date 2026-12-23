import { pinchStep, MIN_PINCH_SPAN, type PinchStep } from './pinch.js';
import type { Point } from './point.js';

/** How far, in coordinate units, a single pointer may stray from where it went down and still count as a tap. */
export const TAP_SLOP = 10;

/**
 * What `GestureRecognizer` reports. Every callback is optional. Coordinates are those passed to the recognizer;
 * `x0`, `y0` is always where the single pointer went down.
 */
export interface GestureHandlers {
  /** A single pointer went down and up without straying beyond the tap slop; `x`, `y` is where it went up. */
  tap?(x: number, y: number): void;
  /**
   * A single pointer strayed beyond the tap slop. Return `false` to ignore this drag: no `drag`, `dragEnd` or
   * `dragCancel` follows, and lifting the pointer is not a tap either. Otherwise `drag` is called at once with the
   * same position.
   */
  dragStart?(x0: number, y0: number, x: number, y: number): boolean | void;
  /** The dragging pointer moved. */
  drag?(x0: number, y0: number, x: number, y: number): void;
  /** The dragging pointer went up: the drag is finished and should take effect (a box selection is applied, say). */
  dragEnd?(x0: number, y0: number, x: number, y: number): void;
  /**
   * The drag was abandoned, because a second pointer went down, the gesture was cancelled or the dragging pointer went
   * down again after a missed up: undo its preview and do not apply it.
   */
  dragCancel?(x0: number, y0: number): void;
  /** Two pointers are down and now form the pinch pair; `x`, `y` is their midpoint. */
  pinchStart?(x: number, y: number): void;
  /** A pointer of the pair moved; the step is relative to the previous position of both, not to `pinchStart`. */
  pinch?(step: PinchStep): void;
  /** The pair broke: one of its pointers went up or went down again after a missed up, or the gesture was cancelled. */
  pinchEnd?(): void;
}

export interface GestureOptions {
  /** See `TAP_SLOP`. */
  tapSlop?: number;
  /** See `MIN_PINCH_SPAN`. */
  minPinchSpan?: number;
}

type Phase = 'idle' | 'pending' | 'drag';

/**
 * Recognizes taps, single-pointer drags and two-pointer pinches (scale, rotation and pan together) from pointer
 * events, without touching the DOM: the caller forwards each pointer's down, move and up with its id and position.
 *
 * - One pointer that goes up within the tap slop is a tap; one that strays beyond it starts a drag.
 * - A second pointer ends the single-pointer gesture (a drag in progress is cancelled, never ended) and the first two
 *   pointers down form the pinch pair. From then until every pointer is up, no tap or drag is reported: the finger
 *   left after a pinch is not a new gesture.
 * - When a pointer of the pair goes up, the pinch ends and the pointers still down drive nothing, until another
 *   pointer goes down; the two earliest pointers still down then form the new pair.
 * - Pointers beyond the pair are tracked but ignored.
 */
export class GestureRecognizer {
  private readonly points = new Map<number, Point>();
  private readonly slop: number;
  private pressSlop: number;
  private readonly minSpan: number;
  private phase: Phase = 'idle';
  private x0 = 0;
  private y0 = 0;
  /** A second pointer has gone down since every pointer was last up. */
  private multi = false;
  private pair: [number, number] | null = null;

  constructor(private readonly handlers: GestureHandlers, options: GestureOptions = {}) {
    this.pressSlop = this.slop = options.tapSlop ?? TAP_SLOP;
    this.minSpan = options.minPinchSpan ?? MIN_PINCH_SPAN;
  }

  /** Whether any pointer is down. */
  get active(): boolean {
    return this.points.size > 0;
  }

  /** How many pointers are down. */
  get pointers(): number {
    return this.points.size;
  }

  /** Whether two pointers form the pinch pair. */
  get pinching(): boolean {
    return this.pair !== null;
  }

  /** Whether a single-pointer drag is in progress. */
  get dragging(): boolean {
    return this.phase === 'drag';
  }

  /**
   * A pointer went down. A `down` for a pointer already down means its `up` was missed (a mouse released outside the
   * element, say): the stale pointer is forgotten first, as if it had been cancelled on its own, and this is a new press.
   * The optional tap slop overrides the configured distance for this press alone.
   */
  down(id: number, x: number, y: number, tapSlop = this.slop): void {
    if (this.points.has(id)) this.forget(id);
    this.points.set(id, { x, y });
    if (this.points.size === 1 && !this.multi) {
      this.pressSlop = tapSlop;
      this.phase = 'pending';
      this.x0 = x;
      this.y0 = y;
    } else if (this.points.size >= 2 && !this.pair) {
      this.endSingle();
      this.multi = true;
      const [a, b] = this.points.keys();
      this.pair = [a, b];
      const pa = this.points.get(a)!, pb = this.points.get(b)!;
      this.handlers.pinchStart?.((pa.x + pb.x) / 2, (pa.y + pb.y) / 2);
    }
  }

  /** A pointer moved. Pointers that are not down, and moves to the same position, are ignored. */
  move(id: number, x: number, y: number): void {
    const p = this.points.get(id);
    if (!p || (p.x === x && p.y === y)) return;
    const prev = { x: p.x, y: p.y };
    p.x = x;
    p.y = y;
    if (this.pair) {
      const [ia, ib] = this.pair;
      if (id !== ia && id !== ib) return;
      const a = this.points.get(ia)!, b = this.points.get(ib)!;
      this.handlers.pinch?.(pinchStep(id === ia ? prev : a, id === ib ? prev : b, a, b, this.minSpan));
      return;
    }
    if (this.multi) return;
    if (this.phase === 'pending' && Math.hypot(x - this.x0, y - this.y0) > this.pressSlop) {
      this.phase = this.handlers.dragStart?.(this.x0, this.y0, x, y) === false ? 'idle' : 'drag';
    }
    if (this.phase === 'drag') this.handlers.drag?.(this.x0, this.y0, x, y);
  }

  /**
   * A pointer went up at `x`, `y`. The position counts as a last move first, so a pointer that strays beyond the slop
   * only in its `up` is a drag that starts and ends at once, not a tap. Pointers that are not down are ignored.
   */
  up(id: number, x: number, y: number): void {
    if (!this.points.has(id)) return;
    this.move(id, x, y);
    this.points.delete(id);
    this.endPair(id);
    if (this.points.size > 0) return;
    const phase = this.phase, solo = !this.multi;
    this.phase = 'idle';
    this.multi = false;
    if (!solo) return;
    if (phase === 'pending') this.handlers.tap?.(x, y);
    else if (phase === 'drag') this.handlers.dragEnd?.(this.x0, this.y0, x, y);
  }

  /**
   * Abandon the gesture and forget every pointer, as when the system takes the pointers away (`pointercancel`, the
   * window losing focus): a drag in progress is cancelled, a pinch ends, and no tap follows. It takes no pointer id:
   * once the system has taken one pointer, what the others do no longer makes up the gesture the player began.
   */
  cancel(): void {
    this.endSingle();
    this.endPair();
    this.multi = false;
    this.points.clear();
  }

  /** Drop one pointer without reporting a tap or ending a drag: what is in progress with it is cancelled. */
  private forget(id: number): void {
    this.endPair(id);
    this.points.delete(id);
    if (this.points.size === 0) {
      this.endSingle();
      this.multi = false;
    }
  }

  /** End the pinch, if there is one and `id` is omitted or one of the pair. */
  private endPair(id?: number): void {
    if (this.pair && (id === undefined || id === this.pair[0] || id === this.pair[1])) {
      this.pair = null;
      this.handlers.pinchEnd?.();
    }
  }

  private endSingle(): void {
    const phase = this.phase;
    this.phase = 'idle';
    if (phase === 'drag') this.handlers.dragCancel?.(this.x0, this.y0);
  }
}

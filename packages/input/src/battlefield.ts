import type { CameraController } from './camera.js';
import { GestureRecognizer, type GestureOptions } from './gestures.js';
import type { Point } from './point.js';

export interface SelectionBox {
  /** Screen corners in drag order, including reverse drags. */
  from: Point;
  to: Point;
  extend: boolean;
}

export type BattlefieldIntent =
  | { kind: 'tap'; at: Point; extend: boolean }
  | { kind: 'order'; at: Point }
  | ({ kind: 'box' } & SelectionBox);

export interface BattlefieldOptions extends GestureOptions {
  /** Receives committed gestures in screen coordinates. */
  intent(intent: BattlefieldIntent): void;
  /** Optional camera actions. Without them, pans and pinches still suppress selection. */
  camera?: Pick<CameraController, 'grab' | 'pinchStart' | 'pinch' | 'pinchEnd'>;
}

export interface BattlefieldPress {
  /** Default select. Touch pans until a hold arms box selection. */
  mode?: 'select' | 'touch' | 'pan' | 'order';
  /** Selection modifier at press time. Default false. */
  extend?: boolean;
}

/** Screen-space input only. The scene resolves hits, projection, selection rules and orders. */
export class BattlefieldInput {
  private readonly gestures: GestureRecognizer;
  private press?: { id: number; mode: BattlefieldPress['mode']; extend: boolean; last: Point };
  private preview: SelectionBox | null = null;

  constructor(options: BattlefieldOptions) {
    const { camera, tapSlop, minPinchSpan } = options;
    if (tapSlop !== undefined && (!Number.isFinite(tapSlop) || tapSlop < 0)) {
      throw new RangeError('tapSlop must be finite and nonnegative');
    }
    if (minPinchSpan !== undefined && (!Number.isFinite(minPinchSpan) || minPinchSpan <= 0)) {
      throw new RangeError('minPinchSpan must be finite and positive');
    }
    this.gestures = new GestureRecognizer({
      tap: (x, y) => {
        const press = this.press!;
        const held = this.preview !== null;
        this.clear();
        if (press.mode === 'order') options.intent({ kind: 'order', at: { x, y } });
        else if (!held && press.mode !== 'pan') options.intent({ kind: 'tap', at: { x, y }, extend: press.extend });
      },
      dragStart: () => this.press?.mode !== 'order',
      drag: (x0, y0, x, y) => {
        const press = this.press!;
        if (press.mode === 'pan' || press.mode === 'touch') {
          const { last } = press;
          press.last = { x, y };
          camera?.grab(last.x, last.y, x, y);
        } else {
          this.preview = { from: { x: x0, y: y0 }, to: { x, y }, extend: press.extend };
        }
      },
      dragEnd: () => {
        const box = this.preview;
        this.clear();
        if (box) options.intent({ kind: 'box', ...box });
      },
      pinchStart: () => {
        this.clear();
        camera?.pinchStart();
      },
      pinch: step => camera?.pinch(step),
      pinchEnd: () => camera?.pinchEnd(),
    }, options);
  }

  get active(): boolean { return this.gestures.active; }
  get pinching(): boolean { return this.gestures.pinching; }
  /** A hold starts with coincident corners. Removed on commit, cancellation or pinch. */
  get box(): SelectionBox | null { return this.preview; }

  down(id: number, at: Point, press: BattlefieldPress = {}): void {
    this.gestures.down(id, at.x, at.y);
    if (this.gestures.pointers === 1) {
      this.preview = null;
      this.press = { id, mode: press.mode ?? 'select', extend: press.extend ?? false, last: { ...at } };
    }
  }

  /** Forward the touch hold deadline. A pan or second pointer has priority once started. */
  hold(id: number): void {
    const p = this.press;
    if (!p || p.id !== id || p.mode !== 'touch' || this.gestures.dragging) return;
    p.mode = 'select';
    this.preview = { from: p.last, to: p.last, extend: p.extend };
  }

  move(id: number, at: Point): void {
    this.gestures.move(id, at.x, at.y);
  }

  up(id: number, at: Point): void {
    this.gestures.up(id, at.x, at.y);
    if (!this.active) this.clear();
  }

  cancel(): void {
    this.clear();
    this.gestures.cancel();
  }

  private clear(): void {
    this.preview = null;
    this.press = undefined;
  }
}

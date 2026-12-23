import type { CameraController } from './camera.js';
import { GestureRecognizer, type GestureOptions } from './gestures.js';
import type { Point } from './point.js';

export interface BattlefieldDrag {
  /** Screen points in drag order, including reverse drags. */
  from: Point;
  to: Point;
}

export interface SelectionBox extends BattlefieldDrag {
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
  /** Override the configured tap distance for this press, in screen units. */
  tapSlop?: number;
  /** Where a tap acts. Default release. */
  tapAt?: 'press' | 'release';
  /** Optional box renderer. Receives null when a preview ends, including on interruption. */
  preview?(box: SelectionBox | null): void;
  /** Overrides the mode's drag and disables hold. A custom drag owns its preview and commit. */
  drag?: 'box' | 'pan' | 'none' | {
    /** Receives null before commit or when an existing preview is abandoned. */
    preview?(drag: BattlefieldDrag | null): void;
    commit(drag: BattlefieldDrag): void;
  };
}

function checkSlop(slop?: number): void {
  if (slop !== undefined && (!Number.isFinite(slop) || slop < 0)) {
    throw new RangeError('tapSlop must be finite and nonnegative');
  }
}

const defaultDrag = { select: 'box', touch: 'pan', pan: 'pan', order: 'none' } as const;

/** Screen-space input only. The scene resolves hits, projection, selection rules and orders. */
export class BattlefieldInput {
  private readonly gestures: GestureRecognizer;
  private press?: {
    id: number;
    mode: NonNullable<BattlefieldPress['mode']>;
    drag: NonNullable<BattlefieldPress['drag']>;
    hold: boolean;
    extend: boolean;
    preview?: BattlefieldPress['preview'];
    anchor?: Point;
    last: Point;
  };
  private selection: SelectionBox | null = null;
  private custom: BattlefieldDrag | null = null;

  constructor(options: BattlefieldOptions) {
    const { camera, tapSlop, minPinchSpan } = options;
    checkSlop(tapSlop);
    if (minPinchSpan !== undefined && (!Number.isFinite(minPinchSpan) || minPinchSpan <= 0)) {
      throw new RangeError('minPinchSpan must be finite and positive');
    }
    this.gestures = new GestureRecognizer({
      tap: (x, y) => {
        const press = this.press!;
        const at = press.anchor ?? { x, y };
        const held = this.selection !== null;
        this.clear();
        if (press.mode === 'order') options.intent({ kind: 'order', at });
        else if (!held && press.mode !== 'pan') options.intent({ kind: 'tap', at, extend: press.extend });
      },
      dragStart: () => this.press?.drag !== 'none',
      drag: (x0, y0, x, y) => {
        const press = this.press!;
        if (press.drag === 'pan') {
          const { last } = press;
          press.last = { x, y };
          camera?.grab(last.x, last.y, x, y);
        } else if (press.drag === 'box') {
          this.showBox({ x: x0, y: y0 }, { x, y }, press.extend);
        } else if (typeof press.drag === 'object') {
          this.custom = { from: { x: x0, y: y0 }, to: { x, y } };
          press.drag.preview?.(this.custom);
        }
      },
      dragEnd: () => {
        const { selection, custom, press } = this;
        this.clear();
        if (selection) options.intent({ kind: 'box', ...selection, extend: press!.extend });
        else if (custom && typeof press?.drag === 'object') press.drag.commit(custom);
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
  get box(): SelectionBox | null { return this.selection; }

  down(id: number, at: Point, press: BattlefieldPress = {}): void {
    checkSlop(press.tapSlop);
    this.gestures.down(id, at.x, at.y, press.tapSlop);
    if (this.gestures.pointers === 1) {
      this.clear();
      const mode = press.mode ?? 'select';
      this.press = {
        id, mode, drag: press.drag ?? defaultDrag[mode], hold: mode === 'touch' && press.drag === undefined,
        preview: press.preview, extend: press.extend ?? false,
        anchor: press.tapAt === 'press' ? { ...at } : undefined, last: { ...at },
      };
    }
  }

  /** Forward the touch hold deadline. A pan or second pointer has priority once started. */
  hold(id: number): void {
    const p = this.press;
    if (!p || p.id !== id || !p.hold || this.gestures.dragging) return;
    p.hold = false;
    p.drag = 'box';
    this.showBox(p.last, p.last, p.extend);
  }

  move(id: number, at: Point): void {
    this.gestures.move(id, at.x, at.y);
  }

  /** Pass extend to sample the selection modifier at release instead of at press. */
  up(id: number, at: Point, extend?: boolean): void {
    if (this.press?.id === id && extend !== undefined) this.press.extend = extend;
    this.gestures.up(id, at.x, at.y);
    if (!this.active) this.clear();
  }

  cancel(): void {
    this.clear();
    this.gestures.cancel();
  }

  private showBox(from: Point, to: Point, extend: boolean): void {
    this.selection = { from, to, extend };
    this.press?.preview?.(this.selection);
  }

  private clear(): void {
    const { selection, custom, press } = this;
    this.selection = this.custom = null;
    this.press = undefined;
    if (selection) press?.preview?.(null);
    if (custom && typeof press?.drag === 'object') press.drag.preview?.(null);
  }
}

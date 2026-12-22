import type { Listener } from './index.js';

export interface FieldOptions {
  /** Positive exponent applied to linear distance gain. Default 1. */
  falloff?: number;
  /** Project the representative to [-1, 1]. Defaults to the listener's right axis. */
  pan?(x: number, y: number): number;
}

export interface SourceMix {
  x: number;
  y: number;
  gain: number;
  pan: number;
  count: number;
}

export function checkRadius(radius: number): void {
  if (!(radius > 0 && Number.isFinite(radius))) throw new RangeError('radius must be positive and finite');
}

export function spatialPan(listener: Listener, x: number, y: number): number {
  const right = listener.right ?? { x: 1, y: 0 };
  const length = Math.hypot(right.x, right.y);
  if (!(length > 0 && Number.isFinite(length))) throw new RangeError('right must be finite and nonzero');
  const pan = ((x - listener.x) * right.x + (y - listener.y) * right.y) / length / listener.radius;
  return Math.max(-1, Math.min(1, pan));
}

export function checkPan(pan: number): void {
  if (!(Number.isFinite(pan) && Math.abs(pan) <= 1)) throw new RangeError('pan must be in [-1, 1]');
}

/**
 * Collect a frame of repeated sources before choosing assets or updating sustained loops.
 * Only the strongest position per key needs camera projection. Equal gains keep the first.
 */
export class SourceField<K> {
  private readonly groups = new Map<K, Omit<SourceMix, 'pan'>>();
  private readonly falloff: number;

  constructor(private readonly listener: Listener, private readonly options: FieldOptions = {}) {
    checkRadius(listener.radius);
    this.falloff = options.falloff ?? 1;
    if (!(this.falloff > 0 && Number.isFinite(this.falloff))) throw new RangeError('falloff must be positive and finite');
  }

  /** Sample once for several groups or to apply an audibility threshold. Radius defaults to the listener's. */
  gainAt(x: number, y: number, radius = this.listener.radius): number {
    checkRadius(radius);
    const distance = Math.hypot(x - this.listener.x, y - this.listener.y);
    return Math.max(0, 1 - distance / radius) ** this.falloff;
  }

  /** Defaults to gainAt(x, y), so the nearest audible source wins. Zero gain is ignored. */
  add(key: K, x: number, y: number, gain = this.gainAt(x, y)): void {
    if (!(gain >= 0 && Number.isFinite(gain))) throw new RangeError('gain must be finite and nonnegative');
    if (!gain) return;
    const group = this.groups.get(key);
    if (!group) this.groups.set(key, { x, y, gain, count: 1 });
    else {
      group.count++;
      if (gain > group.gain) Object.assign(group, { x, y, gain });
    }
  }

  /** Missing keys return a silent, centered mix so an existing loop can fade out. */
  get(key: K): SourceMix {
    const group = this.groups.get(key);
    if (!group) return { x: this.listener.x, y: this.listener.y, count: 0, gain: 0, pan: 0 };
    const { x, y } = group;
    const pan = this.options.pan ? this.options.pan(x, y) : spatialPan(this.listener, x, y);
    checkPan(pan);
    return { ...group, pan };
  }

  *[Symbol.iterator](): IterableIterator<[K, SourceMix]> {
    for (const key of this.groups.keys()) yield [key, this.get(key)];
  }
}

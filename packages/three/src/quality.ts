/** Supply reliable readings only. A missing reading cannot qualify for a tier requiring it. */
export interface DeviceCapacity {
  cores?: number;
  memoryGB?: number;
}

/** First qualifying tier in preference order, or the caller's fallback. */
export function deviceTier<T>(device: DeviceCapacity, tiers: readonly {
  value: T;
  minCores?: number;
  minMemoryGB?: number;
}[], fallback: T): T {
  for (const t of tiers) {
    if (t.minCores !== undefined && !(device.cores! >= t.minCores)) continue;
    if (t.minMemoryGB !== undefined && !(device.memoryGB! >= t.minMemoryGB)) continue;
    return t.value;
  }
  return fallback;
}

/** Apply the cap before dynamic scaling. Missing device ratio means 1. */
export function pixelRatioFor(deviceRatio: number | undefined, cap: number, scale = 1): number {
  const ratio = deviceRatio ?? 1;
  if (![ratio, cap, scale].every(v => Number.isFinite(v) && v > 0)) {
    throw new RangeError('deviceRatio, cap and scale must be finite and positive');
  }
  return Math.min(ratio, cap) * scale;
}

export interface ResolutionPolicy {
  minScale: number;
  step: number;
  fastMs: number;
  slowMs: number;
  windowFrames: number;
  cooldownMs: number;
  /** Continuous fast time required for an increase. */
  raiseAfterMs: number;
  /** Fractional improvement required after a decrease, in [0, 1). */
  minGain: number;
  /** Time to suspend decreases after rolling one back. */
  retryMs: number;
  /** Discard longer frames, e.g. when returning from a background tab. */
  maxFrameMs: number;
}

export class DynamicRes {
  private readonly policy: ResolutionPolicy;
  private frames: number[] = [];
  private cool = 0;
  private fast = 0;
  private blocked = 0;
  private trial?: { scale: number; median: number };
  private current = 1;

  constructor(policy: ResolutionPolicy) {
    const { minScale, step, fastMs, slowMs, windowFrames, cooldownMs, raiseAfterMs, minGain, retryMs, maxFrameMs } = policy;
    if (![minScale, step, fastMs, slowMs, windowFrames, cooldownMs, raiseAfterMs, minGain, retryMs, maxFrameMs].every(Number.isFinite)
        || minScale <= 0 || minScale > 1 || step <= 0 || step > 1 || minGain < 0 || minGain >= 1
        || !Number.isSafeInteger(windowFrames) || windowFrames < 1 || fastMs <= 0 || slowMs <= fastMs
        || maxFrameMs <= slowMs || Math.min(cooldownMs, raiseAfterMs, retryMs) < 0) {
      throw new RangeError('policy requires positive scale, step and window, fractional gain, nonnegative delays and 0 < fastMs < slowMs < maxFrameMs');
    }
    this.policy = { ...policy };
  }

  get scale(): number { return this.current; }

  reset(): void {
    this.change(1);
    this.trial = undefined;
    this.cool = this.blocked = 0;
  }

  private change(value: number): void {
    this.current = value;
    this.frames.length = this.fast = 0;
    this.cool = this.policy.cooldownMs;
  }

  update(frameMs: number): number {
    const p = this.policy;
    if (!(frameMs > 0 && frameMs <= p.maxFrameMs)) return this.scale;
    this.blocked -= frameMs;
    if (this.cool > 0) {
      this.cool -= frameMs;
      return this.scale;
    }
    this.frames.push(frameMs);
    if (this.frames.length < p.windowFrames) return this.scale;
    if (this.frames.length > p.windowFrames) this.frames.shift();
    const sorted = [...this.frames].sort((a, b) => a - b);
    const mid = sorted.length >> 1;
    const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    if (this.trial) {
      const trial = this.trial;
      this.trial = undefined;
      if (median > trial.median * (1 - p.minGain)) {
        this.change(trial.scale);
        this.blocked = p.retryMs;
        return this.scale;
      }
    }
    if (median > p.slowMs && this.scale > p.minScale && this.blocked <= 0) {
      this.trial = { scale: this.scale, median };
      const lower = this.scale - p.step;
      this.change(lower <= p.minScale + 8 * Number.EPSILON ? p.minScale : lower);
    } else if (median < p.fastMs && this.scale < 1) {
      this.fast += frameMs;
      if (this.fast >= p.raiseAfterMs) {
        const higher = this.scale + p.step;
        this.change(higher >= 1 - 8 * Number.EPSILON ? 1 : higher);
      }
    } else this.fast = 0;
    return this.scale;
  }
}

/** World coordinates. The listener's right axis defaults to positive x. */
export interface Listener {
  x: number;
  y: number;
  radius: number;
  right?: { x: number; y: number };
}

export interface SpatialOptions {
  /** Override linear attenuation and right-axis pan. Return nonnegative gain and pan in [-1, 1]. */
  spatial?(listener: Listener, at: { x: number; y: number }): { gain: number; pan: number };
  /** Default weighted pan and strongest cue. Nearest keeps the nearest audible cue and its pan. */
  grouping?: 'weighted' | 'nearest';
}

export interface Cue<T> {
  /** Events sharing a key compete for one start per frame and share a cooldown. */
  key: string;
  sound: T;
  /** Omit for a centered, distance-independent sound. */
  at?: { x: number; y: number };
  /** Defaults to 1. */
  gain?: number;
  /** Higher wins, then louder. Defaults to 0. */
  priority?: number;
  /** Milliseconds after scheduling a start, even if playback fails. Defaults to zero. */
  cooldownMs?: number;
}

export interface Voice<T> {
  id: number;
  key: string;
  sound: T;
  gain: number;
  pan: number;
  priority: number;
  /** Audible events combined into this start. */
  count: number;
}

export interface Mix<T> {
  /** Stop these voice ids before starting new sounds. */
  stop: number[];
  start: Voice<T>[];
}

function compare(a: Voice<unknown>, b: Voice<unknown>): number {
  return b.priority - a.priority || b.gain - a.gain;
}

function spatial(listener: Listener, at: { x: number; y: number }): { gain: number; pan: number } {
  const x = at.x - listener.x, y = at.y - listener.y;
  const right = listener.right ?? { x: 1, y: 0 };
  const length = Math.hypot(right.x, right.y);
  if (!(length > 0 && Number.isFinite(length))) throw new RangeError('right must be finite and nonzero');
  const pan = (x * right.x + y * right.y) / length / listener.radius;
  return { gain: Math.max(0, 1 - Math.hypot(x, y) / listener.radius), pan: Math.max(-1, Math.min(1, pan)) };
}

/**
 * Backend-independent one-shot scheduler. Use one instance per listener and a monotonic millisecond clock.
 * Submit only audible game information. The caller connects starts and stops to the playback engine.
 */
export class VoiceMixer<T> {
  private readonly active = new Map<number, Voice<T>>();
  private readonly ready = new Map<string, number>();
  private nextId = 1;

  constructor(readonly capacity: number, private readonly options: SpatialOptions = {}) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
  }

  /** Call when playback ends or fails. Late callbacks for stolen voices are harmless. */
  ended(id: number): void {
    this.active.delete(id);
  }

  /** Update the ranking of a sustained voice when its level changes. */
  level(id: number, gain: number, priority: number): void {
    if (!(gain >= 0 && Number.isFinite(gain) && Number.isFinite(priority))) {
      throw new RangeError('gain must be finite and nonnegative and priority finite');
    }
    const voice = this.active.get(id);
    if (voice) Object.assign(voice, { gain, priority });
  }

  /** Release every voice and clear cooldowns, e.g. on scene change. Voice ids stay unique. */
  clear(): number[] {
    const ids = [...this.active.keys()];
    this.active.clear();
    this.ready.clear();
    return ids;
  }

  /** Combine matching keys. Optionally pass ids still awaiting playback to coalesce them across frames. */
  mix(nowMs: number, listener: Listener, events: Iterable<Cue<T>>, pending?: ReadonlySet<number>): Mix<T> {
    if (!Number.isFinite(nowMs)) throw new RangeError('nowMs must be finite');
    if (!(listener.radius > 0 && Number.isFinite(listener.radius))) throw new RangeError('radius must be positive and finite');
    for (const [key, time] of this.ready) if (time <= nowMs) this.ready.delete(key);
    const groups = new Map<string, { voice: Voice<T>; weight: number; cooldown: number; distance: number }>();
    for (const event of events) {
      const { key, sound, priority = 0, cooldownMs = 0, gain = 1 } = event;
      if (this.ready.has(key)) continue;
      if (![gain, cooldownMs, priority].every(Number.isFinite) || gain < 0 || cooldownMs < 0) {
        throw new RangeError('priority must be finite and gain and cooldownMs finite and nonnegative');
      }
      const position = event.at ? (this.options.spatial ?? spatial)(listener, event.at) : { gain: 1, pan: 0 };
      if (!(position.gain >= 0 && Number.isFinite(position.gain) && Math.abs(position.pan) <= 1)) {
        throw new RangeError('spatial gain must be finite and nonnegative and pan in [-1, 1]');
      }
      const distance = this.options.grouping === 'nearest' && event.at
        ? Math.hypot(event.at.x - listener.x, event.at.y - listener.y) : 0;
      const volume = gain * position.gain;
      if (!(volume > 0)) continue;
      const voice = { id: 0, key, sound, gain: volume, pan: position.pan, priority, count: 1 };
      const group = groups.get(key);
      if (!group) {
        groups.set(key, { voice, weight: volume, cooldown: cooldownMs, distance });
        continue;
      }
      if (this.options.grouping === 'nearest') {
        const count = group.voice.count + 1;
        if (distance < group.distance) Object.assign(group, { voice, distance, cooldown: cooldownMs });
        group.voice.count = count;
        continue;
      }
      group.weight += volume;
      const pan = group.voice.pan + (voice.pan - group.voice.pan) * (volume / group.weight);
      const count = group.voice.count + 1;
      if (compare(voice, group.voice) < 0) {
        group.voice = voice;
        group.cooldown = cooldownMs;
      }
      group.voice.pan = pan;
      group.voice.count = count;
    }
    const mix: Mix<T> = { stop: [], start: [] };
    // A fresh audible cue replaces its still-loading predecessor before either competes with playing voices.
    if (pending) for (const id of pending) {
      const voice = this.active.get(id);
      if (voice && groups.has(voice.key)) {
        this.active.delete(id);
        mix.stop.push(id);
      }
    }
    // Existing voices win ties. Allocate only after ranking the complete frame to avoid starting a stolen voice.
    const candidates = [...this.active.values(), ...Array.from(groups.values(), g => g.voice)];
    const ranked = candidates.sort(compare);
    for (let i = this.capacity; i < ranked.length; i++) {
      const id = ranked[i].id;
      if (id && this.active.delete(id)) mix.stop.push(id);
    }
    for (const voice of ranked.slice(0, this.capacity)) {
      if (voice.id) continue;
      voice.id = this.nextId++;
      this.active.set(voice.id, { ...voice });
      mix.start.push(voice);
      const cooldown = groups.get(voice.key)!.cooldown;
      if (cooldown) this.ready.set(voice.key, nowMs + cooldown);
    }
    return mix;
  }
}

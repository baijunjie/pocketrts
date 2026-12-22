import { checkPan, checkRadius, spatialPan } from './field.js';
export { SourceField, type FieldOptions, type SourceMix } from './field.js';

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
  /** Additional sounds after sound, cycled per key on scheduled starts only. Defaults to none. */
  variants?: readonly T[];
  /** Omit for a distance-independent sound. */
  at?: { x: number; y: number };
  /** Override spatial pan, for example with a camera projection. Defaults to spatial pan or zero. */
  pan?: number;
  /** Defaults to 1. */
  gain?: number;
  /** Number of audible sources already combined in this cue, default 1. */
  count?: number;
  /** Multiply the representative gain by this function of audible count before ranking. Defaults to 1. */
  gainByCount?(count: number): number;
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

interface Group<T> {
  voice: Voice<T>;
  cooldownMs: number;
  next: number;
  gainByCount?: (count: number) => number;
  weight: number;
  distance: number;
}

function compare(a: Voice<unknown>, b: Voice<unknown>): number {
  return b.priority - a.priority || b.gain - a.gain;
}

function spatial(listener: Listener, at: { x: number; y: number }): { gain: number; pan: number } {
  const x = at.x - listener.x, y = at.y - listener.y;
  return { gain: Math.max(0, 1 - Math.hypot(x, y) / listener.radius), pan: spatialPan(listener, at.x, at.y) };
}

/**
 * Backend-independent one-shot scheduler. Use one instance per listener and a monotonic millisecond clock.
 * Submit only audible game information. The caller connects starts and stops to the playback engine.
 */
export class VoiceMixer<T> {
  private readonly active = new Map<number, Voice<T>>();
  private readonly ready = new Map<string, number>();
  private readonly rotation = new Map<string, number>();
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

  /** Release every voice and reset cooldowns and variant rotation, e.g. on scene change. Voice ids stay unique. */
  clear(): number[] {
    const ids = [...this.active.keys()];
    this.active.clear();
    this.ready.clear();
    this.rotation.clear();
    return ids;
  }

  private group(listener: Listener, events: Iterable<Cue<T>>, available?: (sound: T) => boolean): Map<string, Group<T>> {
    const groups = new Map<string, Group<T>>();
    for (const event of events) {
      const { key, priority = 0, cooldownMs = 0, gain = 1, count = 1 } = event;
      if (this.ready.has(key)) continue;
      const takes = (event.variants?.length ?? 0) + 1;
      const index = (this.rotation.get(key) ?? 0) % takes;
      const sound = index ? event.variants![index - 1] : event.sound;
      if (available && !available(sound)) continue;
      if (![gain, cooldownMs, priority].every(Number.isFinite) || gain < 0 || cooldownMs < 0) {
        throw new RangeError('priority must be finite and gain and cooldownMs finite and nonnegative');
      }
      const position = event.at ? (this.options.spatial ?? spatial)(listener, event.at) : { gain: 1, pan: 0 };
      if (!(position.gain >= 0 && Number.isFinite(position.gain) && Math.abs(position.pan) <= 1)) {
        throw new RangeError('spatial gain must be finite and nonnegative and pan in [-1, 1]');
      }
      const pan = event.pan ?? position.pan;
      checkPan(pan);
      if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('count must be a positive safe integer');
      const distance = this.options.grouping === 'nearest' && event.at
        ? Math.hypot(event.at.x - listener.x, event.at.y - listener.y) : 0;
      const volume = gain * position.gain;
      if (!(volume > 0)) continue;
      const nearest = this.options.grouping === 'nearest';
      const weight = nearest ? 0 : volume * count;
      const group = groups.get(key);
      const total = (group?.voice.count ?? 0) + count;
      const sum = (group?.weight ?? 0) + weight;
      if (!Number.isSafeInteger(total)) throw new RangeError('total count must be a safe integer');
      if (!Number.isFinite(sum)) throw new RangeError('total pan weight must be finite');

      const voice = { id: 0, key, sound, gain: volume, pan, priority, count: total };
      const replace = !group || (nearest ? distance < group.distance : compare(voice, group.voice) < 0);
      if (group && !nearest) {
        const previous = group.voice.pan;
        const mean = previous + (pan - previous) * (weight / sum);
        if (replace) voice.pan = mean;
        else group.voice.pan = mean;
      }
      if (replace) {
        // An iterable may reuse one cue object for the entire frame.
        groups.set(key, {
          voice, weight: sum, distance, cooldownMs, next: (index + 1) % takes,
          gainByCount: event.gainByCount?.bind(event),
        });
      } else {
        group.weight = sum;
        group.voice.count = total;
      }
    }
    for (const [key, { voice, gainByCount }] of groups) {
      if (gainByCount) voice.gain *= gainByCount(voice.count);
      if (!(voice.gain >= 0 && Number.isFinite(voice.gain))) {
        throw new RangeError('group gain must be finite and nonnegative');
      }
      if (!voice.gain) groups.delete(key);
    }
    return groups;
  }

  /** Pending ids coalesce across frames. An optional availability filter excludes selected sounds before grouping. */
  mix(nowMs: number, listener: Listener, events: Iterable<Cue<T>>, pending?: ReadonlySet<number>,
      available?: (sound: T) => boolean): Mix<T> {
    if (!Number.isFinite(nowMs)) throw new RangeError('nowMs must be finite');
    checkRadius(listener.radius);
    for (const [key, time] of this.ready) if (time <= nowMs) this.ready.delete(key);
    const groups = this.group(listener, events, available);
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
      const { cooldownMs, next } = groups.get(voice.key)!;
      if (cooldownMs) this.ready.set(voice.key, nowMs + cooldownMs);
      if (next) this.rotation.set(voice.key, next);
      else this.rotation.delete(voice.key);
    }
    return mix;
  }
}

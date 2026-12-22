import { VoiceMixer, type Cue, type Listener, type SpatialOptions, type Voice } from './index.js';

export type Channel = 'effects' | 'music';

export interface PlaybackOptions<T> extends SpatialOptions {
  /** Shared by scheduled effects, loops, music and fading sources. */
  capacity: number;
  /** Decoded PCM bytes. Default 32 MiB. Zero disables caching. */
  cacheBytes?: number;
  /** Playback clock deadline for one-shots. Default 500 ms. */
  maxDelayMs?: number;
  /** Minimum delay before retrying a failed load. Default 1000 ms. */
  retryMs?: number;
  /** Loop and music level transition. Default 200 ms. */
  fadeMs?: number;
  /** Default fetches String(sound) and decodes it. Return a buffer for synthesized sounds. */
  load?(sound: T, context: AudioContext, signal: AbortSignal): Promise<AudioBuffer | ArrayBuffer>;
  /** Defaults to a new AudioContext. The player owns and closes it. */
  context?(): AudioContext;
  /** Fresh, unconnected effects in signal order. The player wires and owns them. Default direct to destination. */
  output?(context: AudioContext): readonly AudioNode[];
  /** Monotonic playback clock, default performance.now(). */
  nowMs?(): number;
}

interface Playing<T> {
  voice: Voice<T>;
  channel: Channel;
  source?: AudioBufferSourceNode;
  volume?: GainNode;
  stereo?: StereoPannerNode;
  timer?: ReturnType<typeof setTimeout>;
}

interface Track<T> {
  sound: T;
  gain: number;
  pan: number;
  priority: number;
  loop: boolean;
  playing?: Playing<T>;
  loading?: boolean;
}

async function fetchSound(sound: unknown, _: AudioContext, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(String(sound), { signal });
  if (!response.ok) throw new Error(String(response.status));
  return response.arrayBuffer();
}

const center = { x: 0, y: 0, radius: 1 };
const bytes = (buffer: AudioBuffer) => buffer.length * buffer.numberOfChannels * 4;

/** Call unlock from a user gesture. One player owns one listener and one audio context. */
export class BrowserAudio<T = string> {
  private readonly mixer: VoiceMixer<T>;
  private readonly abort = new AbortController();
  private readonly cache = new Map<T, AudioBuffer>();
  private readonly loading = new Map<T, Promise<AudioBuffer | undefined>>();
  private readonly retry = new Map<T, number>();
  private readonly voices = new Map<number, Playing<T>>();
  private readonly loops = new Map<string, Track<T>>();
  private readonly enabled = { music: true, effects: true };
  private readonly now: () => number;
  private readonly fade: number;
  private readonly delay: number;
  private size = 0;
  private simulationMs = 0;
  private ctx?: AudioContext;
  private output: AudioNode[] = [];
  private closing?: Promise<void>;
  private suspending?: Promise<void>;
  private paused = false;
  private score?: Track<T>;
  private current?: Playing<T>;

  constructor(private readonly options: PlaybackOptions<T>) {
    this.mixer = new VoiceMixer(options.capacity, options);
    this.now = options.nowMs ?? (() => performance.now());
    this.delay = options.maxDelayMs ?? 500;
    this.fade = (options.fadeMs ?? 200) / 1000;
    if (![this.fade, options.cacheBytes ?? 0, options.retryMs ?? 0].every(n => n >= 0 && Number.isFinite(n)) ||
        !(this.delay > 0 && this.delay <= 2147483647)) {
      throw new RangeError('fadeMs, cacheBytes and retryMs must be finite and nonnegative and maxDelayMs in (0, 2147483647]');
    }
  }

  get active(): number { return this.voices.size; }
  get cachedBytes(): number { return this.size; }

  /** True while at least one channel can play. */
  get running(): boolean { return this.canPlay('music') || this.canPlay('effects'); }

  isEnabled(channel: Channel): boolean { return this.enabled[channel]; }

  private connectOutput(ctx: AudioContext): void {
    const nodes = this.options.output ? [...this.options.output(ctx)] : [];
    if (ctx.state === 'closed' || this.abort.signal.aborted ||
        new Set(nodes).size !== nodes.length ||
        nodes.some(node => node.context !== ctx || !node.numberOfInputs || !node.numberOfOutputs)) {
      throw new Error('output must contain distinct processing nodes from the open context');
    }
    // Validate the whole chain before taking ownership, especially before touching a foreign node.
    this.output = nodes;
    for (const [i, node] of nodes.entries()) node.connect(nodes[i + 1] ?? ctx.destination);
  }

  /** A first gesture while paused prepares the context without starting any tracks. */
  async unlock(): Promise<boolean> {
    if (this.abort.signal.aborted || this.closing || (this.paused && this.ctx)) return false;
    try {
      if (!this.ctx) {
        const ctx = this.options.context?.() ?? new AudioContext();
        try {
          this.connectOutput(ctx);
          this.ctx = ctx;
        } catch {
          this.closing = this.close(ctx);
          try { await this.closing; } finally { this.closing = undefined; }
          return false;
        }
      }
      const ctx = this.ctx;
      // suspend() may still report running when the game immediately unpauses.
      if (this.suspending && ctx.state === 'running') {
        await this.suspending;
        if (this.paused) return false;
      }
      if (this.abort.signal.aborted) return false;
      if (ctx.state !== 'running') await ctx.resume();
      if (this.paused && ctx.state === 'running' && !this.abort.signal.aborted) await this.suspend(ctx);
      if (!this.running) return false;
      this.refresh();
      return true;
    } catch { return false; }
  }

  private async suspend(ctx: AudioContext): Promise<void> {
    if (this.suspending) return this.suspending;
    this.suspending = ctx.suspend();
    try { await this.suspending; } finally { this.suspending = undefined; }
  }

  private async close(ctx: AudioContext): Promise<void> {
    for (const node of this.output) {
      try { node.disconnect(); } catch { /* Continue releasing the rest of the graph. */ }
    }
    this.output = [];
    this.ctx = undefined;
    if (ctx.state !== 'closed') await ctx.close();
  }

  private canPlay(channel: Channel): boolean {
    return this.enabled[channel] && !this.paused && this.ctx?.state === 'running' && !this.abort.signal.aborted;
  }

  private load(sound: T): Promise<AudioBuffer | undefined> {
    const hit = this.cache.get(sound);
    if (hit) {
      this.cache.delete(sound);
      this.cache.set(sound, hit);
      return Promise.resolve(hit);
    }
    const existing = this.loading.get(sound);
    if (existing) return existing;
    if (this.now() < (this.retry.get(sound) ?? -Infinity)) return Promise.resolve(undefined);
    const ctx = this.ctx!, signal = this.abort.signal;
    const job = Promise.resolve().then(async () => {
      if (signal.aborted) return;
      const data = await (this.options.load ?? fetchSound)(sound, ctx, signal);
      if (signal.aborted) return;
      const buffer = data instanceof ArrayBuffer ? await ctx.decodeAudioData(data) : data;
      if (signal.aborted) return;
      this.retry.delete(sound);
      const limit = this.options.cacheBytes ?? 32 * 1024 * 1024;
      if (bytes(buffer) <= limit) {
        this.cache.set(sound, buffer);
        this.size += bytes(buffer);
        while (this.size > limit) {
          const [key, oldest] = this.cache.entries().next().value!;
          this.cache.delete(key);
          this.size -= bytes(oldest);
        }
      }
      return buffer;
    }).catch(() => {
      if (!signal.aborted) this.retry.set(sound, this.now() + (this.options.retryMs ?? 1000));
      return undefined;
    }).finally(() => this.loading.delete(sound));
    this.loading.set(sound, job);
    return job;
  }

  private release(id: number, ended = false): void {
    const p = this.voices.get(id);
    if (!p) return;
    this.voices.delete(id);
    this.mixer.ended(id);
    clearTimeout(p.timer);
    if (this.current === p) this.current = undefined;
    if (this.score?.playing === p) this.score = undefined;
    for (const [key, track] of this.loops) if (track.playing === p) this.loops.delete(key);
    if (p.source) {
      p.source.onended = null;
      if (!ended) {
        try { p.source.stop(); } catch { /* A failed start leaves the node unstarted. */ }
      }
      p.source.disconnect();
    }
    p.volume?.disconnect();
    p.stereo?.disconnect();
  }

  private start(p: Playing<T>, buffer: AudioBuffer, loop: boolean, pan: number): boolean {
    const ctx = this.ctx!;
    clearTimeout(p.timer);
    try {
      const source = p.source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = loop;
      const volume = p.volume = ctx.createGain();
      volume.gain.value = loop ? 0 : p.voice.gain;
      source.connect(volume);
      const stereo = p.stereo = ctx.createStereoPanner?.();
      const output = this.output[0] ?? ctx.destination;
      if (stereo) {
        stereo.pan.value = pan;
        volume.connect(stereo).connect(output);
      } else volume.connect(output);
      source.onended = () => this.release(p.voice.id, true);
      source.start();
      if (loop) this.ramp(volume.gain, p.voice.gain);
      return true;
    } catch {
      this.release(p.voice.id);
      return false;
    }
  }

  /** Cooldowns use simulationMs. The returned voices are scheduled, including those awaiting decoding. */
  mix(simulationMs: number, listener: Listener, events: Iterable<Cue<T>>): Voice<T>[] {
    if (!this.canPlay('effects')) return [];
    // Keep sustained tracks outside the game's cooldown key space.
    const now = this.now();
    const cues = Array.from(events, cue => ({
      ...cue, key: ':' + cue.key, gainByCount: cue.gainByCount?.bind(cue),
    }));
    const pending = new Set<number>();
    for (const [id, p] of this.voices) if (!p.source) pending.add(id);
    const mix = this.mixer.mix(simulationMs, listener, cues, pending,
      sound => now >= (this.retry.get(sound) ?? -Infinity));
    this.simulationMs = simulationMs;
    for (const id of mix.stop) this.release(id);
    for (const voice of mix.start) {
      voice.key = voice.key.slice(1);
      const p: Playing<T> = { voice: { ...voice }, channel: 'effects' };
      const id = voice.id, deadline = this.now() + this.delay;
      this.voices.set(id, p);
      p.timer = setTimeout(() => this.release(id), this.delay);
      void this.load(voice.sound).then(buffer => {
        if (!this.voices.has(id)) return;
        if (!buffer || !this.canPlay('effects') || this.now() >= deadline) return this.release(id);
        this.start(p, buffer, false, p.voice.pan);
      });
    }
    return mix.start;
  }

  private ramp(param: AudioParam, value: number): void {
    const time = this.ctx!.currentTime;
    const current = param.value;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(time);
    else param.cancelScheduledValues(time);
    // A completed ramp may have ended long ago. Anchor the next one at this change.
    param.setValueAtTime(this.fade ? current : value, time);
    if (this.fade) param.linearRampToValueAtTime(value, time + this.fade);
  }

  private fadeOut(p?: Playing<T>): void {
    if (!p?.source || !this.voices.has(p.voice.id)) return;
    if (!this.fade) return this.release(p.voice.id);
    this.mixer.level(p.voice.id, 0, -Number.MAX_VALUE);
    this.ramp(p.volume!.gain, 0);
    p.source.stop(this.ctx!.currentTime + this.fade);
  }

  /** Reuse a key while moving a loop. Zero gain fades it out. Default centered, priority zero. */
  loop(key: string, sound: T, gain: number, pan = 0, priority = 0): void {
    this.track(key, sound, gain, pan, priority, true);
  }

  /** Keep the current score until its replacement is ready. Default loop, priority 1. Zero gain stops it. */
  music(sound: T, gain: number, loop = true, priority = 1): void {
    this.track(undefined, sound, gain, 0, priority, loop);
  }

  private track(key: string | undefined, sound: T, gain: number, pan: number, priority: number, loop: boolean): void {
    const channel = key === undefined ? 'music' : 'effects';
    if (this.abort.signal.aborted || !this.enabled[channel]) return;
    if (![gain, pan, priority].every(Number.isFinite) || gain < 0 || Math.abs(pan) > 1) {
      throw new RangeError('gain, pan and priority must be finite with gain nonnegative and pan in [-1, 1]');
    }
    let track = key === undefined ? this.score : this.loops.get(key);
    if (!gain || !track || track.sound !== sound || track.loop !== loop) {
      if (key === undefined) {
        this.score = undefined;
        if (!gain) {
          this.fadeOut(this.current);
          this.current = undefined;
        }
      } else {
        this.loops.delete(key);
        this.fadeOut(track?.playing);
      }
      if (!gain) return;
      track = { sound, gain, pan, priority, loop };
      if (key === undefined) {
        if (this.current && this.current.voice.sound === sound && this.current.source?.loop === loop) track.playing = this.current;
        this.score = track;
      } else this.loops.set(key, track);
    }
    Object.assign(track, { gain, pan, priority });
    const p = track.playing;
    if (p) {
      this.mixer.level(p.voice.id, gain, priority);
      if (p.voice.gain !== gain) this.ramp(p.volume!.gain, gain);
      if (p.stereo && p.voice.pan !== pan) this.ramp(p.stereo.pan, pan);
      Object.assign(p.voice, { gain, pan, priority });
    } else this.prepare(key, track);
  }

  private prepare(key: string | undefined, track: Track<T>): void {
    const channel = key === undefined ? 'music' : 'effects';
    if (track.playing || track.loading || !this.canPlay(channel)) return;
    track.loading = true;
    void this.load(track.sound).then(buffer => {
      track.loading = false;
      if (!buffer || !this.canPlay(channel) || track !== (key === undefined ? this.score : this.loops.get(key))) return;
      const old = key === undefined ? this.current : undefined;
      if (old) this.mixer.level(old.voice.id, 0, -Number.MAX_VALUE);
      const { stop, start } = this.mixer.mix(this.simulationMs, center, [{
        key: '', sound: track.sound, gain: track.gain, priority: track.priority,
      }]);
      for (const id of stop) this.release(id);
      if (!start.length) return;
      const p: Playing<T> = { voice: { ...start[0], pan: track.pan }, channel };
      this.voices.set(p.voice.id, p);
      if (!this.start(p, buffer, track.loop, track.pan)) return;
      track.playing = p;
      if (key === undefined) {
        this.current = p;
        this.fadeOut(old);
      }
    });
  }

  private refresh(): void {
    if (this.score) this.prepare(undefined, this.score);
    for (const [key, track] of this.loops) this.prepare(key, track);
  }

  setEnabled(channel: Channel, enabled: boolean): void {
    this.enabled[channel] = enabled;
    if (enabled) return;
    if (channel === 'music') this.score = undefined;
    else this.loops.clear();
    for (const [id, p] of this.voices) if (p.channel === channel) this.release(id);
  }

  async setPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    if (!this.ctx || this.abort.signal.aborted) return;
    if (paused) {
      for (const [id, p] of this.voices) if (!p.source) this.release(id);
      await this.suspend(this.ctx);
    } else await this.unlock();
  }

  clear(): void {
    this.score = undefined;
    this.loops.clear();
    for (const id of this.mixer.clear()) this.release(id);
    this.simulationMs = 0;
  }

  async dispose(): Promise<void> {
    if (this.abort.signal.aborted) return this.closing;
    this.abort.abort();
    this.clear();
    this.cache.clear();
    this.loading.clear();
    this.retry.clear();
    this.size = 0;
    if (this.ctx) this.closing = this.close(this.ctx);
    return this.closing;
  }
}

import { expect, it, vi } from 'vitest';
import { BrowserAudio, type PlaybackOptions } from '../src/browser.js';

const listener = { x: 0, y: 0, radius: 10 };
const cue = (sound: string, priority = 0) => ({ key: sound, sound, priority });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const buffer = { length: 8, numberOfChannels: 1 } as AudioBuffer;
function setup(options: Partial<PlaybackOptions<string>> = {}) {
  const param = () => ({ value: 0, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
  const node = () => ({
    connect: vi.fn((n: unknown) => n), disconnect: vi.fn(), numberOfInputs: 1, numberOfOutputs: 1,
  });
  const source = () => ({ ...node(), loop: false, start: vi.fn(), stop: vi.fn(), onended: null as (() => void) | null });
  const sources: ReturnType<typeof source>[] = [];
  const gains: ReturnType<typeof param>[] = [];
  const outputs: ReturnType<typeof node>[] = [];
  const ctx = {
    state: 'suspended', currentTime: 10, destination: node(),
    async resume() { this.state = 'running'; },
    async suspend() { this.state = 'suspended'; },
    close: vi.fn(), decodeAudioData: vi.fn(async () => buffer),
    createGain() {
      const gain = param(), volume = { ...node(), gain, context: this };
      gains.push(gain);
      outputs.push(volume);
      return volume;
    },
    createStereoPanner() {
      const stereo = { ...node(), pan: param(), context: this };
      outputs.push(stereo);
      return stereo;
    },
    createBufferSource() { const s = source(); sources.push(s); return s; },
  };
  const load = vi.fn(async () => new ArrayBuffer(8));
  const audio = new BrowserAudio<string>({ capacity: 2, context: () => ctx as unknown as AudioContext, load, ...options });
  return { audio, sources, gains, load, ctx, outputs };
}

it('groups arrows at the nearest audible point, keeps cooldown in simulation time and steals the actual source', async () => {
  const { audio, sources } = setup({ capacity: 1, grouping: 'nearest',
    spatial: (l, p) => ({ gain: (1 - Math.abs(p.y) / l.radius) ** 1.5, pan: p.y / l.radius }) });
  const arrows = [-5, 2].map(y => ({ ...cue('bow'), at: { x: 0, y }, cooldownMs: 100 }));
  expect(audio.mix(1, listener, arrows)).toEqual([]);
  await audio.unlock();
  expect(audio.mix(1, listener, arrows)[0]).toMatchObject({ count: 2, pan: 0.2, gain: 0.8 ** 1.5 });
  await settle();
  const late = sources[0].onended!;
  audio.mix(2, listener, [cue('alarm', 2)]);
  await settle();
  expect(sources[0].stop).toHaveBeenCalledOnce();
  late();
  expect(audio.active).toBe(1);
  sources[1].onended!();
  expect(audio.mix(100, listener, arrows)).toEqual([]);
  expect(audio.mix(101, listener, arrows)).toHaveLength(1);
  await audio.dispose();
});

it('shares downloads and decoding, bounds PCM by bytes and releases on failed load and retry', async () => {
  let clock = 0;
  const { audio, load, ctx } = setup({ cacheBytes: 32, nowMs: () => clock, retryMs: 5 });
  await audio.unlock();
  audio.mix(1, listener, [cue('arrow'), { ...cue('arrow'), key: 'other' }]);
  await settle();
  expect(load).toHaveBeenCalledOnce();
  expect(ctx.decodeAudioData).toHaveBeenCalledOnce();
  audio.clear();
  ctx.decodeAudioData.mockRejectedValueOnce(new Error('decode'));
  for (const t of [0, 4, 5]) {
    clock = t;
    audio.mix(10, listener, [cue('engine')]);
    await settle();
    expect(audio.active).toBe(Number(t === 5));
  }
  expect(load).toHaveBeenCalledTimes(3);
  expect(audio.cachedBytes).toBe(32);
  audio.mix(11, listener, [cue('arrow')]);
  await settle();
  expect(load).toHaveBeenCalledTimes(4);
  await audio.dispose();
  expect(audio.cachedBytes).toBe(0);
});

it.each(['mute', 'pause', 'expired', 'dispose', 'steal'])('drops a pending shot after %s', async reason => {
  let clock = 0, release!: (b: AudioBuffer) => void;
  const pending = new Promise<AudioBuffer>(resolve => { release = resolve; });
  const { audio, sources, ctx } = setup({ capacity: 1, maxDelayMs: 350, nowMs: () => clock,
    load: async sound => sound === 'arrow' ? pending : buffer });
  await audio.unlock();
  audio.mix(0, listener, [cue('arrow')]);
  await Promise.resolve();
  if (reason === 'mute') { audio.setEnabled('effects', false); audio.setEnabled('effects', true); }
  if (reason === 'pause') { await audio.setPaused(true); await audio.setPaused(false); }
  if (reason === 'expired') clock = 350;
  if (reason === 'dispose') await audio.dispose();
  if (reason === 'steal') audio.mix(1, listener, [cue('horn', 2)]);
  release(buffer);
  await settle();
  expect(sources).toHaveLength(Number(reason === 'steal'));
  expect(audio.active).toBe(sources.length);
  await audio.dispose();
  expect(ctx.close).toHaveBeenCalledOnce();
  expect(await audio.unlock()).toBe(false);
});

it('anchors a fade at the time the level changes after a long steady interval', async () => {
  const { audio, gains, ctx } = setup();
  await audio.unlock();
  audio.loop('engine', 'motor', 1);
  await settle();
  const gain = gains[0];
  gain.value = 1;
  ctx.currentTime += 2;
  audio.loop('engine', 'motor', 0);
  expect(gain.setValueAtTime).toHaveBeenLastCalledWith(1, 12);
  expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, 12.2);
  await audio.dispose();
});

it('moves a single tank engine, fades it out and keeps the score when a pending switch reverses', async () => {
  let release!: (b: AudioBuffer) => void;
  const pending = new Promise<AudioBuffer>(resolve => { release = resolve; });
  const { audio, sources, gains } = setup({ load: async sound => sound === 'battle' ? pending : buffer });
  audio.music('calm', 1);
  expect(sources).toHaveLength(0);
  await audio.unlock();
  audio.loop('tank-2', 'engine', 0.3);
  await settle();
  audio.music('battle', 1);
  audio.loop('tank-2', 'engine', 0.8, -0.5);
  audio.music('calm', 1);
  release(buffer);
  await settle();
  expect(sources).toHaveLength(2);
  expect(gains[1].linearRampToValueAtTime).toHaveBeenLastCalledWith(0.8, 10.2);
  audio.loop('tank-2', 'engine', 0);
  expect(sources[1].stop).toHaveBeenCalledWith(10.2);
  expect(sources[0].stop).not.toHaveBeenCalled();
  audio.setEnabled('effects', false);
  expect(audio.active).toBe(1);
  audio.music('battle', 1, false);
  await settle();
  expect(sources[0].stop).toHaveBeenCalledWith(10.2);
  expect(sources[2].loop).toBe(false);
  audio.setEnabled('music', false);
  expect(audio.active).toBe(0);
  await audio.dispose();
});

it.each([1, 2])('refreshes a pending arrow without stealing a second slot at capacity %i', async capacity => {
  let now = 0, release!: (b: AudioBuffer) => void;
  const pending = new Promise<AudioBuffer>(resolve => { release = resolve; });
  const { audio, sources } = setup({ capacity, maxDelayMs: 350, nowMs: () => now,
    load: async sound => sound === 'arrow' ? pending : buffer });
  await audio.unlock();
  if (capacity === 2) audio.loop('tank', 'engine', 1);
  await settle();
  audio.mix(0, listener, [cue('arrow', 1)]);
  now = 200;
  audio.mix(5, listener, [cue('arrow', 1)]);
  now = 400;
  release(buffer);
  await settle();
  expect(sources).toHaveLength(capacity);
  expect(sources[0].stop).not.toHaveBeenCalled();
  expect(audio.active).toBe(capacity);
  await audio.dispose();
});

it('does not steal music for a sound still in retry backoff', async () => {
  const { audio, sources } = setup({ capacity: 1, load: async sound => {
    if (sound === 'missing') throw new Error();
    return buffer;
  } });
  await audio.unlock();
  audio.mix(0, listener, [cue('missing', 2)]);
  await settle();
  audio.music('score', 1);
  await settle();
  expect(audio.mix(1, listener, [cue('missing', 2)])).toEqual([]);
  expect(sources[0].stop).not.toHaveBeenCalled();
  await audio.dispose();
});

it.each([true, false])('shares a single owned output across effects and music with stereo=%s', async stereo => {
  const output = vi.fn((ctx: AudioContext) => [ctx.createGain(), ctx.createGain()]);
  const { audio, outputs, ctx, sources, load } = setup({ output });
  if (!stereo) Object.assign(ctx, { createStereoPanner: undefined });
  await audio.setPaused(true);
  audio.music('score', 1);
  expect(await audio.unlock()).toBe(false);
  expect(ctx.state).toBe('suspended');
  expect(load).not.toHaveBeenCalled();
  await audio.setPaused(false);
  expect(audio.running).toBe(true);
  audio.mix(0, listener, [cue('radio')]);
  await settle();
  expect(sources).toHaveLength(2);
  const [master, compressor] = outputs;
  expect(master.connect).toHaveBeenCalledWith(compressor);
  expect(compressor.connect).toHaveBeenCalledWith(ctx.destination);
  expect(outputs.filter(n => n.connect.mock.calls.some(([target]) => target === master))).toHaveLength(2);
  audio.setEnabled('music', false);
  expect(audio.isEnabled('music')).toBe(false);
  expect(audio.active).toBe(1);
  audio.setEnabled('effects', false);
  expect(audio.running).toBe(false);
  expect(audio.active).toBe(0);
  audio.setEnabled('music', true);
  expect(await audio.unlock()).toBe(true);
  audio.clear();
  expect(output).toHaveBeenCalledOnce();
  expect(master.disconnect).not.toHaveBeenCalled();
  await Promise.all([audio.dispose(), audio.dispose()]);
  expect(master.disconnect).toHaveBeenCalledOnce();
  expect(compressor.disconnect).toHaveBeenCalledOnce();
  expect(ctx.close).toHaveBeenCalledOnce();
});

it.each(['foreign', 'duplicate', 'source', 'throw', 'connect'])('closes a failed %s output and retries on a fresh context', async reason => {
  const bad = setup(), good = setup();
  const foreign = good.ctx.createGain();
  const context = vi.fn().mockReturnValueOnce(bad.ctx).mockReturnValue(good.ctx);
  const audio = new BrowserAudio({ capacity: 1, context, load: good.load, output(ctx) {
    if (ctx === good.ctx as unknown as AudioContext) return [];
    if (reason === 'throw') throw new Error('device');
    const master = ctx.createGain(), last = ctx.createGain();
    if (reason === 'foreign') return [master, foreign as unknown as AudioNode];
    if (reason === 'duplicate') return [master, master];
    if (reason === 'source') Object.assign(last, { numberOfInputs: 0 });
    if (reason === 'connect') bad.outputs[1].connect.mockImplementation(() => { throw new Error('connect'); });
    return [master, last];
  } });
  audio.loop('motor', 'idle', 1);
  expect(await audio.unlock()).toBe(false);
  expect(bad.ctx.close).toHaveBeenCalledOnce();
  expect(foreign.disconnect).not.toHaveBeenCalled();
  if (reason === 'connect') expect(bad.outputs[0].disconnect).toHaveBeenCalledOnce();
  else for (const node of bad.outputs) expect(node.connect).not.toHaveBeenCalled();
  expect(await audio.unlock()).toBe(true);
  await settle();
  expect(good.outputs.at(-1)!.connect).toHaveBeenCalledWith(good.ctx.destination);
  expect(good.sources[0].start).toHaveBeenCalledOnce();
  await audio.dispose();
});

it('retries a denied resume without rebuilding the graph and honors a quick unpause', async () => {
  const output = vi.fn((ctx: AudioContext) => [ctx.createGain()]);
  const { audio, ctx } = setup({ output });
  vi.spyOn(ctx, 'resume').mockRejectedValueOnce(new Error('locked'));
  expect(await audio.unlock()).toBe(false);
  expect(await audio.unlock()).toBe(true);
  ctx.suspend = async () => { await settle(); ctx.state = 'suspended'; };
  await Promise.all([audio.setPaused(true), audio.setPaused(false)]);
  expect(audio.running).toBe(true);
  expect(output).toHaveBeenCalledOnce();
  await audio.dispose();
});

it('keeps the selected variant during backoff without stealing a playing loop', async () => {
  let now = 0;
  const { audio, sources } = setup({ capacity: 1, retryMs: 10, nowMs: () => now,
    load: async sound => {
      if (sound === 'first' && !now) throw new Error('offline');
      return buffer;
    } });
  await audio.unlock();
  const shots = [{ ...cue('first', 2), variants: ['second'] }];
  for (const sound of ['first', 'second']) {
    expect(audio.mix(0, listener, shots)[0].sound).toBe(sound);
    await settle();
  }
  audio.loop('engine', 'idle', 1, 0, 2);
  sources[0].onended!();
  await settle();
  expect(audio.mix(1, listener, shots)).toEqual([]);
  expect(sources[1].stop).not.toHaveBeenCalled();
  now = 10;
  expect(audio.mix(2, listener, [{ ...shots[0], priority: 3 }])[0].sound).toBe('first');
  await settle();
  expect(sources[1].stop).toHaveBeenCalledOnce();
  await audio.dispose();
});

it('keeps the gain policy of a cue class when scheduling a burst', async () => {
  class Gun {
    key = 'gun';
    sound = 'report';
    gain = 0.5;
    gainByCount(count: number) { return count; }
  }
  const { audio } = setup();
  await audio.unlock();
  expect(audio.mix(0, listener, [new Gun(), new Gun()])[0].gain).toBe(1);
  await audio.dispose();
});

it('does not resume live sources when a newer pause supersedes an unpause', async () => {
  const { audio, ctx, sources } = setup();
  await audio.unlock();
  audio.loop('engine', 'motor', 1);
  await settle();
  expect(sources[0].start).toHaveBeenCalledOnce();
  const resume = vi.spyOn(ctx, 'resume');
  ctx.suspend = async () => { await settle(); ctx.state = 'suspended'; };
  await Promise.all([audio.setPaused(true), audio.setPaused(false), audio.setPaused(true)]);
  expect(ctx.state).toBe('suspended');
  expect(resume).not.toHaveBeenCalled();
  await audio.setPaused(false);
  expect(audio.running).toBe(true);
  await audio.dispose();
});

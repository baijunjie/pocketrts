import { SourceField } from '@pocketrts/audio/core';
import { BrowserAudio } from '@pocketrts/audio/kit';

// Synthesized stand-ins keep this World War II convoy example independent of asset hosting.
async function synth(sound, ctx) {
  const engine = sound === 'diesel';
  const frequency = { diesel: 48, report: 84, echo: 66, radio: 880 }[sound];
  const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate;
    const envelope = engine ? 0.25 : Math.exp(-(sound === 'radio' ? 30 : 7) * t);
    samples[i] = envelope * Math.sin(2 * Math.PI * frequency * t);
  }
  return buffer;
}

export function createConvoy() {
  return new BrowserAudio({
    capacity: 4, load: synth, grouping: 'nearest',
    output(ctx) {
      const master = ctx.createGain();
      master.gain.value = 0.4;
      return [master, ctx.createDynamicsCompressor()];
    },
  });
}

// Call from a click. The caller owns the player even while unlock is pending.
export async function playConvoy(audio) {
  if (!await audio.unlock()) throw new Error('Audio could not start');

  const listener = { x: 0, y: 0, radius: 100 };
  const vehicles = new SourceField(listener);
  for (const x of [-70, -25, -40]) vehicles.add('column', x, 0);
  const engine = vehicles.get('column');
  audio.loop('column', 'diesel', engine.gain, engine.pan);
  const gun = {
    key: 'battery', sound: 'report', variants: ['echo'], cooldownMs: 300,
    gainByCount: count => Math.min(1, count * 0.35),
  };
  return audio.mix(0, listener, [
    { ...gun, at: { x: -85, y: 0 } },
    { ...gun, at: { x: 30, y: 0 } },
    { key: 'order', sound: 'radio', gain: 0.2, priority: 2 },
  ]);
}

import { BrowserAudio } from '@pocketrts/audio/kit';
import { createConvoy, playConvoy } from '../examples/convoy.mjs';

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function until(condition, message) {
  const deadline = performance.now() + 4000;
  while (!condition()) {
    check(performance.now() < deadline, message);
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}

// Run from a browser gesture with the package imports resolved by a bundler or import map.
export async function verifyAudio() {
  const convoy = createConvoy();
  try {
    const salvo = await playConvoy(convoy);
    const guns = salvo.find(voice => voice.key === 'battery');
    check(guns.count === 2 && guns.pan === 0.3 && salvo.length === 2, 'salvo or radio');
    await until(() => convoy.active === 3, 'engine and one-shots');
    await until(() => convoy.active === 1, 'one-shot cleanup');
    convoy.loop('column', 'diesel', 0);
    await until(() => !convoy.active, 'engine fade');
  } finally { await convoy.dispose(); }

  let ctx, meter, finish, signal;
  let attempts = 0, clock = 0;
  const audio = new BrowserAudio({
    capacity: 3, cacheBytes: 4096, fadeMs: 50, retryMs: 10, nowMs: () => clock,
    output(context) {
      ctx = context;
      const master = ctx.createGain();
      master.gain.value = 0.9;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -16;
      compressor.ratio.value = 5;
      meter = ctx.createAnalyser();
      return [master, compressor, meter];
    },
    async load(sound, context, abort) {
      check(context === ctx && ctx instanceof AudioContext, 'native context');
      if (sound === 'late') {
        signal = abort;
        await new Promise(resolve => { finish = resolve; });
      }
      if (sound === 'retry' && !attempts++) throw new Error('offline');
      const buffer = ctx.createBuffer(1, 1024, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = 0.15 * Math.sin(i * Math.PI / 64);
      return buffer;
    },
  });
  try {
    await audio.setPaused(true);
    check(!await audio.unlock() && ctx.state === 'suspended', 'paused gesture');
    audio.loop('track', 'motor', 1);
    await audio.setPaused(false);
    const samples = new Float32Array(meter.fftSize);
    await until(() => {
      meter.getFloatTimeDomainData(samples);
      return samples.some(v => Math.abs(v) > 0.01);
    }, 'no signal through custom output');
    audio.music('march', 0.4);
    await until(() => audio.active === 2, 'score');
    audio.loop('track', 'idle', 0.5, -0.5);
    await until(() => audio.active === 3, 'overlapping loop fade');
    await until(() => audio.active === 2, 'old loop not released');
    audio.setEnabled('effects', false);
    check(audio.active === 1 && audio.running, 'muting effects stopped music');
    await audio.setPaused(true);
    check(ctx.state === 'suspended', 'pause');
    await audio.setPaused(false);
    audio.setEnabled('music', false);
    check(!audio.running && !audio.active, 'channel stops');
    audio.setEnabled('effects', true);
    const shot = sound => audio.mix(clock, { x: 0, y: 0, radius: 1 }, [{ key: sound, sound }]);
    shot('retry');
    await until(() => !audio.active, 'failed load');
    check(attempts === 1 && !shot('retry').length, 'retry backoff');
    clock = 10;
    shot('retry');
    await until(() => attempts === 2 && !audio.active, 'retry and release');
    check(audio.cachedBytes === 4096, 'PCM limit');
    shot('late');
    await until(() => finish, 'pending load');
    await audio.dispose();
    finish();
    await new Promise(resolve => setTimeout(resolve, 0));
    check(signal.aborted && ctx.state === 'closed' && !audio.cachedBytes && !audio.active, 'late cleanup');
    check(!await audio.unlock(), 'reopened disposed player');
  } finally { await audio.dispose(); }

  const foreign = new AudioContext();
  const contexts = [];
  const retry = new BrowserAudio({
    capacity: 1,
    output(context) {
      contexts.push(context);
      return contexts.length === 1 ? [foreign.createGain()] : [];
    },
  });
  try {
    check(!await retry.unlock() && contexts[0].state === 'closed', 'foreign output accepted');
    check(foreign.state !== 'closed' && await retry.unlock(), 'foreign ownership or retry');
  } finally {
    await retry.dispose();
    await foreign.close();
  }
}

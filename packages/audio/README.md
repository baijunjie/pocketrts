# @pocketrts/audio

Schedule one-shot sounds for a listener in a game world. The mixer combines related cues, computes stereo pan and distance attenuation, and limits simultaneous voices. The game chooses assets and decides which events the listener may hear. Use Core with your own player or Kit for managed Web Audio playback.

Try the [spatial audio demo](../../apps/audio-demo) to hear how the voice limit affects a burst of sounds.

## Install

Install `@pocketrts/audio` on its own. It ships as an ES module with TypeScript types and has no runtime dependencies.

## Interface

- **Core** — `@pocketrts/audio/core` and `@pocketrts/audio` expose the same source grouping and voice scheduling tools for use with any playback engine.
- **Kit** — `@pocketrts/audio/kit` connects the scheduler to Web Audio and manages loading, playback and cleanup.

| Export | Role |
|--------|------|
| `SpatialOptions` | Customize distance attenuation, stereo positioning and cue grouping. |
| `Listener` | Describe the listener's position, hearing radius and orientation. |
| `SourceField` | Group audible sources by key for one frame and keep the strongest position for each group. |
| `FieldOptions` | Customize distance falloff and stereo projection for source groups. |
| `SourceMix` | Describe a group's representative position, gain, pan and audible source count. |
| `Cue` | Describe an event's priority, grouping, cooldown, recording variants, pan and gain by source count. |
| `VoiceMixer` | Schedule playback across frames, track active voices and enforce the voice limit. |
| `Mix` | Identify which voices the playback engine should stop and start. |
| `Voice` | Describe a scheduled sound with its playback identity, gain and stereo pan. |
| `BrowserAudio` (Kit) | Manage playback, channel controls and a shared output chain for effects, loops and music under one voice limit. |
| `PlaybackOptions`, `Channel` (Kit) | Configure loading, caching, playback and output processing and identify the effects and music channels. |

## Route the whole mix

```ts
import { BrowserAudio } from '@pocketrts/audio/kit';

const audio = new BrowserAudio({
  capacity: 24,
  output(ctx) {
    const master = ctx.createGain();
    master.gain.value = 0.8;
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.ratio.value = 4;
    return [master, compressor];
  },
});
```

Call `await audio.unlock()` from a user gesture. Return fresh, unconnected processing nodes from the supplied context in signal order. Kit connects every voice after its gain and stereo stage through this chain to the real destination. Omit `output` or return `[]` for direct playback. The optional `context()` factory transfers ownership of its context to Kit.

- A factory error, duplicate node, foreign context, missing input or output, or failed connection makes unlock return false. Kit validates the whole chain before wiring it, disconnects a partially wired chain and closes the failed context. A later gesture can start over. Foreign nodes are left alone. A denied resume keeps the valid graph for a retry.
- A first gesture while paused prepares the context, keeps it suspended and returns false. Call `await audio.setPaused(false)` to resume. Use `audio.running` to skip scene updates while playback is unavailable. `audio.isEnabled('effects')` and `audio.isEnabled('music')` report the independent switches even while paused.
- `clear()` stops voices and resets cooldowns and variant rotation while keeping the chain, decoded cache and retry history. `await audio.dispose()` also aborts loads, empties the cache, disconnects the chain and closes the context permanently.

## Group a volley or a moving column

Pass raw positioned cues to `mix` with `grouping: 'nearest'` to use the closest audible cue, or keep the default gain-weighted pan. Use a per-frame `SourceField` when the representative decides which asset to play or when several vehicles drive one loop. Filter out hidden or otherwise inaudible game events first.

```ts
import { SourceField } from '@pocketrts/audio/core';

const listener = { x: 0, y: 0, radius: 100 };
const field = new SourceField<string>(listener, { falloff: 1.5 });
field.add('guns', -75, 0);
field.add('guns', 20, 0);
const { gain, pan, count } = field.get('guns');
audio.mix(0, listener, [{
  key: 'guns', sound: 'report-a.ogg', variants: ['report-b.ogg'],
  gain, pan, count, cooldownMs: 250,
  gainByCount: n => Math.min(1, 0.5 + n * 0.1),
}]);
```

`gainAt(x, y, radius?)` applies the falloff exponent to linear distance gain. Pass a sampled gain as the fourth argument of `add` to reuse it across groups. Zero gain is ignored. The highest gain wins, with ties going to the first source. Supply `pan(x, y)` in the field options for camera projection. Iterate the field for audible groups or use `get(key)` for a silent fallback to fade a missing loop. Omit `at` on already attenuated cues. An explicit `pan` overrides stereo positioning only.

A cue represents one source by default. Positive safe integer counts add together and weight the default pan. The representative's `gainByCount` returns a nonnegative multiplier applied before voice ranking. Zero suppresses the group. Each scheduled start advances the key through `sound` and its additional `variants`, even if playback later fails. Cooldown, retry backoff and losing a capacity contest do not advance it. Use stable keys for rotating sets. Core callers can pass a fifth argument to `mix`, a predicate on the selected sound, to exclude unavailable recordings before grouping.

## Run the convoy example

From the repository root, build and serve the package locally.

```sh
pnpm --filter @pocketrts/audio build
python3 -m http.server 8080 --bind 127.0.0.1 --directory packages/audio
```

Open [the convoy example](http://127.0.0.1:8080/examples/convoy.html) and press **Play convoy**. The [example module](examples/convoy.mjs) synthesizes a diesel loop, near and far artillery and a radio confirmation. Press **Stop convoy** to release the player.

To run the [real Web Audio checks](tests/web-audio.mjs) on that page, stop the convoy, run the following in the browser console and click the heading once. The check uses the page's import map and reports completion in the console.

```js
const { verifyAudio } = await import('../tests/web-audio.mjs');
document.querySelector('h1').onclick = async () => {
  await verifyAudio();
  console.log('Web Audio checks passed');
};
```

## License

MIT

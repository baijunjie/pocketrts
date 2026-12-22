# @pocketrts/audio

Schedule one-shot sounds for a listener in a game world. The mixer combines related cues, computes stereo pan and distance attenuation, and limits simultaneous voices. The game chooses assets and decides which events the listener may hear. Use Core with your own player or Kit for managed Web Audio playback.

Try the [spatial audio demo](../../apps/audio-demo) to hear how the voice limit affects a burst of sounds.

## Install

Install `@pocketrts/audio` on its own. It ships as an ES module with TypeScript types and has no runtime dependencies.

## Interface

- **Core** — `@pocketrts/audio/core` and `@pocketrts/audio` expose the same scheduler for a game that supplies its own playback engine.
- **Kit** — `@pocketrts/audio/kit` connects the scheduler to Web Audio and manages loading, playback and cleanup.

| Export | Role |
|--------|------|
| `SpatialOptions` | Customize distance attenuation, stereo positioning and cue grouping. |
| `Listener` | Describe the listener's position, hearing radius and orientation. |
| `Cue` | Describe a sound event and its playback priority, grouping and cooldown. |
| `VoiceMixer` | Schedule playback across frames, track active voices and enforce the voice limit. |
| `Mix` | Identify which voices the playback engine should stop and start. |
| `Voice` | Describe a scheduled sound with its playback identity, gain and stereo pan. |
| `BrowserAudio` (Kit) | Unlock audio, play effects, loops and music under a shared voice limit, pause playback and dispose of audio resources. |
| `PlaybackOptions`, `Channel` (Kit) | Configure asset loading, cache and playback policies and identify the effects and music controls. |

## License

MIT

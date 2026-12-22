# @pocketrts/audio

Schedule one-shot sounds for a listener in a game world. The mixer combines related cues, computes stereo pan and distance attenuation, and limits simultaneous voices. The game decides which events the listener may hear and handles assets and playback.

Try the [spatial audio demo](../../apps/audio-demo) to hear how the voice limit affects a burst of sounds.

## Install

Install `@pocketrts/audio` on its own. It ships as an ES module with TypeScript types and has no runtime dependencies.

## Interface

| Export | Role |
|--------|------|
| `Listener` | Describe the listener's position, hearing radius and orientation. |
| `Cue` | Describe a sound event and its playback priority, grouping and cooldown. |
| `VoiceMixer` | Schedule playback across frames, track active voices and enforce the voice limit. |
| `Mix` | Identify which voices the playback engine should stop and start. |
| `Voice` | Describe a scheduled sound with its playback identity, gain and stereo pan. |

## License

MIT

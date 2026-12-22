# Spatial audio and voice limits

`@pocketrts/audio` is a standalone one-shot sound scheduler with no runtime dependencies. Use one `VoiceMixer<T>` per listener. The game supplies only events the listener may hear and owns sound assets, loops and playback.

## Mixing a frame

`VoiceMixer(capacity)` requires a positive safe integer voice limit. Call `mix(nowMs, listener, events)` once per frame with a finite monotonic clock in milliseconds and a finite positive hearing radius in world units.

- An event without `at` is centred and independent of distance. Positioned events fade linearly from full gain at the listener to silence at the radius. Pan is displacement along the listener's normalized right axis divided by the radius, clamped to [−1, 1]. The default right axis is +x. Supply a finite nonzero axis.
- `gain` defaults to 1 and `priority` to 0. Silent events and keys still cooling down are skipped. Audible events with the same `key` compete for a single start. Its `count` includes all of them and its pan is their gain-weighted mean. The highest-priority event supplies the sound, gain and cooldown. Ties favour louder events, then earlier ones.
- Active voices and new groups compete for the same capacity by priority, then gain. Existing voices win exact ties. Tied new groups keep first appearance order. New groups outside the limit consume no cooldown.

Gain and `cooldownMs` must be finite and nonnegative and priority finite. Invalid capacity, time, radius, right axis or checked cue values throw `RangeError`.

## Playback and cooldown

The returned `Mix` lists voice ids to `stop` before playing the voices in `start`. Each scheduled voice gets its own id. A key's `cooldownMs` defaults to zero and starts on scheduling, even if playback fails. That key is eligible again at the exact expiry time.

Call `ended(id)` on completion or failure to release capacity. Late callbacks for replaced voices are harmless. `clear()` returns all active ids for the game to stop and clears all cooldowns. Voice ids continue increasing after a clear.

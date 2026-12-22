# Spatial audio and voice limits

`@pocketrts/audio` and `@pocketrts/audio/core` expose the same backend-independent scheduler. Use one `VoiceMixer<T>` per listener with a playback engine of your choice. `@pocketrts/audio/kit` provides `BrowserAudio<T>` for managed Web Audio playback. The game supplies assets and only the events the listener may hear. It chooses music, environmental sounds and which preferences to save.

## Mixing a frame

`VoiceMixer(capacity, options?)` requires a positive safe integer voice limit. Call `mix(nowMs, listener, events)` once per frame with a finite monotonic clock in milliseconds and a finite positive hearing radius in world units.

- An event without `at` is centred and independent of distance. Positioned events fade linearly from full gain at the listener to silence at the radius. Pan is displacement along the listener's normalized right axis divided by the radius, clamped to [−1, 1]. The default right axis is +x. Supply a finite nonzero axis. An optional `spatial(listener, at)` replaces both calculations for positioned sounds. It must return a finite nonnegative gain and pan in [−1, 1].
- `gain` defaults to 1 and `priority` to 0. Silent events and keys still cooling down are skipped. Audible events with the same `key` compete for a single start. Its `count` includes all of them and its pan is their gain-weighted mean. The highest-priority event supplies the sound, gain and cooldown. Ties favour louder events, then earlier ones. This is the default `weighted` grouping. With `grouping: 'nearest'`, the closest audible event supplies the sound, gain, priority, cooldown and pan. Unpositioned events have distance zero and the first event wins a distance tie. The count still includes all audible events in the group.
- Active voices and new groups compete for the same capacity by priority, then gain. Existing voices win exact ties. Tied new groups keep first appearance order. New groups outside the limit consume no cooldown.

Gain and `cooldownMs` must be finite and nonnegative and priority finite. Invalid capacity, time, radius, right axis or checked cue values throw `RangeError`.

## Playback and cooldown

The returned `Mix` lists voice ids to `stop` before playing the voices in `start`. Each scheduled voice gets its own id. A key's `cooldownMs` defaults to zero and starts on scheduling, even if playback fails. That key is eligible again at the exact expiry time.

The optional fourth argument to `mix` is a set of pending voice ids. A fresh eligible group replaces still-pending voices with the same key before ranking. `level(id, gain, priority)` updates a sustained voice's ranking. An unknown id has no effect. The same gain and priority limits apply.

Call `ended(id)` on completion or failure to release capacity. Late callbacks for replaced voices are harmless. `clear()` returns all active ids for the game to stop and clears all cooldowns. Voice ids continue increasing after a clear.

## Browser playback

Construct `BrowserAudio({ capacity, ...options })` once per listener. It accepts the same spatial and grouping options as the mixer. Call `await unlock()` from a user gesture. The player creates and owns one `AudioContext`, including when supplied by a `context()` factory. Unlock returns false on failure, while paused, after disposal or when neither channel can play. A later gesture can retry a failed unlock.

- `mix(simulationMs, listener, events)` returns scheduled one-shots, including those awaiting decoding. It returns an empty list when effects cannot play. Cooldowns use simulation time. Loading deadlines and retries use a separate monotonic clock, `nowMs()`, defaulting to `performance.now()`. A one-shot that has not started by `maxDelayMs` (default 500) is dropped. New eligible events replace pending ones with the same key.
- `active` counts reserved one-shots and playing sources, including loops, music and fades. They share one capacity and compete by priority and gain. Loops and music compete once loaded. A fading source can be preempted. Ended, failed, expired and preempted voices release their places automatically. A late completion cannot restart a discarded voice.
- `loop(key, sound, gain, pan = 0, priority = 0)` plays a repeating effect. Reusing the key and sound adjusts the live track. `music(sound, gain, loop = true, priority = 1)` selects one centred score. The current score can keep playing while its replacement loads. Zero gain stops a track with a fade. Loop starts, gain and pan changes, and fades to silence use `fadeMs` (default 200). Each transition starts at the current playback value when the change is requested, even during a previous fade. Zero applies the new value immediately. Pan must be finite and in [−1, 1]. Invalid levels, pan or priority throw `RangeError`.
- Both `effects` and `music` start enabled. `setEnabled(channel, false)` immediately stops and forgets that channel's tracks. Enabling it again allows new requests. `await setPaused(true)` drops pending one-shots and suspends the context. `await setPaused(false)` attempts to resume an existing context. Loop and music requests made while enabled but paused or locked are retained for unlock.

## Loading and cleanup

By default the player fetches `String(sound)` on demand. An optional `load(sound, context, signal)` returns a promise for encoded bytes (`ArrayBuffer`) to decode or an `AudioBuffer` ready to play. Concurrent requests for the same sound share a load. A failed load or decode suppresses further attempts for `retryMs` (default 1000). A subsequent request can retry. Resubmit a loop or music request after failure or preemption to try it again.

`cachedBytes` counts decoded samples at four bytes per channel per sample. The cache evicts the least recently used buffers to stay within `cacheBytes` (default 32 MiB). A buffer larger than the limit can still play. Zero disables caching. The limit covers cached PCM only. Invalid options throw `RangeError` if `fadeMs`, `retryMs` or `cacheBytes` is negative or nonfinite, or if `maxDelayMs` falls outside the range 0 < `maxDelayMs` ≤ 2,147,483,647.

`clear()` stops playback and clears tracks and cooldowns while retaining the context, cache and retry history. `await dispose()` also aborts outstanding loads, releases the cache and closes the context. Disposal is permanent and safe to repeat.

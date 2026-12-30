# Sync: delta snapshots and the simulation session (@pocketrts/sync)

`@pocketrts/sync` runs a real-time strategy game's authoritative simulation off the main thread and keeps a read-only **replica** of it on the main thread for rendering, interface and sound. The game declares which fields of its state to sync; the package sends **delta snapshots** of them and applies them to the replica. A **session** runs the authoritative simulation in a Web Worker (or on the calling thread), batches frames, tracks requests in flight, gives the render interpolation factor and reports failures. It is a public npm package (ES module, TypeScript types included) with no runtime dependencies.

## What stays in the game

- Building the game state: the authority and the replica are built by the game's own code from the same setup options. Everything that never changes after setup (terrain, definitions, static tables) therefore already matches on both ends and is never sent; only the declared fields travel.
- Running commands, advancing a tick, deciding whether the game is paused, and computing checksums (`SimRules`). The session reports checksums; it never compares them.
- Where commands come from (`CommandSource`): a local queue, or a lockstep scheduler's turns. Rooms, network transport and lockstep stay in `@pocketrts/net` and `@pocketrts/lockstep`.
- Draining the replica's events and records, drawing, and turning a failure into the game's own words.

## Declaring the synced fields

`defineSync<S>(spec)` checks a `SyncSpec<S>` and returns the `SyncSchema<S>` both ends use. Each category is a record from field name to options; every option has a default that reads or writes `state[name]`.

- Field names are unique across all categories; a name declared twice throws.
- `every`, where a category has it, must be a positive integer (default 1); anything else throws a `RangeError`.
- Both ends must use the same schema: see "Snapshot sequence" for the layout check.

**Comparable data.** Values and list item encodings hold only primitives, arrays, typed arrays and plain objects (prototype `Object.prototype` or `null`). They are compared element by element and key by key, NaN equal to NaN. A Map, Set, Date or class instance cannot be compared: the snapshot write that has to compare one throws.

### Arrays

A typed array of a fixed kind and length (any typed array, 64-bit integer kinds included). The game may replace it with another array of the same kind and length; a replacement of another kind or length makes the next write throw.

| Option | Default | Meaning |
|--------|---------|---------|
| `get(state)` | `state[name]`, which must be a typed array | The array, on both ends. |
| `length(state)` | the whole array | The active length. Elements `[0, length)` are compared with what was last sent, by their stored bytes; when any differ, the span from the first to the last differing element is sent. Elements past the active length are neither compared nor sent and keep on the replica what they last received. |
| `every` | 1 | Compare only every `every`-th snapshot. |

The first snapshot sends every array whole, past the active length too, so the replica matches everywhere from the start; when the active length later grows over elements written while out of range, they are compared and sent then.

### Values

A value sent when it differs (deep comparison) from what was last sent; the first snapshot always sends it.

| Option | Default | Meaning |
|--------|---------|---------|
| `get(state)` | `state[name]` | The value. |
| `set(state, value)` | in place, see below | Writes the received value into the replica. |
| `every` | 1 | Compare only every `every`-th snapshot. |

The default `set` keeps the replica's current object when the old and the new value are both arrays (elements replaced, length followed) or both plain objects (keys replaced, keys missing from the new value deleted), so references the interface holds stay current; only the top-level array or object is kept, what it holds is replaced. Otherwise the value is assigned.

### Lists

An array of objects (buildings, squads, …). Each item is compared with what was last sent for its index; changed items and items at new indexes are sent, and the list's length on the replica follows the authority's.

- **Matched by index.** A replica item is the item at its index: after the authority removes an item from the middle, the replica items after it take the data of the items that moved into their indexes. When the authority's list gets shorter, the replica's is cut to the same length.
- **In place.** The replica's items are updated in place, so references the interface holds stay valid while the index holds an item.

| Option | Default | Meaning |
|--------|---------|---------|
| `get(state)` | `state[name]`, which must be an array | The list, on both ends. |
| `skip` | none | Properties left out of the default encoding and comparison (simulation-only timers, back references). |
| `encode(item, fresh, state)` | the item's own enumerable properties that are not functions and not in `skip` | What is sent for an item, comparable data. `fresh` is true when the replica does not have that index yet, so data that never changes afterwards can be sent only then. |
| `same(item, sent, state)` | deep comparison of the default encoding with `sent`; with a custom `encode`, of `encode(item, false, state)` | Whether the item still matches `sent`, the copy kept for its index: what was last sent, except that with a custom `encode` and the default `same`, a fresh item whose fresh encoding carries every property of `encode(item, false, state)` with equal values keeps the latter, so data sent only when fresh does not make the next snapshot send the item again (a fresh encoding that leaves something out is sent again once, as before). Write it to avoid building the encoding. |
| `apply(target, data, state)` | assign each received property to `target` (a new plain object when there is none); a received array replaces the elements of an array already there, in place; properties absent from `data` are left as they are | Writes received data into the replica's item, or builds one when `target` is undefined (restoring a definition from its key, say); returns the item to keep at that index. |
| `every` | 1 | Compare only every `every`-th snapshot; a snapshot where the list's length changed compares it anyway. |

### Events

A queue of structured-clonable events. Each snapshot takes the events the authority queued since the last one and the replica appends them, so events reach the replica once and in order, however many snapshots are applied before the game drains them. Events are cloned when taken: an event that cannot be cloned makes the write throw (in a session, a run failure, see "Failures").

| Option | Default | Meaning |
|--------|---------|---------|
| `take(state)` | empty the array `state[name]` and return its contents | Remove and return the queued events. |
| `put(state, events)` | push onto the array `state[name]` | Append received events on the replica. |

### Record queues

A `RecordQueue` of fixed-size numeric records (visual effects, …), declared under `queues` with an optional `get(state)` (default `state[name]`). Each snapshot takes and empties the authority's queue; the replica appends the records that fit its own queue and drops the rest whole.

`new RecordQueue(data, stride)` holds `stride` numbers per record in `data`, a typed array of numbers (not a 64-bit integer kind); `stride` must be a positive integer, otherwise a `RangeError` is thrown. A record is never split.

| Member | Behaviour |
|--------|-----------|
| `capacity` | How many whole records fit in `data`. |
| `count`, `full` | Records queued; whether no more fit. |
| `push(values)` | Adds one record from the first `stride` numbers of `values`; returns false and drops it when full. |
| `add()` | Reserves one record and returns the index of its first number in `data`, for the caller to fill; -1 when full. |
| `records()` | The queued records as a view of `data`, valid until the queue changes. |
| `take()` | The queued records as a view, emptying the queue; valid until the next add. |
| `append(src)` | Appends the whole records of `src` that fit, in order; returns how many. |
| `clear()` | Empties the queue. |

## Snapshots

`new SnapshotWriter(schema, state)` is the authority's end; `new SnapshotReplica(schema, state)` is the replica's.

- `writer.write()` returns `{ snapshot, transfer }`: post the snapshot with `transfer` as its transfer list. Each snapshot copies the data it sends into new buffers that the authority keeps none of, so the authority's own arrays stay in place and it keeps writing them while the snapshot is in flight.
- Values and encoded list items are structured clones captured by `write()`. Subsequent edits to the authority’s nested fields leave a snapshot awaiting delivery unchanged.
- Deltas are taken against what was last sent, not against what the replica holds: synced fields on the replica are read-only, and a change the game makes to one on the replica stays until the authority sends that element, value or item again. Draining the replica's events and record queues is expected.
- A snapshot with nothing changed carries no data.

### Snapshot format

`Snapshot` is structured-clonable; typed-array contents (changed array spans, queued records) are packed into one binary buffer.

| Field | Content |
|-------|---------|
| `seq` | Position in the writer's sequence; 0 is a full snapshot. |
| `layout` | In full snapshots only: the authority's field layout. |
| `arrays` | An `Int32Array`, four numbers per sent span: field index, byte offset in `buf`, first element, element count. |
| `queues` | An `Int32Array`, three numbers per non-empty record queue: field index, byte offset in `buf`, number count. |
| `buf` | The binary data. |
| `values` | `[field index, value]` for each value sent. |
| `lists` | `[field index, list length, [item index, data][]]` for each list whose items or length changed (every list in a full snapshot). |
| `events` | `[field index, events]` for each non-empty event queue. |

The transfer list is `buf` and the buffers of `arrays` and `queues`.

### Snapshot sequence

- The first snapshot (`seq` 0) is full and carries the **layout**: field names in declaration order (arrays, values, lists, events, queues), each array's kind and length, each record queue's kind and stride (`layoutOf(schema, state)` returns it). Layout entries must match individually, including any newlines in field names. Later snapshots carry no layout.
- `replica.apply(snapshot)` throws, applying nothing, when a full snapshot has no layout or a layout that differs from the replica's own, when the first snapshot it gets is not full, or when a snapshot does not follow the last one applied (a gap or a repeat).
- A full snapshot is accepted at any time and restarts the sequence. `writer.reset()` makes the next snapshot full. It preserves events and records still queued.
- If a standalone `writer.write()` throws, call `writer.reset()` before retrying. A failed write can advance the sequence and comparison state. Events and records already taken remain consumed, even after a reset. In a session a failed write ends the session.
- `writer.seq` is the `seq` the next snapshot will carry; `replica.seq` is the last one applied, -1 before the first.
- `every` refreshes count on `seq`: a field with `every: n` is compared at `seq` 0, `n`, `2n`, …; after a reset the count starts again.

## Session

A session has two ends: `SimHost` holds the authoritative game and answers requests, `SimClient` holds the replica on the calling thread. Requests and replies travel over a `SimTransport`.

### SimRules

What the game supplies to the host. `O` is the setup options and `C` a command, both structured-clonable; `G` is the game's authoritative object and `S` the state the schema reads.

| Member | Meaning |
|--------|---------|
| `create(opts)` | Builds the authoritative game. |
| `state(game)` | The state snapshots read. |
| `step(game, cmds)` | Runs the commands, then advances one tick. Returns whether the game advanced; false means paused, and the commands still ran (so a resume command takes effect). |
| `checksum(game)` | Optional: a checksum of the authoritative state, for frames that ask for a checkpoint. |
| `calls` | Optional named requests besides stepping (debug tools, benchmarks, exporting a recording): `(game, arg) => result`, the result structured-clonable. |

### Host and transports

- `new SimHost(rules, schema)`: `handle(request)` returns one reply with its transfer list; `game` is the authoritative game, null until setup succeeds. Every reply except a failure carries the snapshot taken after handling the request. After the session has failed, every later request gets the same failure.
- `host.crash(error)` ends the session over an error outside `handle` — a reply that could not be posted — and returns the failure reply to post instead (the earlier failure if the session had already failed).
- `serveSim(host, scope)` connects a host to a dedicated worker's global scope (`self`). A reply that cannot be posted is replaced by the failure from `host.crash`.
- `SimTransport` is how a client talks to the simulation: `postMessage(request)`, `onmessage`, an optional `onerror` for a channel that itself fails (a worker script that did not load or threw while loading), and `terminate()`. A browser `Worker` running `serveSim` fits it as it is. **Replies must arrive asynchronously**, never from inside `postMessage`.
- `new LocalTransport(host)` runs a host on the calling thread, for where workers are unavailable and for tests, and behaves like the worker channel: each request is structured-cloned when posted and handled a macrotask later, replies are structured-cloned with their buffers transferred, and a reply that cannot be cloned is replaced by the failure from `host.crash`. After `terminate()` nothing more is handled or delivered. It never reports `onerror`.

### Messages

| Request (`ToSim`) | Reply (`FromSim`) |
|-------------------|-------------------|
| `{ k: 'init', opts }`: build the game. | `{ k: 'ready', snap }` with the full snapshot. |
| `{ k: 'run', frames, stopOnPause }`: run the frames in order. A `Frame` is `{ cmds, checkpoint? }`: the commands that run before its tick, and a label to take a checksum after it. | `{ k: 'ran', snap, frames, ticks, sums, ms }`: frames run (the rest were dropped by `stopOnPause`), how many advanced, `[label, checksum]` per checkpoint, time spent running and snapshotting in ms. |
| `{ k: 'call', id, name, arg }`: a named request. | `{ k: 'reply', id, snap, value }`, or `{ k: 'reply', id, snap, error }` when the call failed. |
| any | `{ k: 'failed', message }`: the session is over. |

On the host:

- A paused frame still takes its checkpoint. With `stopOnPause`, the frames after one that did not advance are dropped; without it, every frame runs its commands even while paused.
- A frame with a checkpoint when the rules have no `checksum`, `run` or `call` before the game is built, and a throw from `create`, `step` or `checksum` end the session.
- A call to an unknown name, a call that throws, and a call whose result cannot be cloned answer with an `error` and do not end the session. The snapshot is taken even when the call failed, so whatever it changed before throwing reaches the replica.
- A snapshot write that throws (an event that cannot be cloned, a value that cannot be compared) ends the session.

### SimClient

`new SimClient({ transport, opts, schema, replica, commands, tickTime, fallback? })` posts the setup request first and then calls `replica()` to build the replica state, so both ends build at the same time. If posting the setup request or constructing the replica throws, the client terminates the transport and the constructor rethrows that error.

| Member | Behaviour |
|--------|-----------|
| `replica` | The replica state: what rendering, interface and sound read. |
| `ready` | Resolves once the authority is built and its first snapshot applied. Rejects with the `SimFailure` of an `init` failure, or when destroyed before then. Left unawaited, its rejection is not reported as unhandled. |
| `busy` | A request is in flight, from posting until its reply; the setup request counts. The main loop should not step while busy, so a simulation that falls behind slows the game down instead of queueing work. |
| `step(skipEmpty = false)` | Asks `commands.take(frame)` for the next frame's commands and adds the frame to the batch. Returns false, adding nothing, when the source returns `null` (not known yet, such as a lockstep turn still waiting for peers), when `skipEmpty` is set and there are no commands, or when the session is over. |
| `checkpoint(label)` | Asks for a checksum after the frame the last `step` added; it arrives through `onChecksum(label, value)`. Does nothing when that `step` added no frame or the batch was flushed since. |
| `flush(stopOnPause)` | Posts the frames stepped since the last flush as one `run` request; nothing when there are none or the session is over. |
| `alpha(acc)` | The render interpolation factor for `acc`, the main loop's leftover time in the units of `tickTime`: `(acc + ahead × tickTime) / tickTime` clamped to [0, 1], where `ahead` counts frames stepped but not yet applied (in flight or not flushed). While a request is in flight the replica, still at the last snapshot, is drawn at 1 instead of jumping back. |
| `call(name, arg?)` | Posts a named request; `busy` while it is in flight. Resolves with its result once the snapshot of its reply is applied; rejects with the call's error, or with the failure (or a "destroyed" error) when the session ends first or has already ended. |
| `tick`, `frame` | Ticks the authority advanced and frames it ran, paused ones included, as of the last snapshot applied. |
| `simMs` | Average simulation time per tick (ms) of the last request that advanced. |
| `onChecksum`, `onFailure` | Callbacks; `onFailure` is called once, when the session fails. |
| `failure`, `alive`, `fellBack` | The `SimFailure`, if any; whether the session can still step (neither failed nor destroyed); whether it switched to the fallback transport. |
| `destroy()` | Ends the session: terminates the transport, rejects pending calls and, if not ready yet, `ready`; later replies are ignored and `step` returns false. `onFailure` is not called and `failure` stays null. |

Replies are applied in posting order. Requests (`run` and `call`) may be posted before `ready`.

### Optional fixed-step batching

`planStepBatch(options: StepBatchOptions)` returns a `StepBatchPlan` for one batch. It has no internal state and consumes no time or commands. The game chooses when to use it, accumulates elapsed time and sets any backlog cap.

- `pendingSteps` counts whole ticks available after excluding work already submitted. It must be a non-negative safe integer.
- `tickMs` is the fixed duration of one tick, finite and positive. `simMs` is the recent cost per tick in milliseconds, finite and non-negative. `SimClient.simMs` starts at zero.
- `shortSteps` is an optional positive safe integer. Omit it to take all pending steps with both `draining` and `canRefill` false.
- `draining` and `needsReply` default to false. The game supplies `draining` from the last completed submission and sets `needsReply` when a command in the first step awaits a reply.

A non-number for a numeric option throws `TypeError`. A number outside its allowed range or an invalid step count throws `RangeError`.

With `shortSteps` set, short batches start when `simMs >= tickMs`. While `draining`, they continue as long as `simMs × shortSteps >= tickMs`. This keeps a small drop in tick cost from releasing the entire backlog.

| Result | Meaning |
|--------|---------|
| `steps` | All pending steps, capped in a short batch at `shortSteps` or at one if `needsReply` is true. |
| `draining` | True if submitting all `steps` would leave at least one whole tick pending. |
| `canRefill` | True if this is a short batch and at least `shortSteps` ticks are available before submission, even when a reply limits `steps` to one. |

After the client applies a `ran` reply, the game can plan again using the latest cost and only the time already accumulated. It can submit immediately if `canRefill` is true, the client is alive and idle, and the game allows it. Visibility, pause, pending events and lockstep scheduling remain under the game's control.

Deduct only the steps accepted by `step()` and keep fractional time. Carry the returned `draining` forward only after submitting the full plan. Deferring a batch leaves the backlog and flag intact. When discarding the backlog on pause, clear `draining` too.

### Frame numbering

Frames are numbered from 1 after setup. A frame counts once the simulation has run it, advanced or paused, so in a lockstep match a frame is a slot (see `docs/product/netplay-overview.md` "Lockstep with the simulation in a worker"). `step` asks for the number after every frame run, in flight and in the current batch.

With `flush(true)` the frames after one that did not advance are dropped: their commands and checkpoints are lost, and their numbers are asked for again. A single-player game paused by a command therefore hands out commands only in the first frame of a batch and, while paused, steps with `skipEmpty`, posting only frames that carry commands. With `flush(false)` every frame runs its commands and checkpoints even while paused, as every peer of a lockstep match must.

### Failures

`SimFailure` (an `Error` named `SimFailure`) says why a session ended:

- `phase`: `init` for any failure before `ready` resolved, `run` after.
- `reason`: `transport` (the channel failed), `simulation` (the host answered with a failure), or `replica` (a snapshot could not be applied, such as different schemas on the two ends).
- `message`: a description for logs.

| Case | Outcome |
|------|---------|
| The transport reports `onerror` before `ready` (typically a worker script that did not load), with a `fallback` | The client tries `fallback()` once. On switching, `fellBack` becomes true and the client resends the setup and outstanding requests in order, including the current request if `onerror` fired inside `postMessage`. The requests remain in flight. |
| Creating the fallback or replaying requests fails | An `init` failure with reason `transport`. |
| The transport reports `onerror` before `ready` without a fallback or after switching once | An `init` failure with reason `transport`. |
| `create` throws | An `init` failure with reason `simulation`; the fallback is not tried, since the same code would fail again. |
| A failure from the host after `ready`: `step` or `checksum` throws, a snapshot write throws, a reply cannot be posted | A `run` failure with reason `simulation`. |
| The transport reports `onerror` after `ready` | A `run` failure with reason `transport`; the fallback is not tried. |
| A snapshot the replica cannot apply | A failure with reason `replica`. |
| Posting a frame batch throws | A `transport` failure ends the session because the command source has already handed out those slots. |
| Posting a named request throws, for example because its argument cannot be cloned | Only that call rejects. It leaves no request in flight and does not block stepping. |
| A call handler throws or returns something that cannot be posted | Only that call rejects. The session continues. |

When a session fails: the in-flight wait ends (`busy` becomes false), unflushed frames are discarded, pending calls reject with the `SimFailure`, `ready` rejects with it if not ready yet, the transport is terminated, `step` returns false from then on, and `onFailure` is called once. Later messages and transport errors are ignored.

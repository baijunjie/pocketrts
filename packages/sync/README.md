# @pocketrts/sync

Run a real-time strategy simulation off the main thread and keep a read-only replica of it for rendering, interface and sound. The game declares which fields of its state to sync; the package sends delta snapshots of them in transferable buffers and applies them to the replica. On top of that, a session runs the authoritative simulation in a Web Worker (or on the same thread): it batches frames, tracks requests in flight, gives the render interpolation factor, and tells a game that could not start from one that failed mid-match. No runtime dependencies.

Try the [snapshot demo](../../apps/sync-demo) to compare full and incremental updates and restore a saved map.

## Install

```sh
pnpm add @pocketrts/sync
```

ES module, TypeScript types included.

## Concepts

- **Both ends build the same state.** The authority (in the worker) and the replica (on the main thread) are built from the same setup options by the same game code, so everything that never changes after setup (terrain, definitions, static tables) already matches and is never sent. Only the declared fields travel.
- **The game declares, the package moves data.** Which fields to sync, each array's active length, how often to compare a field, how a list item is encoded and restored on the replica: all declared by the game in a `SyncSpec`. Building the game, running commands, advancing a tick and computing checksums stay in the game (`SimRules`). Rooms, network transport and lockstep stay in `@pocketrts/net` and `@pocketrts/lockstep`; the session's command source is where a lockstep scheduler plugs in.
- **Deltas against what the replica holds.** The writer keeps a copy of what each field last carried. The first snapshot (`seq` 0) is full; later ones carry only what changed: the span from the first to the last changed element of each typed array, values that differ, list items that differ. Snapshots must be applied in order; a full one restarts the sequence.
- **The authority keeps writing.** Every snapshot copies its data into a new buffer that is transferred with it, so the authority's own arrays stay in place and the next tick runs while the snapshot is in flight.
- **References on the replica stay valid.** Arrays are written in place, values that are arrays or plain objects are updated in place, list items are updated in place and the list's length follows the authority's. The interface can keep references to them.
- **Events reach the replica once, in order.** Each snapshot takes the events and records the authority queued since the last one, and the replica appends them; several snapshots applied before the renderer drains still deliver each event once, in order.

## Declaring fields

`defineSync<S>(spec)` checks a `SyncSpec<S>` and returns the `SyncSchema<S>` both ends use. Each category is a record from field name to options; every option has a default that reads `state[name]`. Both ends must use the same schema: a full snapshot carries the authority's field layout (names in order, array kinds and lengths, queue kinds and strides), and the replica refuses one that differs from its own.

| Category | Field | Options |
|----------|-------|---------|
| `arrays` | A typed array of a fixed kind and length (it may be replaced by another of the same kind and length). | `get`; `length(state)`: the active length, elements `[0, length)` are compared and sent, the rest keep on the replica what they last received (the whole array is sent once, in the first snapshot); `every`. |
| `values` | A value made of primitives, arrays, typed arrays and plain objects (no Map, Set, Date or class instances: they cannot be compared, and a write that has to compare one throws). Sent when it differs (deep comparison) from what was last sent. | `get`; `set(state, value)`, by default in place for arrays and plain objects; `every`. |
| `lists` | An array of objects. Each item is compared with what was last sent for its index; changed and new items are sent. Items are matched by index: after the authority removes an item from the middle, the replica objects after it take the data of the items that moved into their indexes. | `get`; `skip`: properties left out (simulation-only timers, back references); `encode(item, fresh, state)`: what to send, `fresh` when the replica does not have that index yet (data that never changes can be sent only then); `same(item, sent, state)`: whether the item still matches the copy of what was sent (by default a deep comparison with the encoding, `encode(item, false)` for a custom one; a fresh item keeps `encode(item, false)` as its copy when its fresh encoding carries all of it, so fresh-only data causes no resend); `apply(target, data, state)`: write into the replica's item or build one (restore a definition from its key, say); `every` (a length change is always sent). |
| `events` | A queue of structured-clonable events (cloned when taken, so one that cannot be posted fails the run). | `take(state)`: remove and return the queued events (default: empty the array); `put(state, events)`: append on the replica (default: push). |
| `queues` | A `RecordQueue`: fixed-size numeric records in one typed array (visual effects, …), carried in the binary buffer. | `get`. The replica appends the records that fit its queue and drops the rest whole. |

`every: n` compares the field only every `n`-th snapshot (the first always): for data the replica reads rarely and the authority changes often.

## Interface

| Export | Role |
|--------|------|
| `defineSync(spec)`, `SyncSpec`, `SyncSchema` | Declare the synced fields. |
| `SnapshotWriter(schema, state)` | The authority's end. `write()` captures independent copies of changed values and encoded list items and returns `{ snapshot, transfer }`: post the snapshot with `transfer` as the transfer list. `seq` is the next snapshot's number; `reset()` makes the next snapshot full for a new replica or a retry after a failed write. Events and records already taken remain consumed. |
| `SnapshotReplica(schema, state)` | The replica's end. `apply(snapshot)` applies a snapshot in sequence, and throws on a layout mismatch, a first snapshot that is not full, or a gap. `seq` is the last number applied, initially −1. |
| `Snapshot`, `layoutOf(schema, state)` | The snapshot format, and the layout a full snapshot carries. |
| `RecordQueue(data, stride)` | Fixed-size numeric records: `push(values)` or `add()` (the offset to fill, -1 when full), `records()`, `take()`, `append(src)`, `clear()`, `count`, `capacity`, `full`. |
| `SimRules` | What the game supplies to a session: `create(opts)`, `state(game)`, `step(game, cmds)` (run the commands, then advance one tick; false when paused), optional `checksum(game)` and named `calls`. |
| `SimHost(rules, schema)` | The simulation's end of a session: `handle(request)` returns one reply with its transfer list; `crash(error)` ends the session over an error outside it (a reply that could not be posted) and returns the reply to post instead; `game` is the authoritative game. |
| `serveSim(host, scope)` | Connect a host to a dedicated worker's scope (`self`). |
| `LocalTransport(host)` | Run a host on the calling thread, with the same asynchronous delivery and structured cloning as a worker. |
| `SimTransport` | How a client talks to the simulation; a browser `Worker` fits as it is. Replies must arrive asynchronously. |
| `SimClient(options)` | The main thread's end of a session (below). |
| `planStepBatch`, `StepBatchOptions`, `StepBatchPlan` | Choose how many fixed steps to submit together and whether a worker reply can trigger the batch. |
| `SimFailure` | Why a session ended: `phase` (`init` or `run`), `reason` (`transport`, `simulation` or `replica`), `message`. |
| `ToSim`, `FromSim`, `Frame`, `CommandSource` | The session messages, a frame, and where commands come from. |

### `SimClient`

`new SimClient({ transport, opts, schema, replica, commands, tickTime, fallback? })` posts the setup request, then calls `replica()` to build the replica, so both ends build at the same time.

| Member | Role |
|--------|------|
| `replica` | The replica state. |
| `ready` | Resolves once the authority is built and its first snapshot applied; rejects with the `SimFailure` of an `init` failure, or when destroyed first. |
| `busy` | A request is in flight (the setup request counts). The main loop should not step while busy, so a simulation that falls behind slows the game instead of queueing work. |
| `step(skipEmpty = false)` | Take the next frame's commands from `commands.take(frame)` and add the frame to the batch. Frames are numbered from 1 after setup, counting every frame the simulation ran (paused or not, so a lockstep slot is a frame) and on from those in flight. Returns false when the source has no commands yet (`null`), when `skipEmpty` is set and there are none, or when the session is over. |
| `checkpoint(label)` | Take a checksum after the frame the last `step` added (nothing if it added none); it comes back through `onChecksum(label, value)`. |
| `flush(stopOnPause)` | Post the batch. With `stopOnPause`, frames after one that did not advance are dropped (single player, paused by a command): their commands and checkpoints are lost and their frame numbers are asked for again, so a single-player source should hand out commands only in the first frame of a batch, as a paused game steps with `skipEmpty`. Without it, every frame runs its commands even while paused (a lockstep match, where every peer runs every slot). |
| `alpha(acc)` | The render interpolation factor for the main loop's leftover time `acc` (in `tickTime` units). Frames stepped but not applied yet count as time ahead, so while a request is in flight the replica is drawn at 1 instead of jumping back. |
| `call(name, arg?)` | A named request (`SimRules.calls`) resolves once its snapshot is applied. Failure to post the request rejects just that call. The call also rejects on a handler error or session termination. |
| `tick`, `frame`, `simMs` | Ticks the authority advanced and frames it ran as of the last snapshot; average simulation time per tick of the last request that advanced. |
| `onChecksum`, `onFailure` | Callbacks. `onFailure` is called once when the session fails. |
| `failure`, `alive`, `fellBack` | The failure, if any; whether the session can still step; whether it switched to the fallback transport. |
| `destroy()` | Terminate the transport, reject pending calls and, if not ready yet, `ready`. |

Failures:

- **Startup failure**: the transport fails (`onerror`) before the game is ready, typically a worker script that did not load. The client can switch to a `fallback` once and replay the requests in order. The session ends with an `init` transport failure if the fallback is unavailable, fails to start or fails to replay the requests.
- **The game cannot be built**: `create` throws. An `init` failure with reason `simulation`; the fallback is not tried, since the same code would fail again.
- **Failure mid-match**: `step` or a checksum throws, a batch of frames or a reply cannot be posted, or the transport fails after ready. A `run` failure: the in-flight wait ends (`busy` becomes false), pending calls reject, `onFailure` is called, stepping stops and the transport is terminated.
- **A snapshot the replica cannot apply** (different schemas on the two ends): a failure with reason `replica`.

`phase` is `init` for any failure before `ready` resolved and `run` after.

A call whose function throws, or returns something that cannot be posted, only rejects that call; the session goes on.

### Full saves (`@pocketrts/sync/save`)

| Name | Purpose |
| --- | --- |
| `packState` | Encode the game-selected state graph for resuming on the same build, independently of replica snapshots. |
| `unpackState` | Validate the encoded structure and reconstruct shared references, typed arrays, maps, sets and special numbers. |

## Usage

```ts
// sim.ts — shared by both ends
import { defineSync, RecordQueue, type SimRules } from '@pocketrts/sync';

export const schema = defineSync<World>({
  arrays: { x: { length: w => w.n }, y: { length: w => w.n }, hp: { length: w => w.n }, fog: { every: 4 } },
  values: { tick: {}, paused: {}, n: {}, stock: {} },
  lists: {
    buildings: {
      encode: ({ cooldown, def, ...rest }) => ({ ...rest, def: def.key }),
      same: (b, sent) => b.hp === sent.hp && b.owner === sent.owner && b.def.key === sent.def,
      apply: (t, d) => Object.assign(t ?? {}, d, { def: DEFS[d.def] }),
    },
  },
  events: { events: {} },
  queues: { fx: {} },
});

export const rules: SimRules<Setup, Command, World, World> = {
  create: setup => createWorld(setup),
  state: w => w,
  step: (w, cmds) => { runCommands(w, cmds); return w.paused ? false : (advance(w), true); },
  checksum: w => w.checksum(),
};

// worker.ts
import { serveSim, SimHost } from '@pocketrts/sync';
serveSim(new SimHost(rules, schema), self);

// main.ts
import { LocalTransport, SimClient, SimHost } from '@pocketrts/sync';
const sim = new SimClient({
  transport: new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }),
  fallback: () => new LocalTransport(new SimHost(rules, schema)),
  opts: setup, schema, replica: () => createWorld(setup), commands: queue, tickTime: TICK_MS,
});
sim.onFailure = f => showError(f.phase === 'init' ? 'Could not start the match' : 'The match stopped', f.message);
await sim.ready;

function frame(dt: number) {
  acc = Math.min(acc + dt, 5 * TICK_MS); // after a stall, catch up a few ticks at most
  while (acc >= TICK_MS && !sim.busy && sim.step()) acc -= TICK_MS;
  sim.flush(true);
  render(sim.replica, sim.alpha(acc));
}
```

### Optional fixed-step batching

For local play, replace the stepping loop above with a call to `advance(dtMs)` on each running frame.
While the simulation is paused, call `advance(0)` each frame to allow resume commands.
Here the game caps the backlog at eight ticks and chooses two ticks per short batch. Omit
`shortSteps` to take all whole ticks on the next frame. Keep fractional ticks for interpolation
with `sim.alpha(pending * TICK_MS)`.

```ts
import { planStepBatch } from '@pocketrts/sync';

let pending = 0;
let draining = false;

function advance(dtMs: number, refill = false) {
  if (!sim.alive) return;
  if (sim.replica.paused) {
    pending = 0;
    draining = false;
    if (!refill && !sim.busy && sim.step(true)) sim.flush(true);
    return;
  }
  pending = Math.min(8, pending + dtMs / TICK_MS);
  if (sim.busy) return;

  const plan = planStepBatch({
    pendingSteps: Math.floor(pending), tickMs: TICK_MS, simMs: sim.simMs,
    shortSteps: 2, draining, needsReply: queue.needsReply,
  });
  if (refill && !plan.canRefill) return;
  let sent = 0;
  while (sent < plan.steps && sim.step()) sent++;
  pending -= sent;
  if (sent === plan.steps) draining = plan.draining;
  sim.flush(true);
}
```

The local queue supplies commands on the first step and reports whether any need a reply
through a read-only `needsReply` flag. A short batch then submits just that step.
Call `advance(0, true)` after the client applies a worker's `ran` reply only if the game
is running, visible and has no events to handle first. This rechecks the latest tick cost
and spends only time already accumulated. Leave lockstep scheduling to the match.

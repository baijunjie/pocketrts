# Netplay: lockstep scheduler (@pocketrts/lockstep)

`@pocketrts/lockstep` is an optional deterministic lockstep turn scheduler: the host orders every player's commands into turns and broadcasts them on a fixed beat, and every peer simulates up to the end of a turn only after it has received that turn. It also handles loading, waiting for slow peers, checksum comparison, drops and host migration. The scheduler is available from both the package root and `@pocketrts/lockstep/core`. It is pure logic with no connections, timers or game rules: the game feeds it messages, the current time and membership changes, and it answers through hooks. Terms (member, host, host migration) are defined in `docs/product/netplay-overview.md` "Terms".

## When to use lockstep

Lockstep requires every peer to run the same deterministic simulation. The same commands must give bit-identical results on every device. This requires seeded randomness, deterministic iteration order, controlled floating point and no wall-clock reads. `@pocketrts/determinism` provides cross-engine math, seeded randomness and world checksums for this (`docs/product/algorithms-determinism.md`).

- Ordinary turns carry commands. Only recovery may transfer a full simulation snapshot.
- The match runs at the pace of the slowest active peer. Commands take effect about `lead` turns after they are issued (0.2 s with the defaults).
- Only members on the original roster can return, and only when recovery is enabled.
- A checksum mismatch drops the diverging peer. A fresh recovery attempt can replace its simulation with a host snapshot.

Anything where one peer can own the state (turn-based games, lobbies, menus) uses host-authoritative state instead (`docs/product/netplay-rooms.md` "Host-authoritative state").

## Synchronous match Kit

`connectMatch(channel, game, options)` from `@pocketrts/lockstep/kit` takes a dedicated reliable ordered channel and drives a synchronous world on the same thread. Its `MatchChannel` accepts a room channel from `@pocketrts/net`. The session supplies member and host identity, advancement authority, drops, return confirmation and departure. For batched steps see "Asynchronous match Kit".

Supply the original `members` including self, a monotonic millisecond clock `now`, optional `lockstep` settings and the return policy in "Recovering a match". The game encodes and decodes commands, authorizes peer input, advances one slot with `step(commands)` and supplies an integer `checksum()`. Decoding invalid commands returns `null`. The game gates its own host input and can supply pure `takeover` and `handback` command builders. Apply those commands in the world step in order.

- Call `ready()` when the initial world is loaded. Drive `frame(elapsedMs)` throughout play and recovery, including on a timer when frames stop. Report visibility through `visibility(hidden)`. The Kit advances available slots and submits checkpoints. `slot` counts applied steps even while offline. A thrown step disconnects as a desync and propagates the exception.
- Read `stage` on `onStatus`, which can run synchronously. An ordinary start moves from `loading` to `playing`. `submit(command)` accepts input only in `playing`. `connected` indicates an attached channel. During recovery a peer can be connected while `restoring`, `catching-up` or `verifying`. It cannot submit until the host has ordered its return.
- `disconnect()` cancels a pending attempt or leaves the current session, retaining the world offline. `reconnect(open, cancel?)` enters `connecting` while the game opens a replacement channel. True means attached. It returns false when the match is already attached, finished or disposed, or when the attempt is superseded or ended by `disconnect()`. "Reconnecting a batched simulation" lists the further cases of an asynchronous match. A newer attempt cancels the older one and discards a late connection. Failure to open or attach rejects and leaves the match offline for retry.
- Provide both `save()` and `restore(data)` for snapshot recovery. Saving is synchronous and restoring can be asynchronous. Restores run one at a time. A former host, a diverged world or an incomplete step or restore requires a snapshot. Set `resume: true` on a fresh Kit with a replacement connection to request one immediately. Without snapshot support such a return fails.
- `onEvent` reports `connected` with the requested recovery source (`retained` or `snapshot`), `disconnected`, `resume-failed`, `host`, `dropped`, `checked` and `returned`. The Kit handles session drops and return confirmation. It leaves the link alone for a member the channel already reported gone and for a replaced host. `finish()` enters `over` with the channel open. `dispose()` enters `closed`, cancels outstanding attempts and closes the channel, leaving the room session available.

## Asynchronous match Kit

`connectAsyncMatch(channel, game, options)` from `@pocketrts/lockstep/kit` returns an `AsyncMatch` for a simulation that replies later, on the same thread or in a worker. It shares the channel, options, stages, events, submission rules and ordered return protocol described in "Synchronous match Kit". Peers may use either entry in the same match.

`AsyncMatchGame` supplies the command codec and either the typed authorization and seat hooks or a `control` object with encoded `authorize`, optional `dropCommands` and optional `returnCommands`. Encoded authorization must reject malformed input and system commands itself.

### Simulation and checkpoints

Open the channel when play starts. Give the simulation the match as its command source. Once the simulation has started, call `ready(simulation)` once. A `SimClient` from the optional `@pocketrts/sync` package implements `MatchSimulation` directly. The caller owns its lifetime and leaves stepping to the Kit.

- `frame(elapsedMs)` returns the number of slots submitted in that call. Keep calling it while `busy` is true. The Kit polls the scheduler without taking more slots and retains at most one step of elapsed time in `accMs` for interpolation.
- Each `step()` synchronously takes one slot through `match.take()`. An empty command list is a valid slot. Return false if no slot was taken. Outside that step, or after the first take in it, `take()` returns `null`. The Kit calls `flush(false)` once per nonempty batch so every slot runs, including those after a pause.
- `checkpoint(label)` marks the preceding slot. Return the unchanged label and its integer digest through the simulation's `onChecksum`, which the Kit owns while attached. Replies may arrive late or out of order. Duplicate labels and replies from a detached connection are ignored. The game's optional `onChecksum(turn, value)` receives the original turn number.
- The simulation's `frame` counts acknowledged slots since startup, including paused slots. Restoring a save does not add frames. The match's `slot` is the absolute next slot after acknowledged work, adjusted for the restored position. It also follows acknowledgements that arrive while offline. The scheduler may already have queued later slots.

### Reconnecting a batched simulation

Supply `game.snapshot` as described in "Full simulation snapshots" for recovery beyond replay. Serialize saves and restores with the simulation's batches. A fresh match with `resume: true` stays in `restoring` and waits for `ready(simulation)` before requesting a snapshot.

After a disconnect, `retained` indicates whether the world can be continued. It is up to date inside the `disconnected` event. A former host, a diverged world or an interrupted restore requires a snapshot. A usable simulation can reconnect even when its world needs replacement.

`retained` stays true while a sent batch awaits acknowledgement. `reconnect` then opens the channel, stays in `connecting` for up to five seconds until the batch is acknowledged and resumes from the slot actually reached. A page freeze counts for at most one second of that time. The wait can also end without attaching, in which case `reconnect` returns false and discards the new channel.

- The simulation fails or stays busy: `retained` becomes false. A busy simulation can reconnect with a snapshot. A failed one needs replacing as described below.
- The new channel closes: `retained` stays true for another attempt.
- A newer `reconnect`, `disconnect()`, `finish()` or `dispose()` ends the wait at once.

A terminal `failure`, `alive === false` or an exception during simulation work disconnects the peer and propagates the error when detected by `ready` or `frame`. If the simulation stops while offline or while opening a replacement channel, `reconnect` returns false and discards any late channel. A disconnect before startup or with a partially built, unsent batch also prevents reuse. Start a fresh simulation and match with `resume: true` in these cases. Dispose the match before destroying its simulation.

## Phases

`phase` is `loading` at the start, `running` once the host starts the match, and `over` after the game calls `finish()` (results screen: the scheduler stops ordering and stops watching the host). `close()` ends everything; nothing is sent or processed afterwards.

## Loading and start

- Each peer calls `ready()` once it has built its world. Members report it to the host; the host broadcasts who has loaded every `loadBeatMs` (this also serves as the host's heartbeat). `loaded` lists the ready members.
- The host starts when every member is ready (or already dropped) or when `loadMs` has passed since the scheduler was created. Members not ready by then are dropped with `load`.
- On start the host sends turns 0 to `lead` at once and then one turn per beat (`turnMs`). A member that receives a turn while still loading starts running.

## Turns and commands

- A turn has `turnTicks` slots; a slot is one simulation step (a paused world still consumes slots, so turn numbers are not world tick numbers). Turn n's commands run in its first slot.
- Before each step the game takes the commands for the next slot; when the next turn has not arrived there is nothing to take and the game must not step. `available()` is the number of slots that can be advanced now.
- Commands are opaque strings (binary data goes through `bytesToText` / `textToBytes`, base64). An active peer can issue a command at any time, and the host puts it into the next turn it sends, in the order received. What runs is always the copy carried by the turn, identical on every peer.
- The host checks each member's command with the game's `authorize(from, data)` and silently discards what fails. The host's own commands and the system commands from `dropCommands` and `returnCommands` are not checked.
- Each command carries a per-member sequence number. A member keeps its commands until it sees them in a turn and resends them after a host migration; the host never takes the same sequence number twice.
- The host reserves space for system commands first, then fills the remaining `turnBytes` budget in order. It counts each command’s string length plus `entryBytes`. Ordinary commands run before system commands in the same turn. Excess input waits for later turns. A single ordinary command larger than that still goes out alone in one turn and may exceed the transport's message limit.
- If sending a turn throws, the host logs the error. For a turn announcing a return the host closes with `selfDropped('left')` without confirming the seat. For other turns it carries on and peers that missed the turn fall behind and are eventually dropped.

## Waiting for slow peers

- Every peer reports each finished turn to the host. While any member is more than `lagTurns` turns behind the next turn the host would send, the host stops sending new turns: the match runs at the slowest peer's pace.
- Halt time accumulates (and decays at half speed while not halted). Once it reaches `waitShowMs`, the host broadcasts the wait list: members that blocked within the last `waitKeepMs`. `waiting` holds it on every peer. While halted, the wait list is resent every `waitBeatMs`, which also serves as the host's heartbeat.
- A blocking member that makes no progress for `stallMs` is dropped with `stall`.
- A peer that falls behind catches up: `frameSteps` takes extra steps per frame when more than `(lead + 1) × turnTicks` slots are in hand, at most `maxFrameSteps` per frame, and never builds up a backlog of time while waiting for turns.
- A peer whose `update()` calls are more than `frozenMs` apart was frozen (loading, background page, a long frame); the frozen time is not charged against other peers' silence or progress. A freeze long enough that the others may already have replaced or dropped this peer ends its match instead (see "Leaving after a freeze" below).

## Checksums and desync

At the end of turn n, when `(n + 1)` is a multiple of `checkTurns`, every peer passes an integer checksum of its world. The host compares each member's value with its own and drops a member whose value differs with `desync`. The optional host hook `checked(id, turn, matches)` reports comparisons during ordinary play and recovery. A matching comparison alone does not grant control.

## Drops

- Only the host drops members. Its verdicts travel inside turns, so every peer applies a drop at the same point in the command stream; the game's `dropCommands(id, reason)` can insert system commands (for example an AI taking over the dropped player's side) into that same turn.
- Every remaining peer gets `dropped(id, reason, gone)` once per drop. When `gone` is false it must remove the member from the connection layer. When `gone` is true the connection layer already reported the member lost or replaced it as host. Any link it has now is new and must be left alone. The dropped member is told directly and gets `selfDropped(reason)`.
- The host drops a member when the connection layer reports it lost (`left`), when it stalls (`stall`), desyncs (`desync`) or fails to load (`load`), or when the game calls `drop(id, reason)` on the host (ignored on other peers).
- A drop removes the member from the active roster. With recovery enabled, even a member deliberately removed by the host remains eligible to return by default. See “Recovering a match” for the admission policy.
- A member that sees another member's link lost waits for the host's verdict; if the host leaves first, the new host announces it.
- `dropCommands` runs only on the host (or the peer becoming host). It may be called and its result discarded when the drop turns out to be announced already, so it must have no side effects.

## Recovering a match

Recovery requires an external authority check, supplied as `canAdvance()` on every scheduler. With `@pocketrts/net`, use the session’s check (see `docs/product/netplay-rooms.md` "Host election and migration"). While it returns false, `available()` returns zero. The host stops ordering turns, defers completing migration and refuses requests to start or continue a recovery with `unavailable`. It retains valid commands and progress reports from active members so later commands cannot skip earlier ones. Keep calling `update()` through elections and close the scheduler when the session closes.

1. **Request.** On a fresh non-host scheduler with the original roster, call `resume(slot?)` in place of `ready()`. The slot is the next one the retained world must execute, including paused steps. A supplied slot must be a non-negative safe integer or the call throws `RangeError`. Calling `resume` after setup, twice, on a host or without `canAdvance` throws `Error`. Only a running host accepts requests, and only from original members that have been dropped. A request can arrive before the turn announcing a drop the host has already decided, or during a migration from a former host or another dropped member. The running host holds it and answers after that turn or the migration. Any other request is refused with `unavailable`, and `finish()` refuses held ones the same way. The optional `mayReturn(id)` policy runs on the host when it takes up the request and again before it restores the seat. A false result at either check ends the attempt with `unavailable`. The game must give every potential host the same policy and the same information to enforce it across migrations.
2. **Catch up.** The host sends the saved turns starting with the turn containing the requested slot. A partial turn resumes without running its first-slot commands again. Historical takeover and return commands run in order. Old membership notifications are suppressed. The receiver takes up to eight turns at a time, then adopts current membership and command sequence numbers as it switches to live broadcasts. A recovering member cannot stall the host and `submit()` ignores its input.
3. **Verify.** Continue stepping and reporting checkpoints while `recovering`. Admission requires a matching checksum for a turn in the live stream. The last completed turn must be at least that checkpoint, fewer than `checkTurns + lagTurns` turns beyond it, and fewer than `lagTurns` behind the latest broadcast. Checksums can arrive asynchronously. Outstanding comparisons survive admission.
4. **Return.** The host lists the member in a turn’s `returned` array with the game’s optional `returnCommands(id)`. This hook can run again if the commands need to wait for space. Each peer restores membership and calls `returned(id)` on receiving the ordered turn. The returning peer clears `recovering`. Control changes when the simulation executes the commands. During migration the new host also accounts for returns and subsequent drops found in turns supplied by other peers.

### Full simulation snapshots

Omitting the slot requests a host snapshot. If the retained slot lies outside the available history, the host falls back to a snapshot when both peers provide `snapshot`. The game’s `SnapshotProvider` supplies two operations, each synchronous or asynchronous.

- `save()` captures a `MatchSnapshot` containing the exact next `slot` and `data`, a stable `Uint8Array` of 1 byte through 32 MiB (`MAX_SNAPSHOT_BYTES`). With a worker, the slot must describe the steps actually applied to the captured world. The scheduler’s `slot` counts steps already taken from the queue, which can include work still in flight.
- `restore(data, slot)` replaces the entire simulation before resolving. The game owns the encoding, validation and any decompression limits. The host sends at most eight 24 KiB chunks per request, base64-encoded over the peer link. After restore the same history and verification rules apply from the saved slot. The host continues playing throughout, so the needed history can expire during transfer.

A recovery attempt has a 60-second deadline including capture, transfer, restore, catch-up and admission. On a recovery protocol failure the scheduler closes and calls `resumeFailed(reason)` (see "ResumeFailure"). Discard that connection and scheduler before retrying. A failed or interrupted restore can leave the game’s world incomplete.

## Host silence and migration

- A member that hears nothing from the host for `silentMs` asks the connection layer to drop the host (`dropHost`). The connection layer may also drop the host on its own when its link times out. Either way the connection layer chooses the new host and tells the scheduler (`hostChanged`).
- A host replaced this way because its own page was frozen or hidden does not carry on next to the new host once it runs again: it leaves (see "Leaving after a freeze" below).
- **Migration.** The new host asks every member for the last turn it received. Members send the turns the new host lacks, report their progress, and resend their commands not yet seen in a turn. The new host waits up to `migrateMs` for reports (during loading, until the load deadline, at least `migrateMs`), broadcasting a heartbeat every `loadBeatMs` meanwhile. Members that do not report are dropped with `left`. The new host then sends each member the turns it lacks and continues from the next turn; the first new turn announces the old host's drop (`left`) with its `dropCommands`. `migrating` is true on every peer while this is in progress.
- **Only this peer lost the host.** If someone claims to be the new host while this peer's host still talks, this peer answers `stale`, and the claimant leaves the match with `left`. A claim is held for `staleMs`: if this peer's host stays silent that long, it is treated as gone. A host that was host from the start ignores `stale`.
- **Nobody reports to the new host.** With three or more peers, a new host that hears from no member within the wait cannot tell "everyone else left at once" from "I am cut off" and leaves with `isolated`. A two-peer match continues.
- A member waiting for a new host that stays silent for `silentMs` leaves with `left`.
- Several hosts leaving in a row are handled the same way; every departed host's drop is announced exactly once.

## Leaving after a freeze

A page can stop running (blocked main thread, long garbage collection, hidden tab) long enough for the others to replace it as host or drop it as a member, without it knowing. Rather than play on alone once it runs again, which would split the match into two that each believe the other left, such a peer leaves with `selfDropped('frozen')`, or `selfDropped('hidden')` when the page is reported hidden (`visibility(true)`) or was reported hidden at any point since its last `update()`.

- **Freeze limit**: `silentMs − freezeMarginMs`, but never below `max(loadBeatMs, waitBeatMs, waitShowMs + turnMs) + frozenMs` (the host's longest normal gap between messages to everyone, plus a frame that does not count as a freeze). With the defaults the limit is 8000 ms and the floor 2700 ms.
- **Host**: leaves when the time since it last sent a message to everyone reaches the limit, while loading or running, also as a new host during migration. Not in `over`, and not when it is the only member left. Because this counts from its last message rather than its last `update()`, it also covers a host that freezes before its first `update()` and a game that calls `update()` only from the render loop.
- **Member**: leaves only while running, when the time since its last `update()` is more than `frozenMs` and reaches the limit. A freeze while loading is not judged (the link timeout is relaxed then and `loadMs` rules), with one exception: when a `memberLost` or `hostChanged` report arrives while running and within `frozenMs` after a freeze ended, that freeze counts even if it ended before this peer started running.
- **When it is checked**: in `update()`, at the start of `memberLost()` and `hostChanged()` (before the report is acted on), and on the host at the start of `receive()`. While `canAdvance()` returns false, `update()` records the current time and skips this check, and the host skips the check in `receive()` too. A member does not check in `receive()`, so a verdict from the host already queued when the page thaws still gives its real reason (for example `stall`) when the game hands queued messages to `receive()` before its first `update()`; if `update()` runs first, the member leaves with `frozen`.
- **The others** carry on as when a peer really leaves: with three or more peers the remaining members change host (or the host drops the member); with two, the remaining peer continues alone.
- **Guarantee**: no split while the connection layer's link timeout in a match is at least `silentMs` (see "Requirements on the connection layer" below) and `silentMs − freezeMarginMs` is above the floor. When the floor is above `silentMs` (`silentMs` below 2700 ms with the other options at their defaults), a freeze lasting between `silentMs` and the floor can still split the match.
- **Accepted cost**: a freeze between the limit and `silentMs` (8 to 10 s with the defaults) ends this peer's match even though the others might not have replaced or dropped it yet. Likewise a hidden page whose `update()` stopped leaves with `hidden` at the limit, before the `silentMs` of hidden time that `visibility(false)` judges.
- **Compatibility**: this adds no lockstep message and changes none. Peers running `@pocketrts/lockstep` 0.1.0 and 0.2.0 can share a match; only peers on 0.2.0 apply this rule (a 0.1.0 host that froze still plays on alone).

## Leaving the match on this peer

`selfDropped(reason)` is called once when this peer is out of the match; the scheduler is closed afterwards. Besides the host's verdicts, a peer leaves on its own when it becomes host but nobody reports (`isolated`), when the page stays hidden for `silentMs` or longer while running with other members (`hidden`, reported through `visibility(hidden)`), when it was out of touch for the freeze limit (`frozen`, or `hidden` if the page was hidden meanwhile; see "Leaving after a freeze"), when it loses the host (`left`), or when it fails as host to broadcast a turn announcing a return (`left`).

## Requirements on the connection layer

- Reliable, ordered delivery per pair of peers (for example a room channel from `@pocketrts/net`).
- Report a lost member that is not the host (`memberLost`) and a host change (`hostChanged`), choosing the same new host on every peer.
- Remove a member on `dropped` unless `gone` is true, and drop the host on `dropHost`.
- `members` given at the start includes every member and self; every peer must use the same options, except `freezeMarginMs`.
- In a match, a link timeout of at least `silentMs`, so that the connection layer never drops a peer sooner than the scheduler's freeze rule assumes. The `@pocketrts/net` match-phase timeout (10 s, see `docs/product/netplay-rooms.md` "Link loss and heartbeat") equals the default `silentMs`; a shorter timeout voids the guarantee in "Leaving after a freeze".
- Every member starts receiving lockstep messages as soon as it learns that the match starts. With `@pocketrts/net` channels, a message for a channel name that is not open yet is dropped, so each member opens the `'lockstep'` channel in the same synchronous callback that tells it about the start (no `await` in between); a member that opens it later misses the host's start and first turns and is dropped with `stall`. When the scheduler is created later than that, the game buffers the messages that arrive meanwhile and hands them to `receive` once it exists.
- With `@pocketrts/net`, loading can freeze a page for many seconds, so the session's link timeout is typically relaxed to about `loadMs + 5000` during loading and restored once `phase` leaves `loading`.

## Options and defaults

Every peer in a match must use the same values, except `freezeMarginMs`. Invalid values are refused with a `RangeError` when the options are filled in (`lockstepOptions()` or the scheduler's constructor): `turnTicks`, `turnMs`, `lead`, `keepTurns`, `lagTurns`, `checkTurns`, `maxFrameSteps` and `turnBytes` must be positive finite integers, every other option a non-negative finite number, and `keepTurns` must be greater than `lead`.

| Option | Default | Meaning |
|--------|---------|---------|
| `turnTicks` | 3 | Slots per turn. |
| `turnMs` | 100 | Beat length (ms): one turn per beat. |
| `lead` | 2 | Turns sent ahead of the beat; commands run about `lead` turns after being issued. |
| `keepTurns` | 600 | Recent turns kept for migration and recovery. |
| `lagTurns` | 8 | The host halts while someone lags more than this many turns. |
| `waitShowMs` | 600 | Accumulated halt time before the wait list is shown. |
| `waitKeepMs` | 1500 | Members that blocked this recently stay on the wait list. |
| `waitBeatMs` | 500 | Wait list broadcast interval while halted (host heartbeat). |
| `stallMs` | 10000 | A blocking member with no progress this long is dropped (`stall`). |
| `silentMs` | 10000 | Host silence before members drop the host; hidden time before `hidden`; with `freezeMarginMs`, sets the freeze limit. |
| `staleMs` | 1500 | How long a rival host claim is held while this peer's host may still speak. |
| `migrateMs` | 5000 | Time a new host waits for member reports. |
| `checkTurns` | 10 | Checksums compared at the end of turn n when (n + 1) is a multiple of this. |
| `frozenMs` | 2000 | Gap between `update` calls above which this peer counts as frozen. |
| `freezeMarginMs` | 2000 | Margin below `silentMs` for the freeze limit (see "Leaving after a freeze"); need not match across peers. |
| `loadMs` | 60000 | Loading deadline; peers not ready are dropped (`load`). |
| `loadBeatMs` | 500 | Loading status and migration heartbeat interval. |
| `turnBytes` | 40000 | Command bytes per turn; leaves room under a 64 KiB message limit. |
| `entryBytes` | 32 | Per-command overhead counted toward `turnBytes`. |
| `maxFrameSteps` | 24 | Most slots `frameSteps` advances in one frame. |

## Reason codes

| Code | Type | Meaning |
|------|------|---------|
| `left` | `DropReason` | The member left or its connection was lost; also an old host announced by its successor, and a member that did not report to a new host. For `selfDropped`, this peer lost the host or was the host and failed to broadcast a turn announcing a return. Unknown reasons received from the wire count as `left`. |
| `desync` | `DropReason` | Its checksum differed from the host's. |
| `stall` | `DropReason` | It blocked everyone and made no progress for `stallMs`. |
| `load` | `DropReason` | It was not ready within `loadMs`. |
| `isolated` | `SelfDropReason` only | This peer became host but no member reported within the wait (three or more peers only). |
| `hidden` | `SelfDropReason` only | The page stayed in the background for `silentMs` or longer during the match, or this peer was out of touch for the freeze limit while the page was hidden. |
| `frozen` | `SelfDropReason` only | This peer was out of touch for the freeze limit with the page not hidden: the others may already have replaced or dropped it, so it leaves instead of playing on alone. |

### ResumeFailure

| Code | Meaning |
|------|---------|
| `unavailable` | The host lacks authority, cannot admit the member now, denies admission under `mayReturn`, or the return commands alone exceed the turn budget. |
| `history` | Required turns are unavailable without a usable fallback, or replay data is inconsistent. |
| `snapshot` | An explicit snapshot has no provider, or capture, size, chunk, slot or restore checks failed. |
| `desync` | The returning peer’s live checksum differs from the host’s. |
| `timeout` | Recovery did not finish within the deadline. |
| `host-changed` | The scheduler received a host change during recovery. |

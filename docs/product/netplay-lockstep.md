# Netplay: lockstep scheduler (@pocketrts/lockstep)

`@pocketrts/lockstep` is an optional deterministic lockstep turn scheduler: the host orders every player's commands into turns and broadcasts them on a fixed beat, and every peer simulates up to the end of a turn only after it has received that turn. It also handles loading, waiting for slow peers, checksum comparison, drops and host migration. It is pure logic with no connections, timers or game rules: the game feeds it messages, the current time and membership changes, and it answers through hooks. Terms (member, host, host migration) are defined in `docs/product/netplay-overview.md` "Terms".

## When to use lockstep

Lockstep applies only when **every peer runs the same deterministic simulation and only commands are exchanged**: the same commands must give bit-identical results on every device (seeded randomness, no wall-clock reads, deterministic iteration order, controlled floating point). `@pocketrts/determinism` provides cross-engine math, seeded randomness and world checksums for this (`docs/product/algorithms-determinism.md`). In return bandwidth stays small whatever the size of the world. The costs:

- the match runs at the pace of the slowest peer;
- commands take effect about `lead` turns after they are issued (0.2 s with the defaults);
- membership is fixed at the start: no joining mid-match, no reconnect, a dropped peer is out for good;
- divergence is detected (checksums) but never repaired: a diverging peer is dropped.

Anything where one peer can own the state (turn-based games, lobbies, menus) uses host-authoritative state instead (`docs/product/netplay-rooms.md` "Host-authoritative state").

## Phases

`phase` is `loading` at the start, `running` once the host starts the match, and `over` after the game calls `finish()` (results screen: the scheduler stops ordering and stops watching the host). `close()` ends everything; nothing is sent or processed afterwards.

## Loading and start

- Each peer calls `ready()` once it has built its world. Members report it to the host; the host broadcasts who has loaded every `loadBeatMs` (this also serves as the host's heartbeat). `loaded` lists the ready members.
- The host starts when every member is ready (or already dropped) or when `loadMs` has passed since the scheduler was created. Members not ready by then are dropped with `load`.
- On start the host sends turns 0 to `lead` at once and then one turn per beat (`turnMs`). A member that receives a turn while still loading starts running.

## Turns and commands

- A turn has `turnTicks` slots; a slot is one simulation step (a paused world still consumes slots, so turn numbers are not world tick numbers). Turn n's commands run in its first slot.
- Before each step the game takes the commands for the next slot; when the next turn has not arrived there is nothing to take and the game must not step. `available()` is the number of slots that can be advanced now.
- Commands are opaque strings (binary data goes through `bytesToText` / `textToBytes`, base64). A peer can issue a command at any time; the host puts it into the next turn it sends, in the order received. What runs is always the copy carried by the turn, identical on every peer.
- The host checks each member's command with the game's `authorize(from, data)` and silently discards what fails. The host's own commands and the system commands from `dropCommands` are not checked.
- Each command carries a per-member sequence number. A member keeps its commands until it sees them in a turn and resends them after a host migration; the host never takes the same sequence number twice.
- One turn carries at most `turnBytes` of command data, counting `entryBytes` per command; the rest waits for later turns. A single command larger than that still goes out alone in one turn and may exceed the transport's message limit.
- If sending a turn fails (for example over the transport's message limit), the error is logged and the scheduler carries on; peers that missed the turn fall behind and are eventually dropped.

## Waiting for slow peers

- Every peer reports each finished turn to the host. While any member is more than `lagTurns` turns behind the next turn the host would send, the host stops sending new turns: the match runs at the slowest peer's pace.
- Halt time accumulates (and decays at half speed while not halted). Once it reaches `waitShowMs`, the host broadcasts the wait list: members that blocked within the last `waitKeepMs`. `waiting` holds it on every peer. While halted, the wait list is resent every `waitBeatMs`, which also serves as the host's heartbeat.
- A blocking member that makes no progress for `stallMs` is dropped with `stall`.
- A peer that falls behind catches up: `frameSteps` takes extra steps per frame when more than `(lead + 1) × turnTicks` slots are in hand, at most `maxFrameSteps` per frame, and never builds up a backlog of time while waiting for turns.
- A peer whose `update()` calls are more than `frozenMs` apart was frozen (loading, background page, a long frame); the frozen time is not charged against other peers' silence or progress. A freeze long enough that the others may already have replaced or dropped this peer ends its match instead (see "Leaving after a freeze" below).

## Checksums and desync

At the end of turn n, when `(n + 1)` is a multiple of `checkTurns`, every peer passes an integer checksum of its world. The host compares each member's value with its own and drops a member whose value differs with `desync`.

## Drops

- Only the host drops members. Its verdicts travel inside turns, so every peer applies a drop at the same point in the command stream; the game's `dropCommands(id, reason)` can insert system commands (for example an AI taking over the dropped player's side) into that same turn.
- Every remaining peer gets `dropped(id, reason)` once per dropped member and must remove it from the connection layer. The dropped member is told directly and gets `selfDropped(reason)`.
- The host drops a member when the connection layer reports it lost (`left`), when it stalls (`stall`), desyncs (`desync`) or fails to load (`load`), or when the game calls `drop(id, reason)` on the host (ignored on other peers).
- A member that sees another member's link lost waits for the host's verdict; if the host leaves first, the new host announces it.
- `dropCommands` runs only on the host (or the peer becoming host). It may be called and its result discarded when the drop turns out to be announced already, so it must have no side effects.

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
- **When it is checked**: in `update()`, at the start of `memberLost()` and `hostChanged()` (before the report is acted on), and on the host at the start of `receive()`. A member does not check in `receive()`, so a verdict from the host already queued when the page thaws still gives its real reason (for example `stall`) when the game hands queued messages to `receive()` before its first `update()`; if `update()` runs first, the member leaves with `frozen`.
- **The others** carry on as when a peer really leaves: with three or more peers the remaining members change host (or the host drops the member); with two, the remaining peer continues alone.
- **Guarantee**: no split while the connection layer's link timeout in a match is at least `silentMs` (see "Requirements on the connection layer" below) and `silentMs − freezeMarginMs` is above the floor. When the floor is above `silentMs` (`silentMs` below 2700 ms with the other options at their defaults), a freeze lasting between `silentMs` and the floor can still split the match.
- **Accepted cost**: a freeze between the limit and `silentMs` (8 to 10 s with the defaults) ends this peer's match even though the others might not have replaced or dropped it yet. Likewise a hidden page whose `update()` stopped leaves with `hidden` at the limit, before the `silentMs` of hidden time that `visibility(false)` judges.
- **Compatibility**: this adds no lockstep message and changes none. Peers running `@pocketrts/lockstep` 0.1.0 and 0.2.0 can share a match; only peers on 0.2.0 apply this rule (a 0.1.0 host that froze still plays on alone).

## Leaving the match on this peer

`selfDropped(reason)` is called once when this peer is out of the match; the scheduler is closed afterwards. Besides the host's verdicts, a peer leaves on its own when it becomes host but nobody reports (`isolated`), when the page stays hidden for `silentMs` or longer while running with other members (`hidden`, reported through `visibility(hidden)`), when it was out of touch for the freeze limit (`frozen`, or `hidden` if the page was hidden meanwhile; see "Leaving after a freeze"), or when it is the one that lost the host (`left`).

## Requirements on the connection layer

- Reliable, ordered delivery per pair of peers (for example a room channel from `@pocketrts/net`).
- Report a lost member that is not the host (`memberLost`) and a host change (`hostChanged`), choosing the same new host on every peer.
- Remove a member on `dropped`, and drop the host on `dropHost`.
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
| `keepTurns` | 600 | Recent turns kept for resending during migration. |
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
| `left` | `DropReason` | The member left or its connection was lost; also an old host announced by its successor, and a member that did not report to a new host. As `selfDropped`: this peer was the one cut off from the host. Unknown reasons received from the wire count as `left`. |
| `desync` | `DropReason` | Its checksum differed from the host's. |
| `stall` | `DropReason` | It blocked everyone and made no progress for `stallMs`. |
| `load` | `DropReason` | It was not ready within `loadMs`. |
| `isolated` | `SelfDropReason` only | This peer became host but no member reported within the wait (three or more peers only). |
| `hidden` | `SelfDropReason` only | The page stayed in the background for `silentMs` or longer during the match, or this peer was out of touch for the freeze limit while the page was hidden. |
| `frozen` | `SelfDropReason` only | This peer was out of touch for the freeze limit with the page not hidden: the others may already have replaced or dropped it, so it leaves instead of playing on alone. |

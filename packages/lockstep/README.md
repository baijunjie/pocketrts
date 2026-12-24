# @pocketrts/lockstep

Deterministic lockstep turn scheduler for small peer-to-peer games. The host orders every player's commands into turns and broadcasts them on a fixed beat; each peer simulates up to the end of a turn only after receiving it. The package also handles loading, catch-up and waiting for slow peers, checksum comparison, drops, and host migration.

It is pure logic: no DOM, no timers, no connections, no game rules. It has no runtime dependencies and does not import `@pocketrts/net`.

- **Core** — `@pocketrts/lockstep/core` (also `@pocketrts/lockstep`): the scheduler. You give it messages, the current time and membership changes; it calls your hooks to send messages and report events. Use it directly to drive your own turn loop.
- **Kit** — `@pocketrts/lockstep/kit`: `connectMatch` drives a synchronous simulation. `connectAsyncMatch` drives a batched one, including a worker. Both manage recovery after a lost connection. See [Running a match with the Kit](#running-a-match-with-the-kit).

The [demo](../../apps/lockstep-demo) runs three clients of the Kit on one page.

## When to use it

Use it only when **every peer runs the same deterministic simulation and only commands are synchronized**:

- The simulation must produce bit-identical results on every device from the same commands (fixed-point or carefully controlled floating point, deterministic iteration order, seeded randomness, no wall-clock reads).
- The whole match runs at the pace of the slowest device.
- Commands run about `lead` turns after being issued (0.2 s with the defaults).
- Only members of the original roster can return, and only when recovery is enabled.

In exchange, bandwidth stays tiny whatever the size of the world, and there is no separate state-sync format to maintain. For turn-based games, lobbies or any game where one peer can own the state, use a host-authoritative model instead (for example `HostState` in `@pocketrts/net`).

## Install

```sh
pnpm add @pocketrts/lockstep
```

ES module, TypeScript types included. Needs `btoa` / `atob` (browsers, Node.js 16+, Workers) for the text helpers and snapshot transfers.

## Interface

| Export | Role |
|--------|------|
| `Lockstep`, `LockstepPhase` | The scheduler and its current match phase. |
| `LockstepConfig` | Start-up data: `self`, `host`, `members`, `authorize`, `dropCommands`, `canAdvance`, `mayReturn`, `returnCommands`, `snapshot`, `now`, `options`. |
| `LockstepHooks` | Callbacks: `send`, `dropped`, `selfDropped`, `dropHost`, `status`, `returned`, `resumeFailed`, `checked`. |
| `LockstepOptions`, `DEFAULT_LOCKSTEP_OPTIONS`, `lockstepOptions()` | Parameters, their defaults, and defaults filled in for a partial object. |
| `frameSteps()`, `catchupSlots()`, `FrameOptions` | How many slots to advance in a render frame, with catch-up. |
| `DropReason`, `SelfDropReason`, `DROP_REASONS` | Reason codes. |
| `LockstepMsg`, `Turn` | Wire messages (plain JSON). |
| `SnapshotProvider`, `MatchSnapshot` | Capture and restore the full simulation together with its next slot. |
| `MAX_SNAPSHOT_BYTES` | Upper bound on the size of a recovery snapshot. |
| `ResumeFailure` | Reasons a replacement scheduler could not rejoin. |
| `LockstepQueue<C>`, `CommandCodec<C>` | Optional typed command queue over a `Lockstep`, with your encoder. |
| `bytesToText()`, `textToBytes()` | Binary command data to base64 text and back (`null` for invalid text). |

### `LockstepConfig`

| Field | Meaning |
|-------|---------|
| `self`, `host` | This peer's member id and the current host's id (from the room session). |
| `members` | Every member at the start of the match, including `self`. Spectators may be members too. |
| `authorize(from, data)` | Runs on the host for each member command. Return `false` to drop it (for example: a member may only command its own side, system commands are host-only). The host's own commands and the results of `dropCommands` and `returnCommands` bypass this check. |
| `dropCommands?(id, reason)` | Returns system commands to insert into the same turn that announces `id`'s drop. Also called with `(oldHost, 'left')` on the peer that becomes host after a migration. Runs only on the (new) host. Keep the hook free of side effects. Default: no commands. |
| `canAdvance?()` | Enable recovery and use the transport's authority check to decide when peers can advance and the host can order turns. |
| `mayReturn?(id)` | The host checks admission when recovery starts and again before restoring control. Supply the same policy and decision data to every potential host. By default a drop leaves the member eligible to return. |
| `returnCommands?(id)` | Supply host-only commands for the turn that restores control. Keep this hook pure because a full turn can defer the return. |
| `snapshot?` | Supply a `SnapshotProvider` for recovery after a refresh or a gap in retained turn history. |
| `now()` | Monotonic clock in milliseconds, for example `() => performance.now()`. |
| `options?` | `Partial<LockstepOptions>`; every peer must use the same values. |

Example: hand a dropped player's side to the computer. `sideOf` and `encodeCommand` are the game's; `authorize` keeps the system command host-only, and the scheduler puts the result in the same turn as the drop, never passes it through `authorize`, and withdraws it if a migration finds the drop already announced, so each side is taken over exactly once on every peer.

```ts
const ls = new Lockstep({
  self, host, members,
  now: () => performance.now(),
  // Members may only command their own side; system commands such as takeover are host-only
  authorize: (from, d) => game.mayIssue(from, d),
  // Called on the host for every drop, and on a new host for the old host (reason 'left')
  dropCommands: id => {
    const side = sideOf(id); // 0 = the member controls no side
    return side ? [bytesToText(encodeCommand({ kind: 'takeover', side }))] : [];
  },
}, hooks);
```

### `LockstepHooks`

| Hook | When |
|------|------|
| `send(to, msg)` | Deliver `msg` reliably and in order to member `to` or to all other members (`'all'`). Messages are plain JSON. The host logs a failed turn broadcast and carries on unless the turn announces a return, in which case it closes with `selfDropped('left')`. |
| `dropped(id, reason, gone)` | The host's verdict reached this peer: close the link to `id` and remove it from your member list. `gone` means the connection layer already reported it lost or replaced it as host. It can be back by now on a new link, so close the link only when `gone` is false. Called once per drop on every remaining peer. |
| `selfDropped(reason)` | Called once after the scheduler closes because this peer was dropped, isolated, hidden or frozen too long, or failed to broadcast a return as host. |
| `returned?(id)` | Confirm a verified return with the transport when the scheduler accepts the turn announcing it. |
| `resumeFailed?(reason)` | Handle a failed recovery attempt and discard the replacement connection and scheduler. |
| `checked?(id, turn, matches)` | Host only: a member's checksum was compared, also while it is recovering. |
| `dropHost()` | The host was silent for `silentMs`, or proved gone after someone else claimed to be host: ask the connection layer to drop the host. The connection layer then picks the new host and you call `hostChanged`. |
| `status()` | Something the UI may show changed: `phase`, `waiting`, `migrating`, `loaded`. |

### `Lockstep`

Inputs:

| Method | Call when |
|--------|-----------|
| `ready()` | This peer finished building its world. The host starts when everyone is ready or `loadMs` has passed. |
| `resume(slot?)` | Start a fresh non-host scheduler in recovery instead of calling `ready()`. Supply the next slot of the retained world or omit it to request a full snapshot. |
| `update()` | Every frame, and on a timer (for example every 100 ms) while there is no render loop (loading, background). |
| `receive(from, msg)` | A lockstep message arrived from member `from`. Malformed messages are ignored. |
| `memberLost(id)` | The connection layer lost a member that is not the host. |
| `hostChanged(id)` | The connection layer chose a new host (the old one is gone). |
| `submit(data)` | A local command (opaque string). |
| `take()` | Before each simulation step: the commands to run in this slot, or `null` when the next turn has not arrived (do not step). |
| `stepped()` | After each step: returns the turn number when a turn was just completed, else `null`. |
| `isCheckTurn(n)` / `checksum(n, v)` | When `stepped()` returned `n` and `isCheckTurn(n)`, compute an integer checksum of your world and pass it. The host drops peers whose value differs from its own. |
| `visibility(hidden)` | The page was hidden or shown again. |
| `drop(id, reason)` | The host removes an active member through an ordered turn. Use `mayReturn` to restrict readmission. |
| `finish()` | This peer's match is over (results screen): stop ordering and stop watching the host. |
| `close()` | Tear down; nothing is sent or processed afterwards. |

| Recovery state | Meaning |
|----------------|---------|
| `slot` | The next simulation slot to execute, counting paused slots. |
| `recovering` | Whether this scheduler is waiting for a verified return. |

State for the UI: `phase` (`'loading' | 'running' | 'over'`), `isHost`, `host`, `members`, `waiting` (members the host is halted for), `migrating`, `loaded` (ready members while loading), `turn`, `available()`, `hostSilentFor()`, `options`.

## Running a match with the Kit

`connectMatch` needs a reliable ordered channel and your deterministic game. A `Channel` from `@pocketrts/net` fits `MatchChannel` as it is; so does anything else with the same members.

```ts
import { connectMatch } from '@pocketrts/lockstep/kit';

const match = connectMatch<Command>(channel, {
  encode, decode,                                  // decode returns null for malformed data
  authorize: (from, cmd) => cmd.kind === 'move' && cmd.owner === from,
  step: commands => world.step(commands),
  checksum: () => world.checksum(),
  takeover: owner => [{ kind: 'takeover', owner }], // a stand-in plays the seat from this slot on
  handback: owner => [{ kind: 'handback', owner }], // the verified player is back from this slot on
  save: () => world.save(),
  restore: data => world.restore(data),
}, { members, now: () => performance.now(), mayReturn: id => !banned.has(id) });

match.onStatus = () => render(match.stage);
match.onEvent = event => log(event);
match.ready();                       // the world is built
match.frame(elapsedMs);              // every frame, and on a timer while no frames run
match.submit({ kind: 'move', owner, x, y }); // false unless this player controls its seat

// After `disconnected`: a replacement connection under the original member id
const abort = new AbortController();
await match.reconnect(async () => {
  const session = await resumeMatch(browserRoomDeps(config), ticket, abort.signal);
  return channels(session).channel('lockstep');
}, () => abort.abort());

match.finish();                      // results screen
match.dispose();                     // teardown; the room session stays open
```

**Connected is not in control.** `reconnect` resolves once the channel is attached. `stage` then moves through `restoring`, `catching-up` and `verifying`, and becomes `playing` only when the host has compared a live checksum and ordered the return in a turn. Until then `submit` returns false and the stand-in keeps the seat.

| `stage` | Meaning |
|---------|---------|
| `loading` | Waiting for `ready()` here or on other peers. |
| `playing` | This player controls its seat. |
| `offline` | No connection. The world is kept for `reconnect`. |
| `connecting` | `reconnect` is opening a channel, or waiting for a [batched simulation](#batched-simulation) to finish. |
| `restoring`, `catching-up`, `verifying` | Connected, but not in control: waiting for history or a snapshot, replaying missed turns, waiting for the comparison. |
| `over`, `closed` | After `finish()`, after `dispose()`. |

| Event | Meaning |
|-------|---------|
| `connected` | A replacement channel is attached. `from` is `retained` (continue the kept world) or `snapshot`. |
| `disconnected`, `resume-failed` | This peer is offline again, with the reason. |
| `dropped`, `returned` | The host ordered a member's removal or verified return. |
| `host` | Another member is host. |
| `checked` | Host only: a checksum comparison and its result. |

- A diverged world, a former host's world and one whose `step` or `restore` failed are never continued: the next `reconnect` asks for a snapshot. An error thrown by `step` disconnects the peer and is passed on to the caller of `frame`. Without `save` and `restore`, such a player cannot return.
- After a page refresh, open the replacement channel first and pass `resume: true`.
- A newer `reconnect` replaces a pending one: its `cancel` runs, and a channel that still arrives is closed.
- The Kit closes the channel and leaves its session when the connection ends. The game keeps the ticket, opens connections, decides who may return, and plays the seat of an absent player.

### Batched simulation

Open the channel immediately. Supply a `MatchSimulation` once the simulation has started.
A `SimClient` from the optional `@pocketrts/sync` package implements this contract.

```ts
import { connectAsyncMatch } from '@pocketrts/lockstep/kit';

const match = connectAsyncMatch<Command>(channel, {
  encode, decode, authorize, takeover, handback, snapshot,
  onChecksum(turn, value) { record(turn, value); },
}, { members, now: () => performance.now(), mayReturn });
const sim = createSimulation({ commands: match });
await sim.ready;
match.ready(sim);
```

Each `frame(elapsedMs)` polls the network and returns the number of slots submitted.
A busy simulation gets no further slots. Its `step()` must call `match.take()` once and return
whether it received commands (an empty array counts). Record each `checkpoint(label)` at the
preceding slot and send its label and digest back through `onChecksum`. The Kit translates labels
to turns, flushes once per batch with `stopOnPause: false` and exposes the time left in `accMs`.
Use `control` in place of the three typed authorization and seat hooks for existing encoded commands.

`match.slot` is the next acknowledged slot. Have `snapshot.save()` capture the authoritative
bytes and their next slot together. Resolve `snapshot.restore(data, slot)` only after restoring both.
`match.retained` stays true while a sent batch awaits its answer, even inside the `disconnected`
event. `reconnect` then opens the channel, waits up to five seconds for the answer and resumes from
the slot reached. It resolves false if the simulation fails or stays busy (`retained` turns false:
use a snapshot), or if the new channel closes during the wait (`retained` stays true). A partly built,
never sent batch or a terminal simulation failure requires a new simulation and match with
`resume: true`. Dispose the match before destroying the simulation.

See the [integration example](../../docs/rts-integration.md#run-a-batched-simulation) and the
[virtual clock implementation](../../apps/lockstep-demo/src/simulation.ts).

## Minimal usage

Run the scheduler on its own sub-channel of a room session, so it can share the session with host state and game messages. This uses `channels(session)` from `@pocketrts/net`; any reliable ordered transport with the same shape works. To play several matches in one session, close the channel when this peer's match ends (`ch.close()`) and open `'lockstep'` again for the next match.

Every member must open the `'lockstep'` channel in the same synchronous callback in which it learns that the match starts (for example the handler of your start message), with no `await` in between. A message for a channel name that is not open yet is dropped, so a member that opens it later loses the host's `go` and the first turns, never catches up, and is finally dropped for `stall`. If the scheduler itself is created later (after an `await`, or once your UI has switched screens), open the channel at once anyway and buffer what arrives until then:

```ts
// In the start handler, synchronously:
const ch = channels(session).channel('lockstep');
const early: [number, unknown][] = [];
ch.onMessage = (from, msg) => void early.push([from, msg]);
// Later, right after creating the scheduler:
ch.onMessage = (from, msg) => ls.receive(from, msg as LockstepMsg);
for (const [from, msg] of early.splice(0)) ls.receive(from, msg as LockstepMsg);
```

```ts
import { channels, type RoomSession } from '@pocketrts/net';
import { Lockstep, LockstepQueue, frameSteps, type LockstepMsg } from '@pocketrts/lockstep';

const STEP = 1 / 30; // simulation step (s); with turnTicks 3 one turn is 0.1 s

function startMatch(session: RoomSession, game: MyGame) {
  const ch = channels(session).channel('lockstep');
  const ls = new Lockstep(
    {
      self: session.self,
      host: session.host,
      members: [...session.members.keys()],
      authorize: (from, data) => game.mayIssue(from, data),
      dropCommands: (id, reason) => game.commandsOnDrop(id, reason),
      now: () => performance.now(),
    },
    {
      send: (to, msg) => ch.send(to, msg),
      dropped: (id, _reason, gone) => { if (!gone) session.drop(id); },
      selfDropped: reason => game.showLeft(reason),
      dropHost: () => session.drop(session.host),
      status: () => game.renderStatus(ls),
    },
  );
  ch.onMessage = (from, msg) => ls.receive(from, msg as LockstepMsg);
  ch.onMember = (id, joined) => {
    // The old host leaving is followed by onHost
    if (!joined && id !== ls.host) ls.memberLost(id);
  };
  ch.onHost = id => ls.hostChanged(id);

  const queue = new LockstepQueue(ls, game.codec); // or call ls.submit / ls.take with strings yourself
  let acc = 0;
  const timer = setInterval(() => { if (ls.phase !== 'running') ls.update(); }, 100);
  const onVisibility = () => ls.visibility(document.hidden);
  document.addEventListener('visibilitychange', onVisibility);

  game.build().then(() => ls.ready());

  game.onFrame = (dt: number) => {
    ls.update();
    const r = frameSteps(acc + dt, STEP, ls.available(), ls.options);
    acc = r.acc;
    for (let k = 0; k < r.steps; k++) {
      const cmds = queue.take();
      if (!cmds) break;
      game.step(cmds);
      const n = ls.stepped();
      if (n !== null && ls.isCheckTurn(n)) ls.checksum(n, game.checksum());
    }
  };
  game.onCommand = cmd => queue.submit(cmd);
  game.onEnd = () => { ls.finish(); }; // results screen: the match is over for this peer
  game.onClose = () => {
    ls.close();
    ch.close();
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
```

Loading a world can freeze a page for many seconds. Let the scheduler's `loadMs` decide who failed to load, and relax the connection layer's heartbeat timeout meanwhile (for example call `session.setLinkTimeout(loadMs + 5000)` at the start and `setLinkTimeout(null)` once `phase` leaves `'loading'`).

## Reason codes

Games turn these codes into their own text.

| Code | Type | Meaning |
|------|------|---------|
| `left` | `DropReason` | The peer left or its connection was lost (also: an old host announced by its successor, a member that never reported to a new host). As `selfDropped`, this peer lost the host or was itself the host and failed to broadcast a turn announcing a return. Unknown codes from the wire are read as `left`. |
| `desync` | `DropReason` | Its checksum differed from the host's. |
| `stall` | `DropReason` | It blocked everyone and made no progress for `stallMs`. |
| `load` | `DropReason` | It was not ready within `loadMs`. |
| `isolated` | `SelfDropReason` only | This peer became host, but no other member reported within `migrateMs` (it cannot tell "everyone else left at once" from "I am cut off", so it leaves). Two-peer matches are not affected. |
| `hidden` | `SelfDropReason` only | The page stayed in the background for `silentMs` or longer, or its `update` stopped for the freeze limit (see "Freezes" below) while it was hidden. |
| `frozen` | `SelfDropReason` only | This peer was out of touch for the freeze limit (see "Freezes" below) with the page not hidden: the others may already have replaced or dropped it, so it leaves instead of playing on alone. |

## Parameters

Every peer in a match must use the same values, except `freezeMarginMs`. `lockstepOptions()` and the `Lockstep` constructor throw a `RangeError` when `turnTicks`, `turnMs`, `lead`, `keepTurns`, `lagTurns`, `checkTurns`, `maxFrameSteps` or `turnBytes` is not a positive finite integer, when any other option is not a non-negative finite number, or when `keepTurns` is not greater than `lead`.

| Option | Default | Meaning |
|--------|---------|---------|
| `turnTicks` | 3 | Simulation slots per turn. A paused world still consumes slots. |
| `turnMs` | 100 | Beat length (ms): one turn per beat. Match it to `turnTicks` × your step length. |
| `lead` | 2 | Turns sent ahead of the beat; commands run about `lead` turns after issue. |
| `keepTurns` | 600 | Recent turns kept for resending during migration. |
| `lagTurns` | 8 | The host halts while someone is more than this many turns behind. |
| `waitShowMs` | 600 | Accumulated halt time before `waiting` is shown. |
| `waitKeepMs` | 1500 | Members that blocked this recently stay in `waiting`. |
| `waitBeatMs` | 500 | Wait-list broadcast interval while halted (also the host heartbeat). |
| `stallMs` | 10000 | A blocker without progress this long is dropped (`stall`). |
| `silentMs` | 10000 | Host silence before members drop the host; background time before `hidden`; with `freezeMarginMs`, the freeze limit. |
| `staleMs` | 1500 | How long a rival host claim is held while our host may still speak. |
| `migrateMs` | 5000 | Time a new host waits for member reports. |
| `checkTurns` | 10 | Checksums compared at the end of turn n when (n + 1) is a multiple of this. |
| `frozenMs` | 2000 | A gap between `update` calls above this means this peer was frozen; timers are not charged for it. |
| `freezeMarginMs` | 2000 | Margin below `silentMs` for the freeze limit (see "Freezes"). Unlike the others, it need not match across peers. |
| `loadMs` | 60000 | Loading deadline; peers not ready are dropped (`load`). |
| `loadBeatMs` | 500 | Loading-status broadcast interval (also the host heartbeat). |
| `turnBytes` | 40000 | Command bytes per turn; the rest waits. Keep it below your transport's message limit (64 KB in `@pocketrts/net`). |
| `entryBytes` | 32 | Per-command overhead counted toward `turnBytes`. |
| `maxFrameSteps` | 24 | Upper bound of `frameSteps` per frame. |

`frameSteps(acc, dt, avail, options)` advances by accumulated time, takes extra steps when more than `catchupSlots(options)` = (lead + 1) × turnTicks slots are in hand, and never builds up debt while starved.

## How it works

- Turn n's commands run in its first slot. At the start the host sends turns 0..`lead`, then one turn per beat, so peers normally hold `lead` turns of margin.
- Members send commands to the host at any time with a per-member sequence number; the host puts them in the next turn. Members keep unconfirmed commands and resend them after a migration; the host deduplicates by sequence number.
- Each peer reports finished turns. The host halts while someone lags more than `lagTurns`; the wait list goes to everyone after `waitShowMs`.
- The host's verdicts travel inside turns (`drop`), so every peer applies them at the same point in the command stream, together with the `dropCommands` inserted in that turn.
- When the host goes, the connection layer picks the next host (`@pocketrts/net`: the remaining member with the smallest id). The new host asks everyone for their last turn, fills the gaps, announces the old host's drop, and continues. A peer that only lost its own link to the host is told `stale` by the others and leaves.

## Recovering a dropped player

For a transport that authenticates replacement connections and grants a single host authority, supply `canAdvance()` in every scheduler's config. With `@pocketrts/net` 0.5 use `() => session.canAdvance()` and wire the `returned(id)` hook to `session.confirmReturn(id)`. Keep calling `update()` during elections. A game can supply pure `returnCommands(id)` alongside `dropCommands` to hand control back in the same ordered turn. Keep all verdict commands together within one turn's budget.

A replacement uses a fresh scheduler, the original `members`, and the current `host`. Instead of `ready()`, call `resume(slot)` with the exact number of slots already executed, or `resume()` to request a full snapshot. A running scheduler reports the next slot as `slot`. Drain any worker batches before relying on that number. Keep stepping and reporting checksums normally while `recovering` is true. Input is suppressed until a live checksum agrees, the player is close enough to the host and the host announces the return in a turn.

The optional `snapshot` config has `save()` returning `{ slot, data: Uint8Array }` and `restore(data, slot)` replacing the authoritative world. Both can return promises. The host uses a snapshot on refresh or if the history no longer covers the requested slot. The maximum is `MAX_SNAPSHOT_BYTES` (32 MiB), transferred over the same ordered peer channel in bounded windows. The entire attempt has 60 seconds, including restoration, replay and verification.

Handle `resumeFailed(reason)` by closing the replacement connection. `ResumeFailure` is `unavailable`, `history`, `snapshot`, `desync`, `timeout` or `host-changed`. Discard uncertain state and request a new snapshot after a failed restore or a mismatch. Also handle the normal connection close and self-drop paths. See the [integration guide](https://github.com/baijunjie/pocketrts/blob/main/docs/netplay/integration-guide.md#opting-into-match-recovery).

## Freezes

A page can stop running (blocked main thread, long garbage collection, a hidden tab) long enough for the others to replace or drop it. Such a peer would otherwise carry on alone once it thaws, and the match would split into two that each believe the other left. So a peer that was out of touch for the freeze limit leaves with `frozen` (or `hidden`, when `visibility(true)` was called meanwhile).

- Limit: `silentMs` − `freezeMarginMs`, but never below the host's longest normal gap between broadcasts plus `frozenMs`. 8 s with the defaults.
- Host: leaves when the time since its last broadcast to everyone reaches the limit, while loading or running (also as a new host during migration). It does not leave in `over` or when it is the only member left.
- Member: leaves only while running, when the time since its last `update()` (above `frozenMs`) reaches the limit. A freeze while loading is not judged (the connection layer's timeout is relaxed then and `loadMs` rules), except that a `memberLost` / `hostChanged` report right after such a freeze counts it.
- Checked in `update()`, at the start of `memberLost()` and `hostChanged()`, and on the host at the start of `receive()`, since after a freeze those can run before the first `update()`. A member does not check in `receive()`, so a queued `kicked` still gives its real reason.
- Keep calling `visibility()` so a hidden page reports `hidden`; a game that drives `update()` only from the render loop is still covered on the host, which counts from its last broadcast.
- It guarantees no split only while the connection layer's link timeout in a match is at least `silentMs` and `silentMs` − `freezeMarginMs` is above the floor. A freeze between the limit and `silentMs` ends that peer's match although the others might not have replaced it yet; this is accepted.
- The wire format is unchanged, so peers with and without this behaviour can share a match; only the ones that have it protect themselves.

## Limitations

- Determinism is your job: the scheduler only guarantees that every peer runs the same commands in the same slot. Use checksums to catch divergence; a diverging peer is dropped. To replace its world, start a fresh recovery attempt with a snapshot.
- Recovery requires a surviving host and authenticated replacement links. No new players or spectators can join mid-match.
- The connection layer must provide reliable, ordered delivery per peer pair, detect lost peers (`memberLost`) and choose the same new host on every peer (`hostChanged`).
- With three or more peers, if all others really drop at the same moment, the new host leaves (`isolated`) instead of continuing alone.
- Commands are strings and travel inside JSON; encode binary data with `bytesToText`. A single command larger than `turnBytes` still goes out alone in one turn, and may exceed the transport's limit.
- Keep a copy of the original membership for recovery. The active set changes as members leave and return.

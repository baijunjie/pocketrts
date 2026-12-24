# Adding online play to a new game

How to put a new browser game on the Pocket RTS netplay layer. The working references are [`apps/netplay-demo`](../../apps/netplay-demo) for rooms, channels and host state, where the snippets below come from, and [`apps/lockstep-demo`](../../apps/lockstep-demo) for the lockstep scheduler.

## The three pieces

| Piece | What it is | Where it runs |
|-------|------------|---------------|
| [`apps/signal`](../../apps/signal) (`@pocketrts/signal`, private) | The signaling service. It keeps each game's room list per network, hands out room codes, checks passwords and passes WebRTC handshakes between a joiner and the host. One deployment serves many games, each in its own lobby at `${signalUrl}/${game}`. | Node (development, self-hosting) or Cloudflare Workers |
| [`@pocketrts/net`](../../packages/net) | The client: signaling client, room session over a full mesh of WebRTC data channels, named `channels()` over one session, and `HostState`, a host-authoritative state store that survives a host change. | Browser |
| [`@pocketrts/lockstep`](../../packages/lockstep) (optional) | A deterministic lockstep turn scheduler. Pure logic, no network code: you route its messages over a channel. | Browser |

A game always needs the service and `@pocketrts/net`. It adds `@pocketrts/lockstep` only for a deterministic simulation.

## When to use lockstep

Use `@pocketrts/lockstep` only when **every peer runs the same deterministic simulation and only commands are exchanged**: bit-identical results from the same commands (no `Math.random` without a shared seed, no wall-clock reads, deterministic iteration order, carefully controlled floating point). In return bandwidth stays tiny whatever the size of the world. The price: the match runs at the pace of the slowest device, commands take effect about 0.2 s after they are issued, and a dropped peer needs a resumable match to come back.

For everything else (turn-based games, card games, lobbies, menus, anything where one peer can own the state) use `HostState`: the host holds the whole state, members send requests, the host applies them and broadcasts the result. For a seat-based lobby, `connectLobby` manages synchronization and request receipts on top of host-authoritative state. For a host-authoritative match, pass the playing lobby and your game to [connectSeats](../rts-integration.md#host-authoritative-seats) on each connection. It keeps returning players out of control until the host accepts their rebuilt state.

## Running the simulation in a worker

A lockstep simulation large enough to stall the page can run in a Web Worker with [`@pocketrts/sync`](../../packages/sync), which is not part of the netplay layer and works the same offline. The worker holds the authoritative world and the main thread a read-only replica for rendering, kept in step by delta snapshots. The scheduler stays on the main thread. Its slots become the session's command source, and the worker computes the checksums.

For managed batching and recovery see [Run a batched simulation](../rts-integration.md#run-a-batched-simulation). Use the following Core loop if the game needs to own scheduling. In this example `STEP` and `dt` are seconds.

```ts
const sim = new SimClient({ transport, fallback, opts, schema, replica: () => createWorld(opts), tickTime: STEP,
  commands: queue });
sim.onChecksum = (turn, value) => ls.checksum(turn, value);
await sim.ready;
ls.ready();

game.onFrame = (dt: number) => {
  ls.update();
  const r = frameSteps(acc + dt, STEP, ls.available(), ls.options);
  acc = r.acc;
  for (let k = 0; k < r.steps && !sim.busy; k++) {
    if (!sim.step()) break;
    const n = ls.stepped();
    if (n !== null && ls.isCheckTurn(n)) sim.checkpoint(n);
  }
  sim.flush(false); // every slot runs, paused or not
  render(sim.replica, sim.alpha(acc));
};
```

Flush with `stopOnPause` false in a match (see `docs/product/netplay-overview.md`'s "Lockstep with the simulation in a worker" section). Watch `sim.onFailure`: a simulation that throws mid-match cannot go on, so leave the match; call `sim.destroy()` when this peer's match ends. The session's behaviour is in `docs/product/sync-snapshots-and-session.md`.

## Minimal usage

1. **Config.** Build a `NetConfig` from your bundler's environment ([`src/config.ts`](../../apps/netplay-demo/src/config.ts)):

   ```ts
   export const config: NetConfig = {
     signalUrl: import.meta.env.VITE_SIGNAL_URL || `ws://${location.hostname || 'localhost'}:8787`,
     game: 'demo',
     version: import.meta.env.VITE_BUILD_VERSION || 'dev',
   };
   ```

2. **Lobby.** Keep one `RoomFinder` while the lobby is on screen and render its `stage`, `problem` and `rooms` from `onStatus` and `onRooms` ([`src/main.ts`](../../apps/netplay-demo/src/main.ts)). It connects, tries again by itself and hands the connection to the room you enter. Close it when the page goes away. [Its reference](../../packages/net/README.md#finding-a-room) lists every member.
3. **Create or join.** `finder.create({ name, hostName, max, password })` or `finder.join({ code } | { room }, name, password)`. The session arrives in `entered`, and a refusal in `failed` with a `reason` code. `finder.cancel()` gives the attempt up. Without a room list, call `createRoom(browserRoomDeps(config), …)` or `joinRoom(browserRoomDeps(config), …)` yourself. Both reject with a `JoinError` that carries the same codes.
4. **Channels, synchronously.** Inside `entered`, or right after the promise resolves, before any `await`, open every channel you will use. A message for a channel that is not open yet is dropped.

   ```ts
   const mux = channels(session);
   const state = new HostState<RoomData, RoomRequest>(mux.channel('room'), hooks);
   const chat = mux.channel('chat');
   const lockstepCh = mux.channel('lockstep');
   ```

5. **Room state.** Put everything the room shares (title, seats, teams, ready flags, "the match has started") into one `HostState`. Validate every request in `reduce`, and validate broadcasts in `isState`; `reconcile` aligns the state with the member list after a host change (return `null` from it to skip the new host's broadcast, for example during a match). Keep every hook a pure function: no sending, UI or timers inside, because a new host can compute a transition again; react in `onChange` or in channel callbacks. The host can also change the state by itself with `update(fn)` / `set(state)`. For the managed version, see [the lobby Kit example](../rts-integration.md#kit--one-state-for-the-room-and-match).
   If seats differ from members (computer players, closed seats), report them with `session.setOccupancy(players, capacity)` from `onChange` on the host: the room list shows them and the host refuses joiners with `full` when no place is left. `capacity` may not exceed `session.max` (the `max` given when hosting, known to every member and kept across host changes; anything above throws a `RangeError`), so clamp it if your seat count can be larger. Show a notice on `onRegisterFailed(reason)`: after a host change or a return from a match the room may stay unlisted for a while (for example `rooms`), and the session retries by itself.
6. **Match.** When the room state says the match started, every peer calls `session.enterMatch()` and starts its scheduler on the `lockstep` channel. A game that plays several matches in one session closes that channel when its match ends (`close()`) and opens the name again for the next match. The lockstep README's "Minimal usage" shows that wiring on a `channels()` sub-channel. For a synchronous world, [the match Kit](../rts-integration.md#verified-match-return) handles the frame loop, command queue, membership changes, checksum reports and verified return. The [match lab](../../apps/lockstep-demo/src/lab.ts) supplies a separate world per client over a simulated, ordered network. For a worker, `connectAsyncMatch` drives the scheduler and batches steps through the simulation session.

Run the demos to see it all: [the netplay demo README](../../apps/netplay-demo/README.md#run) (one page with a simulated network, or two live WebRTC clients with a signaling service) and [the lockstep demo README](../../apps/lockstep-demo/README.md#run) (one page, no server).

## Opting into match recovery

Use a service with private match support, net 0.5, lockstep 0.7 and the same game build on every peer. Ordinary `enterMatch()` remains available for games that disconnect signaling during play. In a resumable match each player keeps a signaling socket open. The host renews a lease every four seconds, regardless of simulation speed. This costs additional signaling requests and wakes the Worker. No simulation data goes there.

1. Before starting, keep the original roster, seed, rules and build id. Open the game channel synchronously on every peer. Buffer its messages until the scheduler exists. Call `const ticket = await session.enterResumableMatch()` **instead of** `enterMatch()` on every peer. On failure the session closes. Persist only this player's ticket with the setup needed to rebuild the match, in storage appropriate for a bearer credential. Never put it in a URL, log or public room state. Clear it on deliberate exit or match end.
2. Wire the scheduler to the session. Both the initial session and a replacement use the same hooks. The game supplies the codec, command validation, snapshot provider and a single teardown path that stops the old scheduler, closes the channel and leaves the old session. Handle duplicate close notifications idempotently.

```ts
function schedule(session: RoomSession, ch: Channel, originalIds: number[], game: Game) {
  const ls = new Lockstep({
    self: session.self, host: session.host, members: originalIds,
    now: () => performance.now(), canAdvance: () => session.canAdvance(),
    authorize: (id, data) => game.mayIssue(id, data),
    dropCommands: id => game.takeover(id),
    returnCommands: id => game.giveBack(id),
    mayReturn: id => !game.excluded.has(id),
    snapshot: game.snapshot, // optional
  }, {
    send: (to, msg) => ch.send(to, msg),
    dropHost: () => session.drop(session.host),
    dropped: (id, _reason, gone) => { if (!gone) session.drop(id); }, // gone: any link it has now is a new one
    returned: id => session.confirmReturn(id),
    checked: (id, turn, matches) => game.showComparison(id, turn, matches),
    selfDropped: reason => game.disconnected(reason),
    resumeFailed: reason => game.recoveryFailed(reason),
    status: () => game.renderStatus(),
  });
  ch.onMember = (id, joined) => {
    if (!joined && id !== ls.host) ls.memberLost(id);
  };
  ch.onHost = id => ls.hostChanged(id);
  ch.onMessage = (from, msg) => ls.receive(from, msg as LockstepMsg);
  ch.onClosed = reason => { ls.close(); game.disconnected(reason); };
  return ls;
}
```

The optional `checked` hook reports a comparison for the event log. Only `returned` confirms a return. Apply the actual change of control in the ordered turn. An ordinary drop allows recovery. For a permanent exclusion, keep the same exclusion list on each potential host. The host checks `mayReturn` when recovery begins and again before restoring control. A refusal ends the attempt with `unavailable`.

3. Initially call `ls.ready()` after loading. Keep calling `ls.update()` during elections too. The old host must stop if its lease expires, even when playing alone. A member waits for the service to name the successor. Never elect a local replacement on a timer. A peer that loses signaling closes and needs a fresh connection. If every private socket disappears, the service forgets the match.
4. On involuntary disconnection, stop issuing commands, preserve the world if possible and record its **next slot**. `ls.slot` counts slots already taken. With a worker, flush and await all outstanding steps first or take the slot from the worker itself. Preserve paused steps as well. Discard unsent input and any queued messages from the old session. If state is uncertain, request a full snapshot.

```ts
const replacement = await resumeMatch(browserRoomDeps(config), ticket, abort.signal);
const ch = channels(replacement).channel('lockstep');
const ls = schedule(replacement, ch, originalIds, game);
ls.resume(retainedSlot); // undefined on refresh, instead of ready()
```

5. Continue normal steps, including asynchronous checkpoints, while `ls.recovering`. Block local input until the host has checked a live checksum and the ordered return arrives. The system commands in the turn transfer control in simulation time. The `returned` notification is for membership, so never change simulation state directly in it. A reconnected transport alone does not authorize commands or host succession. Keep the combined system commands small enough to fit a single turn including JSON overhead.
6. On `ResumeError`, stop for `expired`, `version`, `game` or `cancelled`. A previous socket may briefly occupy the seat (`duplicate`), or an election may be in progress (`unavailable`). Retry transient failures with bounded backoff and fresh dependencies. A permanent direct-link failure may require TURN. On `resumeFailed`, tear down the attempt. After `history` or `desync` try an explicit snapshot if supported. Discard a partially restored world before retrying. Abort any pending operations from an older attempt before starting a new one.

### Retry across sessions

For a single local recovery lifecycle, [wire `MatchRecovery`](../rts-integration.md#coordinate-match-recovery)
from net 0.11.0 around step 4. It owns retry timing, cancellation and disposal of
late connections. Keep the same ticket across attempts. Recreate the channels
for each session and retire the old callbacks. The application still owns the
worker state, the roster and the decision to allow a return in step 5. Use
`finish()` for a session that will continue in the room and `cancel()` for exit.

### Full simulation snapshots

Implement `snapshot.save()` on every possible host. Return `{ slot, data: Uint8Array }` from the same simulation boundary, synchronously or via a promise. Capture the bytes before handing control back to the simulation. Implement `snapshot.restore(data, slot)` so it resolves only when the world can execute that exact next slot. Check the build, schema, match identity, lengths and allocation limits before loading untrusted bytes, including a bound on decompressed size. The transfer accepts 1 byte through 32 MiB and has a 60-second deadline. Keep enough turns for capture, transmission and restore. A slow transfer can outlive the history window.

Save the authoritative world including randomness, timers, order queues, AI state and every future-affecting cache. The rendering replica from `@pocketrts/sync` can omit these. With grid 0.15, include `FlowFields.save()` and `exportMarchMemory(march)` alongside ordinary march data. Restore the original layers and options, call `fields.restore(snapshot)`, rebind live field references by key from `fields.fields`, and call `restoreMarchMemory` on each restored march. Preserve typed arrays, non-finite values and shared references where they affect simulation. A plain JSON round trip loses these.

## Configuration and versions

- `NetConfig` is `{ signalUrl, game, version, iceServers?, getSignalTicket? }`. The packages read no environment variables; your game passes the values.
- `signalUrl` is the service's **base** address; the client appends `/${game}`. A trailing slash is fine.
- `game` must be lowercase letters, digits and hyphens (1–32 characters, not starting with a hyphen) **and** registered on the service.
- `version` must be identical on every peer that may share a room. The service lists rooms of other versions but refuses joins, and the host checks again. For lockstep games the version must change whenever the simulation code can change. Do what the demo does: in a production build, define `VITE_BUILD_VERSION` as a hash of the sources that end up in the bundle plus the lockfile, by POSIX relative path, skipping dot files; let an explicit `VITE_BUILD_VERSION` win; use a fixed `dev` in the dev server. See [`apps/netplay-demo/vite.config.ts`](../../apps/netplay-demo/vite.config.ts). In this monorepo, hash the netplay package sources too, because they are bundled from source.
- In this monorepo, Vite must resolve workspace packages from source: `resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] }`. Games that install the packages from npm need nothing special.

## Reason codes and text

The packages contain no user-facing text. Every failure is a string code, and the game keeps a table of its own words, typed as `Record<Code, string>` so the compiler reports a missing entry ([`src/text.ts`](../../apps/netplay-demo/src/text.ts)):

| Type | Where it comes from |
|------|---------------------|
| `JoinReason` | `JoinError.reason` from `createRoom` / `joinRoom`. `JoinError.member` names the unreachable member for `link`. |
| `SignalReason` | `RefusedError.reason` from `SignalClient.host()` / `join()` (a subset of `JoinReason`). |
| `CloseReason` | `RoomSession.onClosed` / `Channel.onClosed`: `left` (you called `leave()`) or `link` (you lost the room). |
| `ResumeReason` | `ResumeError.reason` when starting or rejoining a private match. |
| `ResumeFailure` | Lockstep `resumeFailed(reason)` during recovery. |
| `DropReason`, `SelfDropReason` | Lockstep `dropped(id, reason, gone)` and `selfDropped(reason)`. |

The meaning of every code is in `docs/product/netplay-rooms.md` ("Reason codes") and `docs/product/netplay-lockstep.md` ("Reason codes"). Three cases surprise people:

- A **game the service does not serve** fails as `game` and stops reconnecting. A malformed id fails locally. For an unregistered id the Worker ticket endpoint returns HTTP 404, or the Node service closes the connection with 4003. A lobby that only watches the room list can check `SignalClient.gameRefused` or listen to `onGameRefused`.
- `limits` means the room size passed to `createRoom` is outside the game's registered limits. Read them from `SignalClient.limits` (told by the service after connecting) rather than hard-coding them.
- `link` means two devices could not connect directly (NAT type, client isolation on the router). There is no relay to fall back on.

Lockstep's `frozen` (`selfDropped`) means this page was stuck (a long blocking task, a long garbage collection, a busy device) for so long that the others may already have replaced or dropped it, so it left rather than play on alone next to them; show something like "the page was stuck too long". It relies on the connection layer's link timeout in a match being at least `silentMs`, which holds for `@pocketrts/net` with the default options; keep that in mind before shortening `silentMs` or lengthening the link timeout with `setLinkTimeout` outside loading.

## Registering the game and deploying

1. Pick a game id. Add it to the Node service while developing: `SIGNAL_GAMES='{"demo":{},"my-game":{"maxPlayers":4}}' pnpm --filter @pocketrts/signal dev` (or `--games <file>`). Per-game limits are `maxPlayers`, `minPlayers` and `roomsPerNet`.
2. For production, add the id, allowed page origin and limits to the [Worker registry](../../apps/signal/.env). Push the change to the production branch through the deployment workflow in the [signaling service README](../../apps/signal/README.md).
3. Build the game with `VITE_SIGNAL_URL` set to the shared service's base address, without the game id (the current address is in `docs/product/netplay-signaling.md`'s "Deployed service" section). For a ticket-protected service, import `turnstileSignalTicket` from `@pocketrts/net` and set `getSignalTicket: turnstileSignalTicket(siteKey)` on the `NetConfig` shared by the game's signaling clients. Provide the public site key in the production build and register the game's HTTPS origin in the Worker.
4. Check with two real devices on the same network: host, see the room in the list, join by code, exchange a message.

Removing a game from the registry makes its clients fail with `game` and stop reconnecting.

## Design choices

- **Signaling without a game relay.** The service never carries game data. Each game uses one hibernating Durable Object. Plain heartbeats are answered without waking it. Resumable matches also use lease and seat messages.
- **STUN only, no TURN.** Devices behind symmetric NAT, some mobile networks and some corporate networks cannot link. A game that runs its own TURN server can pass it in `NetConfig.iceServers`.
- **Full mesh.** Every member links to every other member (28 links for 8 players), so rooms stay small and any member can become host.
- **Different versions never share a room.** This is what makes lockstep safe and saves every game from protocol negotiation.
- **Same network = same public address.** The room list shows only rooms whose host has the caller's public IPv4 address or IPv6 /64. Other rooms are reached by code.

## Trust model and known limits

Read `docs/product/netplay-overview.md` ("Trust model", "Known limits") before designing the game's online rules. In short:

- Members trust each other: validate every message (`reduce`, `isState`, lockstep `authorize`, your own handlers). The host's word wins.
- A room is protected only by knowing its code or id and the optional password, and every member can read the password.
- Only original members can reconnect in a resumable match. Some networks cannot connect at all.
- The room code changes whenever the room is registered again, and only the host knows it.

The exact behaviour of the service, the room session, `HostState` and the scheduler, with every default and limit, is in `docs/product/netplay-signaling.md`, `docs/product/netplay-rooms.md` and `docs/product/netplay-lockstep.md`.

## Publishing the packages

Games outside this repository install `@pocketrts/net`, `@pocketrts/lockstep` and, for a simulation in a worker, `@pocketrts/sync` from npm. The owner publishes new versions by hand following [publishing.md](../publishing.md).

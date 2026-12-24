# @pocketrts/net

Peer-to-peer rooms for small browser games. Players find each other through a tiny signaling service, then every member links directly to every other member over WebRTC data channels (full mesh). Room messages and game data never pass through a server.

On top of the room session the package offers named channels, so several parts of a game can share one session, and `HostState`, a host-authoritative state store that keeps working when the host leaves.

It contains no game rules and no user-facing text: failures are string codes your game turns into words.

- ES modules, TypeScript types included, no runtime dependencies.
- Runs in browsers. The transports are injected, so tests and other runtimes can provide their own.
- Needs a signaling service that speaks `@pocketrts/net/protocol`. `apps/signal` in the [pocketrts repository](https://github.com/baijunjie/pocketrts) is the reference service, with Node and Cloudflare Workers entries.

See [Coordinate match recovery](../../docs/rts-integration.md#coordinate-match-recovery) for an integration example.

## Install

```sh
npm install @pocketrts/net
```

## Minimal usage

```ts
import { browserRoomDeps, channels, createRoom, joinRoom, HostState, JoinError, type NetConfig } from '@pocketrts/net';

const config: NetConfig = {
  signalUrl: 'wss://signal.example.com',
  game: 'my-game',            // registered on the signaling service
  version: BUILD_VERSION,     // only identical versions share a room
};

// Host a room, or join one by its 6-character code
const session = await createRoom(browserRoomDeps(config), { name: 'Friday night', hostName: 'Ada', max: 4 });
// const session = await joinRoom(browserRoomDeps(config), { code: 'K7Q2MX' }, 'Grace');
console.log(session.code); // share this with friends

// Open every channel right away, before awaiting anything else
const mux = channels(session);
const chat = mux.channel('chat');
chat.onMessage = (from, text) => console.log(session.members.get(from)?.name, text);
chat.send('all', 'hello');

// Host-authoritative lobby state
type Lobby = { ready: Record<number, boolean> };
type Req = { ready: boolean };
const lobby = new HostState<Lobby, Req>(mux.channel('lobby'), {
  initial: () => ({ ready: {} }),
  reduce: (s, from, r) => (typeof r?.ready === 'boolean' ? { ready: { ...s.ready, [from]: r.ready } } : null),
  memberLeft: (s, id) => { const { [id]: _, ...ready } = s.ready; return { ready }; },
  reconcile: (s, members) => ({ ready: Object.fromEntries(Object.entries(s.ready).filter(([id]) => members.has(Number(id)))) }),
  isState: (v): v is Lobby => typeof v === 'object' && v !== null && typeof (v as Lobby).ready === 'object',
});
lobby.onChange = s => render(s);
lobby.request({ ready: true });
```

Errors from `createRoom` and `joinRoom` are `JoinError`s; map `reason` to your own text:

```ts
try {
  await joinRoom(browserRoomDeps(config), { code }, name);
} catch (e) {
  if (e instanceof JoinError) showError(t(`join.${e.reason}`, { member: e.member }));
}
```

For an online lobby with a room list, use a `RoomFinder` instead. It keeps the list, runs one attempt at a time to create or join a room, and closes whatever a cancelled or failed attempt leaves behind:

```ts
const finder = new RoomFinder({
  config,
  socket: webSocketFactory,
  links: rtcLinkFactory(config.iceServers),
  entered: session => openRoom(session), // yours from here on: open every channel right away
  failed: ({ reason, member }) => showError(t(`join.${reason}`, { member })),
});
finder.onRooms = () => renderRooms(finder.rooms); // RoomInfo[]
finder.onStatus = () => renderStatus(finder.stage, finder.problem, finder.pending);

finder.join({ room: info.room }, 'Grace'); // or { code }, with a password as the third argument
finder.create({ name: 'Friday night', hostName: 'Ada', max: 4 });
finder.cancel(); // the attempt; the list stays
finder.close();  // when the page goes away. Harmless once a room was entered
```

## Interface

### Configuration

| Name | Purpose |
|------|---------|
| `NetConfig` | Provides the signaling URL, game, build version, optional ICE servers and optional `getSignalTicket` callback. The package reads no environment variables. |
| `signalEndpoint(config)` | The lobby address `${signalUrl}/${game}`. A trailing slash on `signalUrl` is tolerated. |
| `turnstileSignalTicket` | Creates a browser ticket provider for `NetConfig.getSignalTicket`. |

For a ticket-protected signaling service, set `NetConfig.getSignalTicket` to `turnstileSignalTicket(siteKey)`,
using the public Turnstile site key. Pass a mount callback to place the widget in your UI, and pass a
third argument to choose `'dark'`, `'light'`, or `'auto'` (the default).

```ts
import { turnstileSignalTicket } from '@pocketrts/net';

const getSignalTicket = turnstileSignalTicket(siteKey, () => verificationContainer, 'dark');
```

The widget reads the page's `<html lang>` each time it renders and uses Turnstile's automatic
language selection when the attribute is empty or absent.

### Room session

| Name | Purpose |
|------|---------|
| `createRoom(deps, opts)` | Register a room and become member 0 and host. `opts` is `HostOptions` `{ name, hostName, max, password? }`. |
| `joinRoom(deps, target, name, password?, abort?)` | Join by `{ code }` or `{ room }`. Resolves once linked to every member. Aborting the optional `AbortSignal` before that rejects with `cancelled` and closes `deps.signal` and every link of the attempt. |
| `RoomDeps` | `{ signal: SignalClient, links: LinkFactory, version }`. The session owns `signal` and closes it when the room is left or an ordinary match starts. A resumable match retains the client until it ends. It sets the client's callbacks it uses; `onGameRefused` only once `createRoom` has registered the room or `joinRoom` has joined, so a lobby's own handler stays while either can still fail. |
| `browserRoomDeps(config)` | `RoomDeps` for browsers: a new `SignalClient` over WebSocket, WebRTC links with `config.iceServers`, `config.version`. |
| `RoomSession` | `self`, `host`, `members` (id → `{ name, rtt }`, ordered by id), `code` (`null` while the room has none), `max` (the room's member limit from `HostOptions.max`, the same on every member and after host changes); `send(to, msg)`; callbacks `onMessage`, `onMember`, `onHost`, `onClosed`, `onCode(code: string \| null)`, `onRegisterFailed`; `enterMatch()`, `backToRoom(signal)`, `setOccupancy(players, capacity)`, `drop(id)`, `setLinkTimeout(ms)`, `leave()`. |
| `RoomSession.onMessage` | Deliver peer messages in link order. A link can hold up to 64 incoming application messages that arrive before the host's admission notice on another link. |
| `RoomSession.onMember`, `RoomSession.send` | The host's admission notice counts the new member in elections immediately, even before the local link opens. Until `onopen`, the link queues up to 64 outgoing messages in order. Overflow in either direction counts as failure of that link alone. |
| `JoinError` | `reason: JoinReason`; `member` names the unreachable member for `link`. |
| `MAX_MSG_BYTES`, `HANDSHAKE_MS`, `JOIN_MS`, `PING_MS`, `PING_MISSES`, `PLAY_PING_MISSES`, `REGISTER_RETRY_MS` | Session limits and timings. |

Behaviour worth knowing:

- Member ids grow in join order and are never reused. In ordinary rooms and matches, the remaining member with the smallest id becomes host when the host leaves. Resumable matches use a service lease.
- In the room phase the host rules the member list. When a link between two members breaks, the host removes the one that joined later. A member that can reach nobody leaves with `onClosed('link')`.
- In the room phase a member whose link to the successor is already down does not leave at once, and does not change `host` either. It asks the members it can reach, and removes the successor and elects again when one of them answers that it is gone or when every reachable member lost it too. It leaves with `onClosed('link')` when it has no open link left, when the successor turns out to be alive and rules it out, or after about 30 s without an answer. During the wait `session.host` still names the departed host (already removed from `members`) until `onHost` fires. Under a genuine network partition the cut-off members can continue as a second room with their own host.
- `enterMatch()` marks the room as playing and disconnects everybody from the signaling service; existing links stay. In a match a broken link between members removes nobody: your game decides (for example with `@pocketrts/lockstep`) and calls `drop(id)`.
- Heartbeat after a match: `enterMatch()` marks every peer as in the match, and a peer that calls `backToRoom()` tells the others with an in-room message. Until that message arrives a peer's link is judged by the match limit (`PLAY_PING_MISSES`), even when this session is already back in the room, so members who go back first do not judge a host still on its results screen gone after 5 s; a host that really vanished in the match is replaced after about 10 s. Peers on 0.2.0 or earlier never send the message, so a 0.3.0 peer judges them by the match limit for the rest of that room phase. A member that joins the room while another member is still in the match judges that member by the room limit.
- `backToRoom(signal)` returns to the room phase with a new signaling client. The host registers the room again: the old code is void at once, so `code` becomes `null` (`onCode(null)`) until the new code arrives with `onCode(code)`.
- When registering again fails (after a host change, after `backToRoom`, or when the signaling client registers the room by itself after reconnecting), the host gets `onRegisterFailed(reason)`, for example `rooms` when the network already has as many rooms as the game allows. The room stays unlisted with `code === null` (`onCode(null)` has fired, before `onRegisterFailed`) while the session keeps working, and registration is retried every `REGISTER_RETRY_MS` (5 s) while this peer stays host in the room phase (not after `game`, `limits` or `text`, which cannot clear up). The host also gets `onRegisterFailed('game')`, once, when the service closes its signaling connection with `CLOSE.game` in the room phase, and `code` becomes `null` (`onCode(null)` fires first). The event fires on the first failure and again only if the reason changes; `onCode(code)` fires once a retry succeeds. Retrying stops on `enterMatch()`, `leave()` and when the session closes.
- `setOccupancy(players, capacity)` tells the room list how many places are taken and offered. The list shows `capacity` as the maximum, and the room counts as full when `players >= capacity`: the service refuses joins with `full`, and so does the host's own join check, so a joiner never gets in only to find no place. Without it the member count is reported against `max`; read `RoomSession.max` to clamp `capacity` to it. Both values must be integers with `1 <= players <= capacity <= max`; anything else throws a `RangeError` and nothing is sent: the signaling client and the service silently drop such values, so the list would keep showing the old numbers.

### Finding a room

`RoomFinder` (`src/roomFinder.ts`) owns everything between opening an online lobby and holding a `RoomSession`. It has no DOM and takes its transports as options. Your game keeps which rooms may be joined, asking for a password, every word on screen, and where the verification widget goes.

| Member | Meaning |
|--------|---------|
| `new RoomFinder(options)` | Connects at once. `RoomFinderOptions`: `config`, `socket`, `links`, `entered(session, request)`, `failed(failure)`, `connectMs?` (10 s). |
| `stage` | `verifying` (waiting for `getSignalTicket`), `connecting`, `online`, `offline` or `closed`. |
| `problem` | Why the latest connection failed: `verification`, `unreachable`, `disconnected` or `game`. Kept during automatic tries. |
| `rooms`, `listed`, `limits` | The latest list, whether the current connection has delivered one, and the game's limits once known. |
| `pending` | The attempt under way (`RoomRequest`), or `null`. |
| `create(room)`, `join(target, name, password?)` | Start an attempt. `false`, with no effect, while another is pending or after the finder closed. |
| `cancel()` | Give the attempt up without a `failed` call. `false` when there is none. |
| `retry()` | Connect now instead of waiting for the next automatic try. Only while `offline` with nothing pending. |
| `close()` | Give everything up. After `entered` it does nothing. |
| `onStatus`, `onRooms` | `stage`, `problem`, `pending`, `listed` or `limits` changed; the list changed. |

- One connection serves the list and the attempt, so a protected service verifies the player once for both. On `entered` the session takes that connection over, and the finder becomes `closed` without an `onStatus`.
- An attempt made before the connection is up waits for it, and fails with the connection's `problem` when that fails. Made while `offline`, it connects at once.
- Verification does not count toward `connectMs`, which starts when the socket is opened. A ticket still missing after 90 seconds counts as `verification`, and the finder asks for a new one on its next try.
- After a refusal such as `full` or `password`, the next attempt reuses the connection. After a cancelled attempt that was already sent, or one that failed halfway (`timeout`, `link`, `host-left` and the like), the finder opens a new one, because a late answer on the old one could be taken for the next attempt's. A protected service then verifies again.
- A room that is still reached after `cancel()` or `close()` is left at once and never reported.
- `EntryFailure` carries the `request`, so a game can ask for a password on `password` and join the same target again.

### Resumable matches

With a compatible signaling service, call `await session.enterResumableMatch()` on every peer instead of `enterMatch()`. Open channels before awaiting. The room leaves the public list and each member gets a private `ResumeTicket` with its original `self`. Store that JSON value securely with the original match setup. A failed start closes the session. The private roster is limited to 12 members or the room maximum, whichever is smaller.

On involuntary disconnect, stop the old scheduler and leave the old session. Call `await resumeMatch(browserRoomDeps(config), ticket, abortSignal?)` for a new session with the original member id and fresh links to every member. Open new channels immediately. Failure closes the supplied signaling client. `ResumeError.reason` is one of `expired`, `duplicate`, `version`, `unavailable`, `link`, `timeout`, `game` or `cancelled`. A previous connection can briefly hold the seat. Do not run two attempts at once.

Use `session.canAdvance()` to gate simulation progress and `session.confirmReturn(id)` after the host verifies the returning player's state. With `@pocketrts/lockstep`, wire these to `canAdvance` and `returned` respectively. Keep driving updates during elections. A reconnected link does not by itself demonstrate that a simulation is current. See the [integration guide](https://github.com/baijunjie/pocketrts/blob/main/docs/netplay/integration-guide.md#opting-into-match-recovery).

Every member needs its signaling socket for the duration of a resumable match. The host renews a 12-second lease every four seconds and stops after ten seconds without a fresh grant. Only the service can grant the next term. Losing signaling closes that peer's session with `link`. The last socket closing erases the match. The service handles credentials, elections and handshakes. Game traffic, including snapshots, stays on direct links.

| Export | Role |
|--------|------|
| [`MatchRecovery`](src/recovery.ts) | Coordinate reconnect attempts, retained or snapshot recovery and cancellation for the local peer until the game reports an ordered return. |

### Channels

| Name | Purpose |
|------|---------|
| `channels(session)` | The session's multiplexer (one per session; calling it again returns the same one). It takes over the session callbacks. |
| `Channels.channel(name)` | Open a named `Channel`. A name can be open once at a time; opening an open name throws. |
| `Channel` | `send(to, msg)`, `close()`, `closed`, `onMessage`, and its own copy of every session event: `onMember`, `onHost`, `onClosed`, `onCode(code: string \| null)`, `onRegisterFailed`. |

Messages travel as `{ c: name, m: msg }`. A message for a channel this peer has not opened is dropped, so open all channels synchronously right after the session is created. Session events reach open channels in the order they were opened.

`close()` ends one channel without touching the session: it gets no more messages or events, its `send` does nothing, and the name can be opened again, which gives a new `Channel`. Use it to run one channel per match in a session that plays several matches: close the `'lockstep'` channel when this peer's match ends, and open it again when the next match starts (all peers have left the previous match by then, because a match starts from the room phase). Messages for the name that arrive while it is closed are dropped.

### Host-authoritative state

| Name | Purpose |
|------|---------|
| `new HostState<S, R>(channel, hooks)` | Takes over the channel's callbacks. Give it a channel of its own, and keep it for the whole session (see below). |
| `HostStateHooks` | `initial()`, `reduce(state, from, req) => S \| null`, optional `memberJoined(state, id)`, `memberLeft(state, id)`, `reconcile(state, members) => S \| null`, and `isState(value)`. Every hook must be a pure function without side effects. |
| `HostState.state` | The current state, or `null` on a member until the first broadcast. |
| `HostState.request(req)` | The host applies the request at once. A member sends it to the host and sees the result when the broadcast returns. |
| `HostState.set(state)`, `HostState.update(fn)` | Host only (throw on a member): change the state directly and broadcast it whole. `update` passes the current state to `fn`, which returns the new state, the same state or `null` for no change. |
| `HostState.resync()` | Host: reconcile with the current members and broadcast. Member: ask for a fresh copy. |
| `HostState.onChange` | The state changed. |
| `MAX_PENDING_REQUESTS` | Requests a member keeps while waiting for the host (64). Beyond that the oldest is dropped. |

The host holds the whole state, applies requests with `reduce`, and broadcasts the whole new state. Members accept a state only from the peer they consider host, and only if `isState` passes. `reduce` must not mutate the state, and must validate requests because they come from other peers. Return the same object for "no change" and `null` to reject. The host can also change the state by itself with `set` / `update` (for example from a timer, or to store the new room code from `onCode`); that is broadcast the same way.

**Hooks must be pure.** `initial`, `reduce`, `memberJoined`, `memberLeft` and `reconcile` must compute a state from their arguments and do nothing else: no sending, no UI, no timers, no mutation. They run only on whoever is host at the time, and after a host change the new host computes transitions again from the last state it received, so a side effect could happen twice or not at all. React to changes in `onChange`, or in the channel callbacks (for example kick a member that got no seat from `onMember` on another channel).

When the host changes, the new host adopts the last state it received (or `initial()` if it has none). It runs `reconcile` with the current members and broadcasts the result. If `reconcile` returns `null`, the new host keeps the adopted state as it is and does not broadcast it (use this while a match runs and the room state should stay quiet); members that ask for a copy still get one, and the next change or `resync()` broadcasts as usual. On `resync()` and at creation, `null` from `reconcile` means "no change" and the state is broadcast anyway. The other members ask the new host for a copy once they see the change themselves. Each request is applied at most once, and requests survive a host change:

- A member numbers its requests. The host broadcasts the last number it handled for each member with the state, and those numbers move to the next host with it.
- A member keeps a request until a broadcast shows it was handled, or until the host acknowledges a rejection.
- After a host change, a member holds new requests until the new host's first broadcast. It then sends every request still unhandled, in order, and the new host skips numbers it has already handled.
- A member that becomes host applies its own unhandled requests on top of the adopted state.

Keep the state well below `MAX_MSG_BYTES`: it travels whole in one message.

**Each member's `HostState` lives as long as the room session.** Create it once, right after the session, and do not replace it midway: request numbers and the host's record of what it handled live only in the instance, so a new instance would reuse numbers the host has already handled (and its requests would be skipped as duplicates) or lose requests still waiting. To start over, call `resync()`, or `set()` / `update()` on the host.

### Lobby and match control (`@pocketrts/net/lobby`)

- **Core** — `@pocketrts/net/lobby/core` and `@pocketrts/net/lobby` expose the same seat, spectator and readiness rules, channel store and match hooks for games that coordinate session phases themselves.
- **Kit** — `@pocketrts/net/lobby/kit` queues edits, binds requests to the current host and setup revision, reports outcomes and can coordinate match entry and each peer's return to the room.

| Name | Purpose |
| --- | --- |
| `Lobby`, `LobbySeat`, `LobbyRequest` | Describe the roster, game-defined seat data, room settings and requests to the host. |
| `LobbyRules`, `isLobby` | Define validation and readiness policies and check a setup against the room rules. |
| `createLobby`, `reconcileLobby`, `seatOf` | Set up the room, reconcile its roster with membership changes and locate a member's seat. |
| `startBlocker`, `StartBlocker` | Check readiness and game-specific conditions for starting a match. |
| `reduceLobby` | Enforce permissions on changes to seats, AI players, alliances, colors, settings, readiness and the transition from room to match to results and back. |
| `lobbyStore` | Connect the lobby to a channel through `HostState`. |
| `matchHooks` | Authorize seat commands, encode pauses, takeovers and handbacks for the turn scheduler, and confirm verified returns. |
| `applyControl`, `ControlEvent`, `MatchControl` | Apply ordered pause and seat delegation events to the simulation with a game-supplied controller. |
| [`ChatGate`](src/matchControl.ts) | Filter chat by mute state, length, sending rate and optional per-sender sequence numbers. |
| [`ChatGate.restartSequence`](src/matchControl.ts) | Restart the sequence for one sender on a replacement channel while preserving chat limits and mute state. |
| `connectLobby`, `LobbyLifecycle` (Kit) | Synchronize the lobby, filter eligible members and optionally manage match entry and return to the room. |
| `LobbyAction`, `LobbyEdit` (Kit) | Describe a request or build an edit from the latest confirmed state when its turn comes. |
| `LobbyReceipt`, `onReceipt` (Kit) | Report acceptance or rejection for each local request. |
| `pending`, `awaitingHost`, `canEdit`, `onStatus` (Kit) | Track outstanding edits and when the lobby is ready for input. |
| `connectSeats` (Kit) | Host-authoritative match state with stand-ins and verified returns. See [Covering and returning seats](#covering-and-returning-seats). |
| `started`, `backToRoom`, `waitingForRoom`, `waitingForSpectators` (Kit) | Keep the local match setup until this peer returns and track whether the host and spectators have returned. |

#### Editing a room

Keep one connection on a dedicated channel throughout the session. Use the same Kit and return mode on every peer. Read `state` initially and on each `onChange`. Until the first valid broadcast it can be null. `onStatus` also reports local changes that need no broadcast, such as a rejection clearing the last pending edit.

```ts
import { channels } from '@pocketrts/net';
import { seatOf } from '@pocketrts/net/lobby/core';
import { connectLobby } from '@pocketrts/net/lobby/kit';

const lobby = connectLobby(channels(session).channel('roster'), rules, {
  eligible: id => !departing.has(id),
  match: {
    return: 'individual',
    resumable: true,
    enter(setup, ticket) {
      openTurns(setup); // synchronous, before the first turn can arrive
      ticket?.then(saveTicket, handleSessionFailure);
    },
  },
});
lobby.onChange = lobby.onStatus = render;
lobby.onReceipt = result => {
  if (result.status === 'rejected') restoreConfirmedControls(lobby.state, result.reason);
};

function changeTeam(patch: { color?: number; alliance?: number }) {
  return lobby.request((state, self) => {
    const index = seatOf(state, self), seat = state.seats[index];
    if (seat?.kind !== 'human') return null;
    return { type: 'team', index, color: seat.color, alliance: seat.alliance, ...patch };
  });
}

function confirmSetup() {
  if (lobby.canEdit && !lobby.pending) lobby.request({ type: 'ready', ready: true });
}
```

- A literal action supplies complete values. For partial changes, pass a pure builder as above. It runs once at dispatch against the latest confirmed roster, after the previous edit succeeds or fails. Only one request travels at a time. A rejected edit leaves `state` authoritative even if a native control already displays the proposed value.
- `request` returns a local id. Install `onReceipt` first because a result can be synchronous. Results carry `id` and `status` (`accepted` or `rejected`). A rejection adds `reason`. The host reports `denied` for failed validation, stale revisions and permissions. `invalid` covers a skipped or failed builder or a failed send to the host. Immediate builder and send errors also propagate to the caller.
- `busy` rejects a new request at 64 outstanding, or a ready or phase action behind any pending request. Only literal actions can confirm readiness or change phase. Send ready from a fresh user action. The host checks both authority and revision. A host change cancels pending requests with `host-changed`, even if the old host may have applied one. Re-read the new roster. During `awaitingHost`, requests fail with `syncing`. Edits outside an editable room fail with `phase`. Closing the connection cancels outstanding work with `closed`.
- The host enforces `rules.allowSpectate` (default true). Setting it to false still permits temporary spectators when the room fills. The game decides whether to keep them. To remove a member, update the eligibility policy on every peer that could take over and call `resync()` on the host. Ineligible members cannot act, receive seats or be included in a new match while their links remain open. The game delivers removal notices, handles chat and closes the connection. The Kit leaves session membership and elections intact.

#### Returning and reconnecting

Without `match` the caller manages transport phases. The default managed mode uses `match.signal()` to follow the host back automatically. With `return: 'individual'`, the host can request `finish` when the outcome is known. Each peer keeps its own `started` setup and match channels through results, even when the shared roster is already in the room. Close your turn channel and call `backToRoom(freshSignal)` when dismissing the match. A false return leaves the signal with the caller, including when a host transition is denied. Keep the local match available for retry in that case.

An early returner cannot edit while `waitingForRoom`. If elected it finishes the previous match and returns the roster to the room, preserving any setup already confirmed for the next match. Players must ready up again. Spectators automatically acknowledge each room revision once they are back. The host waits for these acknowledgements (`waitingForSpectators`) before starting.

On a fresh recovery session pass the original playing setup as `resume` and open the recovery channel yourself. The Kit skips `enter` for that match. The frozen roster survives disconnects. Room eligibility does not authorize match recovery. With a compatible lockstep scheduler, supply `mayReturn` separately to check game policy at recovery and again before handback. Only a verified, ordered return should invoke `matchHooks(...).returned` and hence `session.confirmReturn`. Apply the handback command in simulation order.

Run `node packages/net/examples/divisions.mjs` after building the package for a two-peer Normandy lobby. To exercise verified, divergent and revoked returns, copy `packages/net/examples/verified-return.mjs` to a consumer with this package and `@pocketrts/lockstep` 0.4 and run `node --test verified-return.mjs`.

#### Covering and returning seats

`connectSeats` is for games where the host owns the match state and broadcasts it. Use `@pocketrts/lockstep` instead if every peer simulates. Start with `resumable: true`, and open one dedicated channel synchronously in `enter`, and again on every session from `resumeMatch`, always with the original playing setup.

```ts
import { connectSeats } from '@pocketrts/net/lobby/kit';

const seats = connectSeats<Board, Move>(channels(session).channel('seats'), setup, {
  initial, isData,
  reduce: (board, member, move) => play(board, member, move), // null refuses
  apply: board => view.load(board),                          // rebuild the local game
  checksum: () => view.checksum(),                           // digest of the rebuilt game
}, { mayReturn: member => !banned.has(member) });

seats.onChange = render;
seats.onEvent = event => log(event);
seats.request(move);                                         // false without control of the seat
// Host, on its own clock: play for the members in `away`
seats.update((board, away) => standIns(board, away));
```

- A member that disconnects is listed in `state.away`. Connected again, `status(member)` is `verifying`: the peer rebuilds the game from the current state and sends its checksum, and the host compares it with its own for the same revision. Only a match removes it from `away` and calls `session.confirmReturn`. Until then the host refuses its actions.
- `refused` reports why a return failed: `mismatch`, `denied` (by `mayReturn`) or `unavailable` (the host has no authority). The stand-in keeps the seat. Call `retry()` to fetch the state and try again. A claim that merely arrives late is repeated automatically.
- During an election nobody can act and `update` returns false. The next host adopts the last state it received, lists everyone it cannot reach as `away`, and holds its own seat.
- The checksum catches a peer that rebuilt a different game, such as a faulty or outdated one. It is not protection against a cheater, who can send any number.
- `dispose()` closes the channel. The session stays open.

### Signaling client

The signaling client lives in `src/signalClient.ts`. The browser ticket provider in `src/turnstile.ts` handles the Turnstile challenge and exchanges its response with the signaling service.

| Name | Purpose |
|------|---------|
| `SignalClient(config, { socket, reconnect? })` | Connection to the game's lobby, with reconnects (1 s doubling to 10 s) and heartbeat. `watch()` / `unwatch()` with `onRooms` and `rooms`; `onStatus`, `connected`, `ready()`; `onRehostRefused` when its own re-registration after a reconnect is refused, and `rehostPending` while that re-registration awaits its answer; the game's `limits` and `onLimits`; `gameRefused` and `onGameRefused` when the service does not serve the game. `join()`, `update()` and `signal()` are used by the room session. |
| `SignalClient.host(opts, retryOnDisconnect?)` | Register a room. By default a disconnected or timed-out request is remembered for the next connection. `createRoom` disables this retry for the initial registration. |
| `RefusedError` | `reason: SignalReason`, from `host()` or `join()`. |
| `SignalClient.onTicketError` | Reports verification failure before opening a socket. |
| `REQUEST_MS` | Base time limit for a host or join request. |

### Transports

Transport interfaces live in `src/transport.ts`. Browser WebSocket and WebRTC implementations live in `src/browser.ts`.

| Name | Purpose |
|------|---------|
| `SocketLike`, `SocketFactory`, `Link`, `LinkFactory` | The injected transports: a text WebSocket subset, and a reliable ordered link with handshake data passed through `onsignal` / `signal()`. |
| `webSocketFactory`, `rtcLinkFactory(iceServers?)` | Browser implementations. Each link is one negotiated, ordered data channel. `close()` on a browser link first lets the channel's send buffer drain (at most 1 s), so a message sent just before closing is not lost; nothing is sent, received or reported on the link after `close()`. |
| `DEFAULT_ICE_SERVERS` | `[{ urls: 'stun:stun.cloudflare.com:3478' }]`: STUN only, no TURN. Frozen (`readonly RTCIceServer[]`). |

### Protocol (`@pocketrts/net/protocol`)

The shared signaling protocol lives in `src/protocol.ts`.

These are the wire types and constants shared with the signaling service: `ClientMsg`, `ServerMsg`, `RoomInfo`, `RoomState`, `RefuseReason`, `PING` / `PONG`, `CLOSE`, `CODE_ALPHABET`, `CODE_LEN`, `GAME_ID`. Limits come in two sets:

- `LIMITS` holds the global transport limits: `msgBytes`, `burst`, `perSecond`, `passwordTries`, `textLen`.
- `GameLimits` / `DEFAULT_GAME_LIMITS` hold the per-game limits, which default to `{ maxPlayers: 8, minPlayers: 2, roomsPerNet: 8 }`.

The pure checks the service and the client share are here too, so both apply the same rules: `isText(value, min?)`, `validHostText(host)`, `validJoinText(join)`, `validRoomSize(max, limits)` and `validUpdate(update, max)`.

The subpath has no dependencies and no environment access.

## Reason codes

`JoinError.reason` (`JoinReason`) explains why `createRoom` or `joinRoom` failed. `RefusedError.reason` (`SignalReason`) can be any of these codes except `closed`, `link`, `host-left`, `cancelled` and `join-timeout`.

| Code | Source | Meaning |
|------|--------|---------|
| `no-room` | service | No such room, or it was closed (its host left while you were joining). |
| `full` | service or host | The room is full. |
| `playing` | service or host | The match has started; this includes joins still in progress when the host started it. |
| `password` | service | Wrong password. The 5th wrong password in a row on one connection disconnects it instead, and that request fails with `disconnected`; the client reconnects and the count restarts. |
| `version` | service or host | The room runs a different build version. |
| `rooms` | service | The network already has as many rooms as the game allows (hosting only). |
| `limits` | service or client | The room size (`max`) is not an integer within the game's `minPlayers`..`maxPlayers` (hosting only; see "Game limits and unregistered games"). |
| `text` | client or service | The configured version, a name, the password, the room id or the code is empty where it must not be, or longer than `LIMITS.textLen` (32 UTF-16 code units). Checked before anything is sent. |
| `no-hello` | service | The connection had not introduced itself yet (should not happen with this client). |
| `disconnected` | client | The connection to the service dropped, or the signaling client was closed, while the request was pending. |
| `timeout` | client | No answer within `REQUEST_MS`, including the wait for the connection. An in-progress ticket request adds time for browser verification. |
| `game` | client | The game is not served: `config.game` is not a valid `GAME_ID` (no connection was attempted), or the service closed the connection with `CLOSE.game` because the game is not registered there. The client stops reconnecting, and `SignalClient.gameRefused` turns `true` (`onGameRefused` fires on the close). |
| `closed` | client | The signaling client was closed while the request still waited for the connection, or a newer request replaced this one. |
| `link` | session | No direct link with the host or with the member named in `JoinError.member` within `HANDSHAKE_MS`: NAT type or client isolation on the router. |
| `host-left` | session | The link to the host closed during the join. |
| `cancelled` | host or client | The host gave up on the join (it did not complete in time on the host's side), or the `AbortSignal` passed to `joinRoom` was aborted. |
| `join-timeout` | session | The whole join did not finish within `JOIN_MS`. |

`RoomFinder` reports the same codes, plus these (`EntryFailureReason`):

| Code | Meaning |
|------|---------|
| `verification` | `getSignalTicket` failed or took longer than 90 seconds. |
| `unreachable` | The service could not be reached within `connectMs`, or closed the connection before it opened. |
| `error` | An unexpected exception, in `EntryFailure.error`. |

`RoomSession.onClosed(reason)` (`CloseReason`) explains how a session ended:

| Code | Meaning |
|------|---------|
| `left` | You called `leave()`. |
| `link` | You lost the room in the room phase: all your links broke, the successor to a departed host was unreachable and ruled you out or did not answer for about 30 s, or the host removed you after a broken link. In a resumable match this also covers signaling or lease loss. |

### Game limits and unregistered games

- The service answers every `hello` with the game's limits (`{ t: 'limits', limits }`). `SignalClient.limits` holds them (`null` until the first answer, kept across reconnects) and `onLimits` reports each answer. Use `limits.maxPlayers` to bound the room size your game offers instead of hard-coding the registry's value.
- `host()` fails with `limits` without sending anything when `max` is not an integer or lies outside the known limits. Before the limits arrive the service refuses such a size with `limits` too, keeping the connection: the room is not remembered, so the client never reconnects to register it again.
- The Worker ticket endpoint returns HTTP 404 for an unregistered game. On the Node service, the WebSocket closes at once with `CLOSE.game` (4003). Either response stops reconnects and fails pending and later requests with `game`. The client sets `gameRefused` and fires `onGameRefused` once, so a lobby that only watches the room list can show it too.

## Trust model

- **Members trust each other.** There is no cheat protection. Each member's id comes from the link the message arrived on, so members cannot impersonate each other. Beyond that, any member can send anything. Validate every message you receive. `HostState` validates broadcasts with `isState`; validating requests in `reduce` is your job.
- **The host's word wins.** The host decides the member list in the room phase, the state of a `HostState`, and who may join. It checks version, capacity and room state itself and does not trust the service's answer.
- **Access is the room code plus an optional password.** Anyone who can reach the service and knows the code (and the password, if set) can join. The service stores passwords only as salted hashes and limits wrong guesses.
- **Every member can read the room password.** The host hands the room settings, password included, to every member that joins, so that whoever becomes host can register the room again with the same password.
- **The signaling service sees the handshake.** It sees room names, host names, passwords and WebRTC session descriptions, which include network addresses. Joiners' names travel only over the direct links. In resumable matches it also sees private seat and lease messages. Game traffic is end-to-end encrypted by WebRTC (DTLS).
- **Same network means the same public address.** The service groups devices by public IP address (IPv4, or the IPv6 /64) to list nearby rooms. Browsers cannot discover each other on a LAN by themselves.

## Limits

- Rooms are small: the full mesh needs n(n−1)/2 links (28 for 8 players). The service allows `maxPlayers` per game (default 8).
- STUN only, no relay. Peers behind symmetric NAT, some mobile networks and some corporate networks cannot link, and the join fails with `link`. Pass TURN servers in `NetConfig.iceServers` if you run one.
- One message is at most `MAX_MSG_BYTES` (64 KiB) after encoding, channel envelope included. `send` throws a `RangeError` beyond that.
- A room accepts joins only before `enterMatch()`. Only an original ticket holder can return to a resumable match.
- Only peers with the same `version` share a room.
- The room code changes whenever the room is registered again: after a host change in the room phase, after `backToRoom`, and after the host's signaling connection drops and reconnects.
- `onCode` fires on the host for every change of `session.code`: a new code after registering again, or `null` when the room loses its code (registering again starts after `backToRoom`, the signaling client's own re-registration after a reconnect is refused, or the service closes with `CLOSE.game`). It does not fire for the code `createRoom` resolves with. Handlers must accept `null`. `session.code` keeps the last code while the signaling connection is down and during a match, when the room is not listed.
- Heartbeats run every second. A link counts as gone after 5 missed heartbeats (`PING_MISSES`) in the room phase and 10 (`PLAY_PING_MISSES`) in a match or while the peer is still in the match (see "Heartbeat after a match" above), or after `setLinkTimeout(ms)`, which overrides both.

## License

MIT

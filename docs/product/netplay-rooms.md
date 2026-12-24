# Netplay: rooms and sessions (@pocketrts/net)

`@pocketrts/net` is the browser client of the netplay layer: it talks to the signaling service, builds a room as a full mesh of direct WebRTC links, and offers reliable, ordered messages between room members, named channels over one session, and `HostState`, host-authoritative shared state. Terms (game id, version, network, room id, room code, member, host, room phase, match phase) are defined in `docs/product/netplay-overview.md` "Terms"; the service side is in `docs/product/netplay-signaling.md`.

## Configuration

The package reads no environment variables; the game passes a `NetConfig`:

| Field | Meaning |
|-------|---------|
| `signalUrl` | The signaling service's base address (`ws://` or `wss://`). A trailing slash is tolerated. The client connects to `${signalUrl}/${game}`. |
| `game` | The game id registered on the service. Must match `GAME_ID` (1–32 lowercase letters, digits, hyphens, not starting with a hyphen). |
| `version` | The build version. Only peers with exactly the same version share a room. Lockstep games must change it whenever the simulation code can change. |
| `getSignalTicket?` | Acquires a new access ticket for each connection to a protected signaling service. Browser games can use `turnstileSignalTicket(sitekey, mount?)` with the public site key and an optional element provider for the challenge. |
| `iceServers?` | ICE servers for the direct links. Default: one public STUN server (`stun:stun.cloudflare.com:3478`), no TURN. |

- The game travels only in the address, never in a message: one service serves several games, each in its own lobby.
- An invalid `game` (fails `GAME_ID`) is reported at once as `game` on every host or join request; no connection is attempted.
- For a valid `game` that the service does not serve, the Worker reports HTTP 404 through the ticket endpoint. Node accepts the WebSocket upgrade and closes it at once with code 4003 (`CLOSE.game`). The signaling client stops reconnecting. The pending request and every later one fail with `game`. It sets `gameRefused` and fires `onGameRefused` once, so a lobby that only watches the room list can tell the player too. The Node WebSocket close can follow a brief connected status.

## Signaling client

`SignalClient` is the connection to one game's lobby on the service. Each room session owns one. A lobby screen that lists rooms can use a `RoomFinder`, which hands its client over to the session (see `docs/product/netplay-room-finder.md` "Success"), or keep a client of its own.

- **Connection.** It connects on creation and reconnects after a disconnect (by default), waiting 1 s, doubling up to 10 s between attempts. `onStatus` / `connected` report the connection; `ready()` resolves once connected.
- **Ticket acquisition.** When configured, the client acquires a fresh ticket before each WebSocket attempt. Each acquisition has up to 90 s. A verification failure fires `onTicketError` and follows the reconnect policy. `close()` cancels acquisition and prevents a late ticket from opening a socket.
- **Heartbeat.** It sends `ping` every 25 s; with no `pong` within 10 s it treats the connection as lost and reconnects.
- **Room list.** `watch()` subscribes to the room list of the caller's network (`rooms`, `onRooms`); `unwatch()` stops it. The subscription is renewed after a reconnect.
- **Requests.** At most one host or join request is pending at a time. A new one replaces the pending one. If either is an initial room registration (`host(opts, false)`, as used by `createRoom`), the replacement uses a fresh socket. This withdraws any registration on the old socket and prevents late replies from settling the new request. A request fails after `REQUEST_MS` (12 s) including the wait for the connection. An acquisition already in progress when the request starts adds 90 s to this deadline.
- **Game limits.** The service answers every `hello` with the game's limits (`maxPlayers`, `minPlayers`, `roomsPerNet`); `limits` holds the last answer (`null` until the first, kept across reconnects) and `onLimits` reports each one. `host()` fails at once with `limits`, sending nothing, when `max` is not an integer or lies outside the known limits.
- **Hosting.** `host(opts, retryOnDisconnect = true)` remembers a submitted registration for the next connection if the request times out or disconnects. With `false` the client forgets that failed registration and closes any socket on which the service might already have registered it. A successful registration still survives reconnects. Messages arriving from a superseded socket are ignored.
- **After a reconnect** it sends `hello` again, renews `watch`, and registers the hosted room again (with the last reported occupancy) if it was hosting: the room gets a new id and a new code, reported through `onHosted`. A room whose hosting was explicitly refused is not registered again. If the service refuses this automatic registration, the client forgets the room and reports the reason through `onRehostRefused` (a room session handles it as a failed registration, see "Room code and registration"). `rehostPending` is `true` while this registration awaits its answer; a room session's retry timer waits for that answer instead of registering the room a second time.
- `close()` disconnects for good.

## Creating a room

`createRoom(deps, { name, hostName, max, password? })` registers a room with the service and resolves with a session in which the caller is member 0 and the host; `session.code` holds the room code. It rejects with a `JoinError` (see "Reason codes"). `max` must be an integer within the game's `minPlayers`..`maxPlayers` (the signaling client's `limits` once connected); otherwise `createRoom` rejects with `limits`. `browserRoomDeps(config)` provides a fresh signaling client, WebRTC links with `config.iceServers`, and `config.version`; the session owns that signaling client from then on. `createRoom` disables registration retries for the initial attempt and takes over the signaling callbacks only on success. A failed attempt leaves the client available for another request, without a room that could appear on a later reconnect. A client whose `joinRoom` failed can also be used again, unless the join was aborted.

## Joining a room

`joinRoom(deps, { code } | { room }, name, password?, abort?)` resolves with a session once the joiner is linked to every member and announced to all; it rejects with a `JoinError`. Aborting the optional `AbortSignal` before the join resolves rejects with `cancelled` and closes every link of the attempt and the supplied signaling client. If the joiner had just been admitted, it leaves the room. An already aborted signal rejects the same way. `createRoom` takes no signal.

1. The service checks the request (see `docs/product/netplay-signaling.md` "Joining a room") and puts the joiner in touch with the host.
2. The joiner links to the host and introduces itself with its name and version. The host checks again itself: same version, room phase, and room for one more (fewer members than `max`, and, if the game set an occupancy, `players < capacity`; see "Occupancy"); otherwise it refuses with `version`, `playing` or `full`.
3. The host assigns the next member id, sends the member list and the room settings, and tells every member someone is joining. The joiner links to every other member directly; the host relays this handshake over existing links, not through the service.
4. Once the joiner has linked to everybody, the host announces admission and `joinRoom` resolves on the joiner. On receipt of the announcement, each existing member immediately adds the joiner to `members`, counts it in host elections and calls `onMember(id, true)`, even if its local end of the new link has yet to report `onopen` (see “Messages”).

- The host handles **one join at a time**. Others who arrive meanwhile are queued and told so; a queued joiner waits only on the overall join limit.
- If the joiner cannot link with the host or any member, the join fails with `link` (`JoinError.member` names the member, absent for the host) and every link it opened is closed.
- Joining while the room enters the match phase fails with `playing`, including joins already in progress and queued.
- If the host's room is withdrawn from the service during the join, it fails with `no-room`.

Join timings:

| Limit | Value | On expiry |
|-------|-------|-----------|
| Signaling request (`REQUEST_MS`) | 12 s, plus 90 s if ticket acquisition is already in progress | `timeout` |
| Link to the host, until the host answers or queues the joiner (`HANDSHAKE_MS`) | 15 s | `link` |
| Link to each other member (`HANDSHAKE_MS`) | 15 s | `link` with the member's name |
| Whole join on the joiner's side (`JOIN_MS`) | 45 s | `join-timeout` |
| Host side: the joiner introduces itself after the service's forward | 15 s | the attempt is dropped |
| Host side: the joiner completes after being given a member id | 30 s | `cancelled` |

## Member ids and the member list

- `session.self` is this peer's member id, `session.host` the current host's id (for a while after a host change it can name a member already removed, see "Host election and migration"), and `session.members` maps every member id (including self) to `{ name, rtt }`, ordered by id.
- Member ids grow in join order, starting at 0 for the room's creator. An id that belonged to a member is never given to anyone else, even after the host changes.
- `rtt` is the round-trip time in ms to that member: 0 for self, −1 until measured, then refreshed every second.
- `onMember(id, joined)` reports members joining and leaving. A joiner does not get `onMember` for the members already present; it reads `session.members` when `joinRoom` resolves.

## Room phase and match phase

- A session starts in the **room phase**: the room is listed (state `lobby`) and accepts joins. Every member stays connected to the signaling service, so that any of them can register the room if it becomes host.
- `enterMatch()` switches to the **match phase**: joins in progress are refused with `playing`, the host reports the room as `playing`, and every member disconnects from the signaling service, so the room leaves the list. Existing links are unaffected. Every peer calls it, typically when shared room state says the match has started.
- `enterResumableMatch()` starts a private match with signaling connected (see "Resumable matches").
- In the match phase the heartbeat timeout is relaxed and broken links between members remove nobody by themselves (see "Link loss and heartbeat").
- `backToRoom(signal)` returns to the room phase with a new signaling client and closes the old signaling client. In a resumable match this ends private participation. If `canAdvance()` is false, both clients close and the session ends with `link`. The host registers the room again, so it gets a new code; other members keep the client in case they become host. The peer tells the other members it is back; until they hear it, they keep judging its link by the match-phase timeout (see "Link loss and heartbeat"). Links between members that broke during the match are then ruled by the room-phase rule: members that go back report them to the host, which holds reports received while it is still in the match. When the host goes back it first removes the members whose links to it are down (a host that took over during the match can have such members), then rules on the held reports.

## Resumable matches

Every original member calls `enterResumableMatch()` in the room phase. The session stops accepting joins and keeps its signaling connection. The promise resolves with this member’s private `ResumeTicket` after the service registers the host or binds the member. Each peer has 15 seconds to complete this step. Failure closes that session and rejects with `ResumeError`, including when the room is already waiting for an unreachable successor. The service rules are in `docs/product/netplay-signaling.md` "Private matches".

`resumeMatch(deps, ticket, abortSignal?)` uses fresh dependencies and resolves with a new session in the match phase. The host checks the original roster and restores the member’s id and name. The returning peer rebuilds direct links to the host and every other member. Existing peers receive `onMember(id, true)` when the links are ready. The attempt has an overall limit of `JOIN_MS` plus 90 seconds (135 seconds), including signaling. Aborting the pending request or failing closes the supplied signaling client and rejects with `ResumeError`. After resolution use `leave()` to close the new session.

The game must restore the simulation separately. Only the host’s `confirmReturn(id)` makes the returning member eligible to succeed it. With lockstep this follows the ordered `returned(id)` notification (see `docs/product/netplay-lockstep.md` "Recovering a match"). Removing the connection frees the seat. A closed session stays closed.

For retries across sessions, including a switch from the retained world to a snapshot, see `docs/product/netplay-recovery.md` "Recovery across connections".

## Host election and migration

- **Resumable match.** The service decides who succeeds the host. The host requests renewal every 4 seconds and stops advancing 10 seconds after sending the last request for which it holds a grant, even when alone. A member that loses the host claims authority and waits up to 17 seconds for a decision. `canAdvance()` is false while awaiting initial approval, during a claim, after local lease expiry or once closed. Keep checking it before advancing the simulation. A new term triggers `onHost(id)` if this peer is elected or has an open link to the elected host. Loss of signaling, a rejected claim, expiry without renewal or an unreachable elected host ends the session with `link`.
- **Room or ordinary match.** When the host leaves or its link is lost, the remaining member with the **smallest id** (the **successor**) becomes host. Every peer reaches the same conclusion on its own; `onHost(id)` reports the change.
- Joins the old host had not completed are void.
- **Room phase:** the new host removes members whose links to it broke while the old host was still ruling, and registers the room again with the service under its own name as host name, keeping the room name, `max` and password: the room gets a new id and a new code (see "Room code and registration").
- **Room phase, broken links not yet ruled:** reports of broken links between members (see "Link loss and heartbeat") that the old host had not ruled on when it left are not lost. After the host change every member reports each link it still has marked down to the new host, and the new host also rules on reports that reached it before it took over. The rule is the same: the larger id is removed and announced.
- **Room phase, successor unreachable:** a member whose own link to the successor is already down cannot tell whether the successor left too or only that link broke, so it waits instead of electing someone else:
  - Its `host` stays unchanged and no `onHost` fires; until `onHost` fires, `session.host` names the departed host, which is already removed from `members`.
  - It asks every member it can reach whether the successor is gone, and asks again every 5 s, so a member that took over meanwhile answers as well.
  - It removes the successor (`onMember(id, false)`) and elects again by the same rule (the next smallest id, checked the same way) when a member it can reach answers that it no longer lists the successor (now or once it removes it), or when every member it can reach has reported its own link to the successor down as well.
  - It leaves with `onClosed('link')` when it has no open link left; when the successor is alive and took over (the successor removes it, since their link is down, and the others follow); or when about 30 s pass without an answer.
  - Calling `enterMatch()` while waiting applies the match-phase rule: the successor becomes host at once.
  - Under a genuine partition, where some members cannot reach the successor but can reach each other, those members continue as a separate room with their own host and member list; its host registers it with the service as a room of its own.
- **Ordinary match:** the smallest id becomes host even if this peer cannot reach it; the game's scheduler (for example `@pocketrts/lockstep`) sorts out who is still in the match. The room is not registered again. A member that takes over during the match keeps the broken-link reports that reached it before it took over and holds them, like those it receives as host, until it goes back to the room (see "Room phase and match phase").
- **Mixed package versions:** peers running `@pocketrts/net` 0.1.0, 0.2.0 and 0.3.0 can share a room. 0.3.0 adds one message between members (a peer saying it went back to the room, see "Link loss and heartbeat"), which older peers ignore; the other messages are the same. A 0.1.0 peer whose link to the successor is down leaves with `link` at once instead of waiting, and a 0.1.0 peer answers a waiting member's question only when it is host.

## Link loss and heartbeat

- Every member sends a heartbeat to every other member each second (`PING_MS`). A link counts as lost when nothing has arrived on it for 5 heartbeats under the room-phase timeout (`PING_MISSES`, 5 s) or 10 under the match-phase timeout (`PLAY_PING_MISSES`, 10 s). The match-phase timeout applies to every link while this peer is in the match phase, and, once this peer is back in the room, to the links of peers still in the match (see the next item); otherwise the room-phase timeout applies. `setLinkTimeout(ms)` overrides both (for example while a game freezes the page to build its world); `setLinkTimeout(null)` restores the defaults. After the page itself was frozen, timeouts are not judged until queued messages have arrived.
- **Admission before local open.** If a member receives the admission notice before its link to the joiner reports `onopen`, that link gets the full heartbeat timeout starting at admission. Time spent waiting for the handshake does not count against it. Local `onopen` restarts the timeout.
- **Peers still in the match.** When this peer starts either kind of match, it counts every peer it knows as in the match. A peer that calls `backToRoom()` tells every member it has an open link to that it is back, and from then on they judge its link by the room-phase timeout again. So members that go back first do not take a host that is still on its results screen (or whose page stalls before it goes back) for gone after 5 s, and a host that really vanished in an ordinary match is replaced about 10 s after it went silent.
  - A peer running `@pocketrts/net` 0.2.0 or earlier never says it is back, so a 0.3.0 peer judges its link by the match-phase timeout for the rest of that room phase.
  - A member that joins while the host is already back in the room but another member is still in the match does not count that member as in the match, and judges its link by the room-phase timeout.
- **Room phase.** The host rules the member list, so every member list agrees:
  - A broken link between two members removes neither by itself. Both report it to the host, which removes the one that joined later (the larger id) and announces it to everybody; the removed member's session closes with `link`. If the host changes before ruling, the new host rules (see "Host election and migration").
  - When the host loses a member (link, heartbeat, or the member left), it announces the removal to the others.
  - A member that has no open link left while others are still listed has lost the room and closes with `link`. So does a member that loses the host while all its other links are already down.
- **Match phase.** A broken link between members removes nobody: the game decides and calls `drop(id)`. A lost link to the host starts the applicable election (see "Host election and migration"). In an ordinary match the game’s scheduler decides whether an isolated peer leaves.
- `drop(id)` closes the link to a member and removes it from the member list; dropping the host migrates. Dropping yourself is ignored.
- `leave()` says goodbye to every member (they remove this member at once), closes every link and the signaling client, and fires `onClosed('left')`.
- **Closing a browser link** (`rtcLinkFactory`, for example on `drop` or `leave`): the link first lets its data channel's send buffer drain, for at most 1 s, so a message sent to that member just before (such as a verdict telling it why it is dropped) is not lost. Once a link is closed, nothing more is sent on it, and nothing arriving on it is delivered or reported.
- `onClosed` fires once. Leaving from `onMember` or `onHost` stops any further election or registration on that session. Recovery always creates a fresh session.

## Room code and registration

- `session.code` is the current room code. Only the host knows it; on members it is always `null`. On the host it is set once the room is registered, keeps the last code while the host's signaling connection is down and during a match (the room is not listed then), and is `null` while the room has no code.
- The room is registered again, with a **new room id and code**, when:
  - a member becomes host in the room phase;
  - the host calls `backToRoom`;
  - the host's signaling connection drops and reconnects.
- `onCode(code: string | null)` fires on the host on every change of `session.code`, always with the new value:
  - a new code, after registering again succeeded;
  - `null`, when the room loses its code: registering again starts after `backToRoom` (the old code is void at once), the signaling client's own re-registration after a reconnect is refused, or the signaling client reports `game` in the room phase.
- `onCode` does not fire for the code `createRoom` resolves with; that code is in `session.code` when `createRoom` resolves. A member that becomes host already has `code` `null`, so its first `onCode` is the new code. When the code is lost through a failed registration, `onCode(null)` fires before the matching `onRegisterFailed`.
- After a host change or `backToRoom`, `code` is `null` until a new registration succeeds; after the host's signaling connection drops, it keeps the old code until the signaling client's own re-registration is answered (a new code, or `null` on a refusal) or the signaling client reports `game`. Meanwhile the room is unlisted; the session itself keeps working.
- A failed registration (after a host change, after `backToRoom`, or the signaling client's own registration after it reconnected) fires `onRegisterFailed(reason)` on the host with the signaling client's reason: an explicit refusal such as `rooms` (the network already has as many rooms as the game allows), or `timeout` / `disconnected`. When the signaling client reports `game` in the room phase, whether the room was registered or a registration was still under way, the room is unlisted, `session.code` becomes `null` (`onCode(null)`) and then `onRegisterFailed('game')` fires once; members, and a host in a match, report nothing (a member that later becomes host reports `game` when its own registration fails). It fires on the first failure and again only when the reason changes; once a retry succeeds `onCode(code)` fires with the new code, and a later failure starts over.
- The registration is retried every 5 s (`REGISTER_RETRY_MS`) while this peer is host in the room phase, refusals included (they can clear up as other rooms close). When the signaling client is offline and still remembers the room, it registers the room itself on reconnecting instead. A newer request and a closed signaling client are not retried; neither are `game`, `limits` and `text` (the new host's name is empty or too long), which cannot clear up (they are still reported through `onRegisterFailed`). The retry timer stops when either kind of match starts, on `leave()` and when the session closes.

## Occupancy

- `session.max` is the room's member limit, the `max` given when hosting. Every member reads the same value, and it does not change when the host changes.
- By default the host reports the member count as places taken, against `max`, and updates it whenever members join or leave.
- `setOccupancy(players, capacity)` (host) reports places taken and places offered instead, for games where seats differ from members. The room list shows `capacity` as the maximum, and the service refuses joins with `full` when `players >= capacity`.
- Both values must be integers with `1 <= players <= capacity <= max` (`session.max`); a game whose seat count can exceed it should clamp `capacity` to it. Anything else throws a `RangeError` and is neither remembered nor reported. The signaling client and the service would drop such values too, without disconnecting.
- The values are remembered on the peer that set them and reported once the room is registered (also after every new registration). A member that becomes host reports its own remembered values, or the member count if it never set any.
- The host's own join check refuses with `full` when the members reach `max`, or when the remembered occupancy has `players >= capacity`, the same rule as the service. The occupancy counts places, not members: in a game with computer players (for example, places taken = seats occupied by humans or computers, places offered = seats not closed) members can be fewer than `players`, and a joiner is refused when no place is left even though the mesh has room, instead of joining and then being sent away by the game. The game should update the occupancy synchronously when a member joins (for example in `HostState.onChange`), so the next joiner in the queue is checked against the new value.

## Messages

- `send(to, msg)` sends a JSON-serializable message to one member (`to` = member id) or to every other member (`'all'`), reliably and in order per member pair. Messages to self, to peers outside the membership and to peers whose links are down are silently skipped.
- `onMessage(from, msg)` delivers messages from joined members; `from` comes from the link the message arrived on.
- **Incoming messages during a join.** Direct application messages (`app`) between the joiner and an existing non-host member can precede the host’s `joined` announcement on another link. The session buffers only these early application messages, up to 64 per link, in arrival order. The existing member receives them after `onMember(id, true)`, before any subsequent `onMember(id, false)` for a departure that also arrived early. The joiner receives them after `joinRoom` resolves, giving the game time to install handlers synchronously. Later arrivals on the link stay behind the buffered messages.
- **Outgoing messages during a join.** If the host’s admission notice arrives before the local link opens, the existing member can send immediately, including from `onMember`. The session queues up to 64 outgoing messages per link, including room traffic, and sends them in order when that link reports `onopen`.
- The two limits are independent. Overflow in either direction counts as a failure of that link alone. If the joiner’s incoming queue overflows while the join is pending, `joinRoom` rejects with `link`. Existing members apply the usual link-loss rules. Channel delivery still requires the receiving channel to be open when the session dispatches the message (see “Channels”).
- **Size limit:** one message is at most 64 KiB (`MAX_MSG_BYTES`) after encoding, envelopes included; a larger message throws a `RangeError` from `send`.

## Channels

`channels(session)` splits one session into named channels, so independent parts of a game (shared state, a lockstep scheduler, chat) share it without knowing about each other.

- There is one multiplexer per session; calling `channels(session)` again returns the same one. It takes over the session's callbacks: use the channels' callbacks from then on.
- `channel(name)` opens a channel; the name must be a non-empty string. A name can be open once at a time: opening a name that is open throws.
- Each channel has `send(to, msg)` (same rules and size limit as the session, channel envelope included) and `onMessage`, plus its own copy of every session event: `onMember`, `onHost`, `onClosed`, `onCode`, `onRegisterFailed`. Session events reach the open channels in the order they were opened.
- Messages travel as `{ c: name, m: msg }`. A message for a channel this peer has not opened is dropped, so every channel must be opened right after the session is created, before awaiting anything. Messages without a channel envelope are dropped too.
- `close()` closes one channel (the session is not affected): it gets no more messages or session events, its `send` does nothing, and `closed` is `true`. The name can then be opened again, which gives a new channel object; messages for the name that arrive while it is closed are dropped. Closing twice does nothing. A game that plays several matches in one session closes its match channel when this peer's match ends and opens it again when the next match starts.

## Host-authoritative state

`HostState<S, R>` keeps one shared state on a channel of its own (it takes over the channel's callbacks):

- The host holds the whole state. Members send requests; the host applies `reduce(state, from, req)` and broadcasts the whole new state. Members apply only the host's broadcasts: their own changes appear when the broadcast comes back. The host's own requests apply at once.
- `reduce` returns the new state, the same state for no change, or `null` to reject. It must not mutate the state and must validate requests, which come from other peers.
- **Every hook is a pure function without side effects** (no sending, no UI, no timers, no mutation): hooks run only on whoever is host at the time, and after a host change the new host computes transitions again from the last state it received. Games react to changes in `onChange` or in channel callbacks.
- The host can change the state directly: `set(state)` replaces it, `update(fn)` computes it from the current one (`fn` returns the new state, the same state or `null` for no change). Both broadcast the whole state like a request does, keep the handled request numbers, do nothing when the state does not change, and throw on a member.
- Members accept a broadcast only from the peer they consider host, and only if `isState` passes.
- `state` is `null` on a member until the first broadcast arrives; `onChange` fires on every accepted change.
- Optional host hooks: `memberJoined` and `memberLeft` adjust the state when members come and go; `reconcile` aligns it with the current member list after this peer becomes host and on `resync()`. A host starts from `initial()` when it created the session or becomes host without having received any state.
- `resync()`: the host reconciles and broadcasts to everybody (for example after returning from a match); a member asks the host for a fresh copy.
- **Host change:** the new host adopts the last state it received, reconciles it with the current members, and broadcasts it. The other members ask the new host for a copy.
- **Quiet host change:** if `reconcile` returns `null`, the new host keeps the adopted state unchanged, does not broadcast it and does not fire `onChange` (for example while a match runs). Members that ask for a copy still get one; a member whose request for a copy reached this peer before it knew it was host holds its requests until the host's next broadcast. Own unhandled requests that change the state are still applied and broadcast. On `resync()` and when the host creates the state, `null` means no change and the state is broadcast anyway.
- **Requests are applied at most once and survive a host change.** A member numbers its requests and keeps each one until a broadcast (or the host's acknowledgement of a rejection) shows it handled. The host broadcasts the last number handled per member with the state, so the record moves to the next host. Until the current host's first broadcast (after joining, or after a host change) a member holds new requests, then sends every unhandled request in order; the host skips numbers already handled. A member that becomes host applies its own unhandled requests on top of the adopted state.
- A member keeps at most 64 unhandled requests (`MAX_PENDING_REQUESTS`); beyond that the oldest is dropped.
- The state travels whole in one message, so it must stay well below the 64 KiB message limit.
- **Each member's `HostState` lives as long as the room session.** Create it once and do not replace it midway; to start over use `resync()`, or `set()` / `update()` on the host. Request numbers and the handled numbers exist only in the instance: a new member instance numbers from 1 again, so the host skips its requests as already handled, and a new host instance forgets which requests it handled.

## Reason codes

### JoinReason

`JoinError.reason`, why `createRoom` or `joinRoom` failed:

| Code | Source | Meaning |
|------|--------|---------|
| `no-room` | service | No such room, or it was withdrawn (its host disconnected) during the join. |
| `full` | service or host | The room is full. |
| `playing` | service or host | The room is in the match phase, including joins in progress or queued when the host started the match. |
| `password` | service | Wrong password. The 5th wrong password in a row disconnects instead, and that request fails with `disconnected`. |
| `version` | service or host | The room runs a different version. |
| `rooms` | service | Creating only: the network already has as many rooms as the game allows. |
| `limits` | service or signaling client | Creating only: `max` is not an integer within the game's `minPlayers`..`maxPlayers`. The signaling connection stays open. |
| `text` | signaling client or service | The configured version, the room name, host name, password, room id or code is empty where it must not be, or longer than 32 characters (`LIMITS.textLen`, UTF-16 code units). Checked locally before anything is sent; with such a version the client never sends `hello`. The signaling connection stays open. |
| `no-hello` | service | The connection had not introduced itself (not expected with this client). |
| `disconnected` | signaling client | The connection to the service dropped, or the signaling client was closed, while the request was pending. |
| `timeout` | signaling client | No answer within the signaling request deadline, including the wait for the connection. See "Signaling client". |
| `game` | signaling client | The configured game id is invalid or the service does not have that game registered. See "Configuration". |
| `closed` | signaling client | The signaling client was closed while the request waited for the connection, or a newer request replaced this one. A client closed while the request was already sent gives `disconnected`. |
| `link` | session | The direct link to the host or the named member failed, exceeded its 15 s deadline or overflowed the joiner's early-message buffer (see “Messages”). |
| `host-left` | session | The link to the host closed during the join. |
| `cancelled` | host or caller | The host gave up on the join (it did not complete in time on the host's side), or the caller aborted it. |
| `join-timeout` | session | The whole join did not complete within 45 s. |

### SignalReason

`RefusedError.reason` from `SignalClient.host()` / `join()`: the service's refusal reasons (see `docs/product/netplay-signaling.md` "Refusal reasons") plus `disconnected`, `timeout` and `game`, with the meanings above. Every `SignalReason` is also a `JoinReason`.

### ResumeReason

`ResumeError.reason` reports a failed `enterResumableMatch` or `resumeMatch` attempt.

| Code | Meaning |
|------|---------|
| `expired` | The match or seat no longer exists, or the credential is invalid or used for the wrong operation. |
| `duplicate` | Another signaling connection still occupies this seat. |
| `version` | The build version differs from the match’s. |
| `unavailable` | The session, roster or signaling state does not permit the request, or no current host can accept a return. |
| `link` | The returning peer could not complete the direct connections. |
| `timeout` | The attempt exceeded its deadline or a grant arrived too late. |
| `game` | The signaling client reports the game unavailable. |
| `cancelled` | The caller aborted the pending attempt or the session stopped during setup. |

### CloseReason

`RoomSession.onClosed(reason)` / `Channel.onClosed(reason)`:

| Code | Meaning |
|------|---------|
| `left` | This peer called `leave()`. |
| `link` | A resumable session lost signaling or authority (see "Host election and migration"), or this peer lost the room. In the room phase this happens when all links break, the host removes this peer after a broken link, or an unreachable successor takes over and removes it or remains unresolved for about 30 seconds. |

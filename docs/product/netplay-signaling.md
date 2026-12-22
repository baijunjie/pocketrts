# Netplay: signaling service

The signaling service (`apps/signal`) does matchmaking for every game on the netplay layer: it keeps each game's room list per network, hands out room codes, checks room passwords, and passes WebRTC handshake messages between a joiner and the room's host. It also manages private match seats and host leases. All game data travels between peers. Node and Cloudflare Workers share the lobby rules. Workers require browser verification before a connection reaches the lobby. Terms (game id, network, room id, room code, room phase) are defined in `docs/product/netplay-overview.md` "Terms".

## Lobbies per game

- One deployment serves several games. A client connects with a WebSocket to `${signalUrl}/${game}`; the game id is the **last non-empty path segment**, so the service may sit under a base path and a trailing slash is tolerated.
- Each game has its own lobby: its own room table, room codes, network room lists and limits. Rooms, codes and room ids of one game do not exist for another game.
- A game id is 1–32 characters of lowercase letters, digits and hyphens, not starting with a hyphen (`GAME_ID = /^[a-z0-9][a-z0-9-]{0,31}$/`).
- For an unregistered or invalid game id, the Worker returns HTTP 404 before upgrading the WebSocket or reaching the lobby. The browser client learns that the game is unavailable from the ticket endpoint's HTTP 404 because a WebSocket API cannot read the HTTP status of a refused upgrade.
- For the same game ids, Node accepts the WebSocket upgrade and immediately closes the connection with code 4003 (`CLOSE.game`). Either platform's refusal causes `SignalClient` to report `game` and stop reconnecting.
- Requests outside WebSocket upgrades and the Worker's ticket endpoint get HTTP 200 with the text `pocketrts signal`.

## Game registry

The registry is an allowlist mapping each game id to that game's limits. Workers also associate each game with an exact page origin. Missing limit fields use the defaults.

| Limit | Default | Meaning |
|-------|---------|---------|
| `maxPlayers` | 8 | Largest room size (`max`) a host may ask for. |
| `minPlayers` | 2 | Smallest room size a host may ask for. |
| `roomsPerNet` | 8 | Rooms allowed at once per network in this game. |

Example Node configuration:

```json
{ "demo": {}, "duel": { "maxPlayers": 2, "roomsPerNet": 4 } }
```

- Every limit must be a positive integer, no other fields are allowed, game ids must be valid, and `minPlayers` must not exceed `maxPlayers` after defaults.
- Node: the registry comes from `--games <file>` (JSON file), else the `SIGNAL_GAMES` environment variable (JSON), else the development default `{"demo":{}}`. An invalid registry stops the service at startup.
- Workers: the game allowlist, limits and origins come from `SIGNAL_WORKER_GAMES` in `apps/signal/.env` and are bundled when the Worker is built. Changes take effect with a new Worker deployment. Runtime secret bindings provide the Turnstile and ticket-signing secrets.
- Removing a game from the registry makes new connections follow the unregistered-game behavior described in "Lobbies per game".

## Deployed service

- The shared service runs on Cloudflare Workers as the Worker `pocketrts-signal`, at `wss://pocketrts-signal.bjj19851010.workers.dev`. A game connects to `wss://pocketrts-signal.bjj19851010.workers.dev/<game id>`, for example `/demo`.
- Registered games: `demo` and other games, each with its own limits. `demo` sets no limits (`{}`), so it uses the defaults `maxPlayers` 8, `minPlayers` 2 and `roomsPerNet` 8.
- This release requires tickets on the production Worker. The staging Worker has been deleted.

## Browser verification and tickets

- The protected Worker deployment associates each game with one exact page origin. The configured origin for `demo` is `https://pocketrts.com`; each other registered game has its own. Players stay anonymous. Managed Turnstile can ask for an interaction before it verifies the browser.
- Games can choose a `dark` or `light` theme for the Turnstile widget or use the default `auto` theme. Each render reads the current page's `<html lang>`. If that attribute is empty or absent, Turnstile uses the browser's language preference.
- Before opening a WebSocket, the browser posts its Turnstile response as plain text to `/ticket/<game>`. The service checks the page origin and verifies the response for that hostname and the `netplay` action. A successful response is JSON containing `ticket`. An unregistered game returns HTTP 404. The service returns HTTP 403 for a disallowed origin, a request without a client address (checked before the response is verified), or a failed verification, HTTP 400 for a missing or oversized response, and HTTP 503 when it cannot verify or issue a ticket.
- A ticket is valid for 60 seconds and covers one WebSocket upgrade for the same game, origin, and network. The client offers `pocketrts-signal-v1` and the ticket as WebSocket subprotocols. The service selects `pocketrts-signal-v1` when it accepts the connection. The Worker refuses a missing, invalid, expired, or already redeemed ticket, and an upgrade without a client address, with HTTP 403. Ticket expiration does not affect an already established connection.
- Each Worker connection or reconnection uses a fresh ticket. If the lobby restores a connection from an earlier release that admitted it without verification, it closes that connection with WebSocket code 1008 and requires a new ticket before it can connect again. Node supports LAN clients without tickets.

## Networks and the room list

- The service groups connections by network key, computed from the client's public address: an IPv4 address as a whole; an IPv6 address by its first 64 bits; an IPv4-mapped IPv6 address as the IPv4 address. On Node, a connection whose address is missing or cannot be parsed gets a network of its own. On Workers, Cloudflare always supplies the address; ticket requests and upgrades without one are refused (see "Browser verification and tickets").
- Client address: on Workers the `CF-Connecting-IP` header; on Node the socket's remote address, or the first `X-Forwarded-For` entry when started with `TRUST_PROXY=1` (only behind a trusted reverse proxy).
- After `watch`, a connection receives the full room list of its network at once and again every time it changes (a room registered, withdrawn, or its players, capacity or state updated). `unwatch` stops the updates.
- Each room list entry (`RoomInfo`):

| Field | Meaning |
|-------|---------|
| `room` | Room id, usable to join. |
| `name`, `hostName` | Room name and host name as registered. |
| `players` | Places taken, as last reported by the host; 1 until the host reports. |
| `max` | Places offered: the capacity last reported by the host, else the `max` given when hosting. |
| `state` | `lobby` (room phase, joinable) or `playing` (match phase). |
| `version` | The host's version. Rooms of other versions are listed but cannot be joined. |
| `locked` | The room has a password. |

## Hosting a room

- A connection must send `hello` with its version before hosting or joining; otherwise it is refused with `no-hello`. A `hello` whose version is empty or longer than 32 characters is refused with `text` and leaves the connection without a version.
- The service answers every `hello` with the game's limits (`limits`: `maxPlayers`, `minPlayers`, `roomsPerNet`, defaults filled in), so clients can check a room size before hosting. This adds an outgoing message only; outgoing messages are not billed as requests and the lobby is already awake for the `hello`.
- `host` carries the room name, host name, `max` and an optional password. `max` must be a number (anything else is a malformed message and closes the connection). A `max` that is not an integer within the game's `minPlayers`..`maxPlayers` is refused with `limits`; the connection stays open. (Closing the connection would make a client reconnect and register the same room again.)
- A connection hosts at most one room. A `host` from a connection that already hosts one withdraws that room first, before any check, and then registers a new one (new room id and new code); if the request is refused (`no-hello`, `text`, `limits`, `rooms`), the connection is left with no room. The client forgets its room on a refusal too. The withdrawn room does not count against `roomsPerNet`.
- When the network already has `roomsPerNet` rooms in this game, hosting is refused with `rooms`. The connection stays open and can still watch and join, and may host later.
- On success the host receives `hosted` with the room id and the room code.
- A room lives as long as its host's connection. When that connection closes, the room is withdrawn: it leaves the list, and joiners still handshaking with it receive `gone`.
- `update` reports places taken (`players`, at least 1), the room state (`lobby` or `playing`) and optionally the capacity (`seats`, at least 1). An `update` whose values are out of range (not whole numbers of at least 1, above the `max` given when hosting, or an unknown state) is dropped and changes nothing; the connection stays (an `update` has no answer, and a disconnect would only make the client reconnect and report the same values). Fields of the wrong type are a malformed message. An `update` from a connection without a room is ignored.

## Room codes and room ids

- A room code is 6 characters from `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (no 0, O, 1, I, L), unique within the game while the room exists.
- Codes are matched ignoring case, whitespace and hyphens (`k7q-2mx` finds `K7Q2MX`).
- A room id is 10 characters of lowercase letters and digits, unique within the game.
- Both are assigned at registration. A room registered again (by a new host, by a host returning from a match, or after its host reconnects) gets a new id and a new code; the old ones stop resolving.

## Joining a room

A `join` names the room by id or by code (exactly one of them) and may carry a password. The service checks, in this order, and refuses with the first reason that applies:

| Check | Refusal |
|-------|---------|
| The connection sent `hello` | `no-hello` |
| The room exists in this game and is not the connection's own room | `no-room` |
| The host's version equals the joiner's | `version` |
| The room is in the room phase | `playing` |
| Places taken < capacity (capacity: last reported `seats`, else `max`) | `full` |
| The password matches (rooms with a password only) | `password` |

When every check passes, the host receives `peer` (the joiner's connection id) and the joiner receives `joining` (the room id and the host's connection id). The two then exchange WebRTC handshake messages through the service. The service's checks are advisory: the host checks version, capacity and phase again itself.

### Refusal reasons

`RefuseReason`, the reasons the service sends in `refused`:

| Code | Meaning |
|------|---------|
| `no-hello` | The connection has not sent `hello` yet. |
| `no-room` | No such room (or it was withdrawn), or it is the connection's own room. |
| `full` | Places taken have reached the capacity. |
| `playing` | The room is in the match phase. |
| `password` | Wrong password. |
| `version` | The room's host runs a different version. |
| `rooms` | Hosting only: the network already has as many rooms as the game allows. |
| `limits` | Hosting only: `max` is not an integer within the game's `minPlayers`..`maxPlayers`. |
| `text` | A text field of `hello`, `host` or `join` (version, room name, host name, password, room id, room code) is empty where it must not be, or longer than 32 characters. Checked after `no-hello` and before every other check; a too long password does not count as a wrong one. |

## Room passwords

- An empty password means no password.
- The service stores only `sha256(salt + password)` with a random salt per room, never the password.
- Each connection counts consecutive wrong passwords (across rooms). A correct password resets the count. The **5th** wrong password in a row closes the connection with close code 4002 instead of answering `password`; a new connection starts counting from zero.

## Private matches

Only the registered room host can start a private match. The list of distinct, non-negative member ids must include the host and fit both the room’s `max` and `MATCH_MAX_SEATS` (12). Starting withdraws the room. Its code and id no longer resolve. The match survives while at least one bound socket remains, including across Worker hibernation. The last disconnect removes the match. There is no server copy of the simulation.

- **Credentials.** A `ResumeTicket` holds `{ match, self, token }`, with a UUID for the match, the original numeric member id and a private UUID token. The host receives its own ticket and one single-use invitation per other member. Each member binds its invitation on its own socket and receives a fresh private ticket. Binding invalidates the invitation. The service keeps token hashes. A protected Worker still requires the separate connection ticket described under "Browser verification and tickets".
- **Reconnection.** A new socket needs the same game and version, a valid ticket, a vacant seat and a connected host with an unexpired lease. Only one socket can occupy a seat, including while reconnecting. A returning member can negotiate a link to the host but cannot claim authority until the host activates its connection. Vacating a seat disconnects its occupant from the match and leaves its ticket usable. A delayed activation or removal naming a previous connection cannot affect its replacement.
- **Host authority.** The host holds a 12-second lease (`MATCH_LEASE_MS`), renewed from receipt of each successful renewal. A claim during the lease waits for expiry or renewal. Renewal revokes the waiting claimants’ connections to the match. After expiry the first valid claim wins, the term increases, and the service revokes the old host and any pending returns. All remaining members learn the same successor. Even with just two peers, losing a direct link alone cannot confer authority.
- **Limits.** A bound socket cannot introduce itself again, register a room or join a room. Match requests use the usual message size and rate limits. Renewals and claims wake a hibernating Worker.

## Handshake forwarding

- `signal` messages are forwarded in either direction between a host and a connection joining its room or returning to its private match while awaiting activation. Anything else (unknown target, unrelated connections, a join already withdrawn) is dropped silently.
- The service does not look into handshake data and never forwards game data.

## Transport limits and disconnects

Global limits, the same for every game (`LIMITS`):

| Limit | Value | When exceeded |
|-------|-------|---------------|
| Message size | 16 KiB (UTF-8) | Connection closed, code 4001 |
| Message rate | Burst of 40, refilled at 10 per second, per connection | Connection closed, code 4001 |
| Text fields (room name, host name, version, password, room id, code) | 32 characters (UTF-16 code units); name, host name and version at least 1 | Refused with `text`, connection kept |
| Connection id in `signal` | 1–32 characters | Malformed message |
| Consecutive wrong passwords | 5 | Connection closed, code 4002 |

- A malformed message (invalid JSON, unknown type, a field of the wrong type, `join` with both or neither of room id and code) or a binary frame closes the connection with code 4000. Content a well-behaved client may get wrong (text lengths, room sizes, counts) is refused or dropped instead, so that a client never reconnects over it.
- Close codes (`CLOSE`): 4000 `protocol` (malformed message), 4001 `limit` (rate or size exceeded), 4002 `password` (too many wrong passwords), 4003 `game` (Node only, sent right after an upgrade for a game it does not serve, see "Lobbies per game").
- Heartbeats do not count against the rate limit.

## Heartbeat

The client sends the text frame `ping`; the service answers `pong`. On Workers the answer is an automatic response that does not wake the lobby, so idle lobbies cost nothing.

## Wire protocol

WebSocket text frames carrying JSON (`@pocketrts/net/protocol`). The game is never named in a message; it is fixed by the connection's path.

Client → service:

| Message | Meaning |
|---------|---------|
| `{ t: 'hello', version }` | Introduce the connection with its version. |
| `{ t: 'host', name, hostName, max, password? }` | Register a room (replaces this connection's previous room). |
| `{ t: 'update', players, state, seats? }` | Host: report places taken, room state, and capacity. |
| `{ t: 'watch' }` / `{ t: 'unwatch' }` | Start / stop receiving this network's room list. |
| `{ t: 'join', room?, code?, password? }` | Ask to join by room id or by code. |
| `{ t: 'signal', to, data }` | Handshake data for the host or the joiner. |
| `{ t: 'start-match', self, ids }` | Host requests a private match for this roster. |
| `{ t: 'bind-match', ticket }` / `{ t: 'resume-match', ticket }` | Exchange an invitation for a ticket or reclaim an original seat. |
| `{ t: 'lease', term, serial }` / `{ t: 'claim', term, serial }` | Renew or claim host authority in this term. The serial identifies the request. |
| `{ t: 'activate', id, peer? }` / `{ t: 'vacate', id, peer? }` | Host confirms a return or removes a connection. `peer` identifies a replacement admitted in this term. |

Service → client:

| Message | Meaning |
|---------|---------|
| `{ t: 'hosted', room, code }` | The room is registered. |
| `{ t: 'rooms', list }` | This network's room list. |
| `{ t: 'peer', peer }` | Host: someone asks to join; `peer` is its connection id. |
| `{ t: 'joining', room, peer }` | Joiner: the join was accepted; `peer` is the host's connection id. |
| `{ t: 'limits', limits }` | Answer to every `hello`: the game's `GameLimits` (`maxPlayers`, `minPlayers`, `roomsPerNet`). Clients that do not know it ignore it. |
| `{ t: 'refused', reason }` | A host or join request was refused (see "Refusal reasons"). |
| `{ t: 'signal', from, data }` | Handshake data from the host or the joiner. |
| `{ t: 'gone', room }` | Joiner: the room being joined was withdrawn (its host disconnected). |
| `{ t: 'started', tickets }` | Host receives its ticket and the invitations. |
| `{ t: 'bound', ticket, host, term }` | Original member receives its private ticket. |
| `{ t: 'returning', peer, id }` | Host receives the returning connection id and its member id. |
| `{ t: 'resuming', peer, host, term }` | Returning peer receives the host connection id, member id and term. |
| `{ t: 'authority', host, term, serial }` | Lease grant to the host or election result to all remaining members. |
| `{ t: 'match-error', reason }` | A refusal or revocation (`expired`, `duplicate`, `version` or `unavailable`). See `docs/product/netplay-rooms.md` "ResumeReason". |

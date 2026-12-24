# Finding a room

`RoomFinder` from `@pocketrts/net` covers an online lobby up to the moment a player is in a room: the room list, the connection to the signaling service with its verification, and one attempt at a time to create or join a room. It has no user interface. The game decides which rooms to offer, asks for passwords, writes every text and places the verification widget. A game without a room list can call `createRoom` and `joinRoom` itself (see `docs/product/netplay-rooms.md` "Creating a room" and "Joining a room").

## Opening the finder

`new RoomFinder({ config, socket, links, entered, failed, connectMs = 10000 })` connects at once and watches the room list. In browsers pass `webSocketFactory` as `socket` and `rtcLinkFactory(config.iceServers)` as `links`. `connectMs` must be finite and positive or construction throws `RangeError`.

Set `onStatus` and `onRooms` right after construction. `onStatus` runs when `stage`, `problem`, `pending`, `listed` or `limits` changes, possibly within a call to the finder. `onRooms` runs for every room list that arrives.

| Property | Meaning |
|---|---|
| `stage` | Where the connection stands, see "Connection". |
| `problem` | Why the latest connection failed or ended, or null. It stays during automatic tries and clears once online or when the finder connects on request. |
| `pending` | The attempt under way as a `RoomRequest`, or null. |
| `rooms` | The last room list received. Entries are described in `docs/product/netplay-signaling.md` "Networks and the room list". |
| `listed` | Whether `rooms` came from the present connection. False means the list can be outdated. |
| `limits` | The game's limits as last told by the service, or null. |

## Connection

| `stage` | Meaning |
|---|---|
| `verifying` | Waiting for an access ticket, possibly for the player. |
| `connecting` | Opening the connection. |
| `online` | Connected. |
| `offline` | No connection. `problem` says why. |
| `closed` | A room took over, or `close()` was called. Final. |

| `problem` | Meaning |
|---|---|
| `verification` | No access ticket: verification failed or took more than 90 seconds. |
| `unreachable` | The connection closed before it opened, or did not open within `connectMs`. |
| `disconnected` | An established connection dropped. |
| `game` | The service does not serve this game, or the game id is invalid. |

- **Automatic tries.** While `offline` the finder tries again by itself at the intervals in `docs/product/netplay-rooms.md` "Signaling client", except after `game`.
- **`connectMs`.** The time counts from opening each connection, without the verification before it. When it runs out the finder reports `unreachable` but keeps the connection, which can still open and bring the finder `online`.
- **`retry()`** connects now instead of waiting. It returns false unless the finder is `offline` with nothing pending. After `game` it asks the service again, unless the game id itself is invalid.

## Attempts

`create(room)` takes the same room options as `createRoom`. `join(target, name, password?)` takes `{ room }` from the list or `{ code }`. Both return true when the attempt started. They return false, without effect, while another attempt is pending or once the finder is closed.

- **Not connected yet.** An attempt made while verifying or connecting waits for the connection, and fails with its `problem` if that fails. Time the player spends on verification does not count against it.
- **Offline.** An attempt connects at once instead of waiting for the next automatic try. After `game` it fails with `game`.
- **Connection lost on the way.** A join already linked to the host goes on without the service. An attempt the service has not answered yet fails with `disconnected`.

### Success

`entered(session, request)` delivers the session. The session takes over the finder's signaling connection, so a protected service verifies the player once for the list and the room together. The game opens the session's channels before awaiting anything. The finder is then `closed` without an `onStatus` call, and closing, cancelling or retrying it afterwards leaves the room alone.

### Failure

`failed({ reason, request, member?, error? })` reports a failed attempt, after `onStatus`. Another attempt can start right away. `request` is the attempt itself, for example to repeat it with a password. `member` names the member that could not be reached, for `link`. `error` is what was thrown, if anything.

`reason` is one of the codes in `docs/product/netplay-rooms.md` "JoinReason", a `problem` from the table above for an attempt that was still waiting for the connection, or `error` for an unexpected exception.

`failed` is not called after `cancel()` or `close()`, including a `close()` from within the `onStatus` call just before it.

### Cancelling

`cancel()` stops the attempt without a `failed` call and returns false when there is none. The list stays available. A room the attempt still reaches is left at once and never reported.

### Which attempts need a new connection

The service answers in order without naming the request, so a late answer could be taken for the next attempt's.

| The attempt | The next one |
|---|---|
| Was cancelled before it was sent | Uses the same connection. |
| Was refused, for example with `full`, `password` or `no-room` | Uses the same connection. |
| Was cancelled after it was sent | Uses a new connection. |
| Failed with `timeout`, `closed`, `link`, `host-left`, `join-timeout` or `error` | Uses a new connection. |

The finder opens the new connection by itself. A protected service verifies the player again for it.

## Closing

`close()` stops the attempt and disconnects, without calling back. It works at every stage and from the finder's own callbacks. No socket, heartbeat, direct link or ticket request is left behind, and a ticket that arrives late opens nothing. Call it when the page or lobby goes away.

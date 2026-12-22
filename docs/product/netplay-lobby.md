# Seats and match control

`@pocketrts/net/lobby` and `@pocketrts/net/lobby/core` expose the same roster, request and match controls. The game can drive the network session phases itself or use `@pocketrts/net/lobby/kit` to synchronize the room and handle transitions. See `docs/product/netplay-rooms.md` "Room phase and match phase" and "Resumable matches".

## Room membership

`createLobby(rules, members)` starts in `room`. Capacity must be a positive safe integer or construction throws `RangeError`. Invalid initial settings or member ids throw `TypeError`. Member and alliance ids are nonnegative safe integers. Occupied seats have distinct colours from 0 through `capacity - 1`. Alliances may be shared. Member zero is valid. Each member occurs once, either in a human seat or as a spectator. AI, open and closed seats cannot carry a member id.

`reconcileLobby(state, members, rules?)` only changes a room. Departures free human seats or remove spectators. New members take the first open seats in iteration order, then join the spectators. Existing spectators keep watching until they request a seat. New occupants receive the first unused colour and their zero-based seat index as alliance. `seatOf(state, member)` returns the human seat index or −1.

### Game settings and seat data

`Lobby<S, D>` holds room settings of type `S` and optional data of type `D` on human and AI seats. Supply the same rules on every peer and pass them to `reconcileLobby` when using custom policies.

- `isSettings` checks the room settings. When the occupied count changes, `fitSettings(settings, occupied)` can adjust them before readiness is reset, including during initial placement.
- `seatData.initial(index, member)` supplies data for a new occupant. `seatData.valid(value, index, member)` checks it. Both receive `null` for AI. Without `seatData`, broadcasts containing seat data and requests to edit it are rejected. Omitting the second type parameter leaves `data` out of the request union.
- `isLobby(value, rules)` checks the roster and settings, then applies optional `validate(state)` for cross-field constraints. Accepted edits, readiness and phase changes must produce valid states. Invalid broadcasts are ignored. Membership reconciliation with rules throws `TypeError` if it cannot produce a valid updated roster.

## Authority and readiness

`reduceLobby(state, host, from, request, rules)` returns the next state or `null` for a rejected request. Host and sender identity come from the channel. Only roster members, including spectators, may act.

| Request in the room | Permission and effect |
|---|---|
| `seat`, `spectate` | Take an open seat or leave one's seat to watch. Moving directly preserves colour, alliance and seat data. |
| `team` | Change one's own colour and alliance. Only the host can change an AI seat. Repeating an unchanged choice is rejected. |
| `data` | Replace one's own seat data. Only the host can edit AI data. The seat data rules must accept the replacement. |
| `ai`, `open`, `close` | The host can put an AI in an open seat, change its profile, or open or close any non-human seat, removing any AI there. Profiles must be nonempty strings and pass `isProfile` if supplied. |
| `settings` | Only the host may replace settings. `isSettings` must accept them. |
| `ready` | A seated human sets their own boolean readiness. The request must carry the `host` and `revision` of the setup they saw. Either mismatch rejects the request, including a retry after host migration with the same revision number. |
| `start` | Only the host can start, and only when `startBlocker(state, host, rules)` returns `null`. |

Membership changes and accepted changes to seats, data, teams, AI or settings advance `revision`. By default they clear every human's readiness. `invalidate(before, after, reason)` receives the old and proposed lobbies, including any settings adjustment, and the request type or `members`. Returning `changed` clears readiness only for new, moved or edited human seats. Returning `all` clears everyone. Ready requests leave the revision unchanged. Returning to the room always advances it and clears everyone.

`startBlocker` returns the first applicable reason in order. `in-match` means the phase is outside the room. `no-player` means no humans or AI occupy seats. `not-ready` means a non-host human is unready. `game-rules` means optional `canStart` refused.

## Match and recovery

`start` freezes the roster in `playing` across disconnects. Only the host may send `finish` to enter `results`, then `back` to re-enter `room`. The game decides the outcome. Reconcile current members on return.

`lobbyStore(channel, rules, resume?)` maintains this state over a channel and handles reconciliation, including on return to the room. Keep one store for the channel lifetime. Recovery on a fresh session takes the original valid `playing` lobby. An invalid recovery setup throws `TypeError`. Replication follows `docs/product/netplay-rooms.md` "Host-authoritative state".

### Managed room and match transitions

`connectLobby(channel, rules, options?)` takes a dedicated channel on each peer. Keep one connection throughout the session and use the same Kit protocol across the room. Read `state` for the initial view (possibly `null` until the first broadcast), `isHost` for authority and `onChange` for subsequent updates. `resync()` requests a fresh state. `dispose()` closes this channel only. Requests and resyncs after disposal have no effect.

`request(action)` ignores actions before a state is available. It stamps every action with the host and revision seen by the sender, including `ready`. The host checks those values and current session membership before applying the normal permissions using the channel sender. A new host reconciles the adopted state with current members in the room. Requests stamped for the previous host are rejected even if the revision still matches.

Without `options.match`, the game controls session phases. With it, entering `playing` starts the session's match once and calls `match.enter(setup, ticket)` with a separate copy of the frozen setup. Repeated broadcasts and host migration do not restart the match. Returning to `room` uses a fresh signaling client from `match.signal()`.

By default the match has no ticket. With `match.resumable` enabled, `ticket` is a promise for that member's private recovery ticket. Open match channels synchronously in `enter` before awaiting the ticket. Rejection means the session failed. On a fresh recovered session, pass the original playing lobby as `options.resume`. The game restores its match directly, without another `enter` callback. An invalid recovery setup throws `TypeError`.

### Ordered match controls

`matchHooks(setup, encode, decodeSeat, confirmReturn, numbering?)` requires a playing setup or throws `Error`. The default `seat` numbering uses roster indices. With `occupied`, humans and AI are numbered consecutively from zero in roster order, skipping open and closed seats. The game connects these hooks to its scheduler.

- `authorize(from, data)` accepts only a command for the sender's own human seat. `decodeSeat` must return `null` for malformed or system commands. The game also validates local host input.
- `dropCommands` and `returnCommands` encode one takeover or handback for the member's seat, or none for a spectator. Call `returned(member)` on verified return to notify `confirmReturn`. Control changes take effect when the ordered command is applied.
- `pause(from, host, paused)` encodes a pause or resume for the host and returns `null` for other senders.

`applyControl(control, event, delegate)` sets `paused` or updates the `delegated` seat list, calling `delegate(seat, active)` only on transitions. The game saves and restores both fields, supplies the AI and keeps processing ordered control events while paused.

## Chat

`ChatGate(limit, windowMs, maxLength)` requires positive safe integer limits and a finite positive window, otherwise it throws `RangeError`. `accept(member, text, nowMs, sequence?)` uses receiver-side monotonic milliseconds. It allows at most `limit` accepted messages per sender in `(nowMs - windowMs, nowMs]`. An invalid member id, nonfinite timestamp, muted sender, non-string, blank text or text longer than `maxLength` UTF-16 code units is rejected. Rejections consume no allowance. `mute(member, muted)` keeps the recent history. The game checks membership and routes messages.

On an ordered channel, supply a nonnegative safe integer `sequence` increasing per sender. A repeated or lower number is rejected even after the rate window expires. A new sequence number is consumed even when the message then fails the text, mute or rate check. Omitting it disables replay checks for that message.

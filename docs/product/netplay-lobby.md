# Seats and match control

`@pocketrts/net/lobby` manages a game's roster and rules. The game still drives the network session phases described in `docs/product/netplay-rooms.md` "Room phase and match phase" and "Resumable matches".

## Room membership

`createLobby(rules, members)` starts in `room`. Capacity must be a positive safe integer or construction throws `RangeError`. Invalid initial settings or member ids throw `TypeError`. Member and alliance ids are nonnegative safe integers. Occupied seats have distinct colours from 0 through `capacity - 1`. Alliances may be shared.

`reconcileLobby(state, members)` only changes a room. Departures free human seats or remove spectators. New members take the first open seats in iteration order, then join the spectators. Existing spectators keep watching until they request a seat. New occupants receive the first unused colour and their zero-based seat index as alliance. `seatOf(state, member)` returns the human seat index or −1.

## Authority and readiness

`reduceLobby(state, host, from, request, rules)` returns the next state or `null` for a rejected request. Host and sender identity come from the channel. Only roster members, including spectators, may act.

| Request in the room | Permission and effect |
|---|---|
| `seat`, `spectate` | Take an open seat or leave one's seat to watch. Moving directly preserves colour and alliance. |
| `team` | Change one's own colour and alliance. Only the host can change an AI seat. Repeating an unchanged choice is rejected. |
| `ai`, `open`, `close` | The host can put an AI in an open seat, change its profile, or open or close any non-human seat, removing any AI there. Profiles must be nonempty strings and pass `isProfile` if supplied. |
| `settings` | Only the host may replace settings. `isSettings` must accept them. |
| `ready` | A seated human sets their own boolean readiness. The request must carry the `host` and `revision` of the setup they saw. Either mismatch rejects the request, including a retry after host migration with the same revision number. |
| `start` | Only the host can start, and only when `startBlocker(state, host, rules)` returns `null`. |

Membership changes, accepted seat, team, AI or settings edits and returning to the room advance `revision` and clear all human readiness. Ready requests leave the revision unchanged.

`startBlocker` returns the first applicable reason in order. `in-match` means the phase is outside the room. `no-player` means no humans or AI occupy seats. `not-ready` means a non-host human is unready. `game-rules` means optional `canStart` refused.

## Match and recovery

`start` freezes the roster in `playing` across disconnects. Only the host may send `finish` to enter `results`, then `back` to re-enter `room`. The game decides the outcome. Reconcile current members on return.

`lobbyStore(channel, rules, resume?)` maintains this state over a channel and handles reconciliation, including on return to the room. Keep one store for the channel lifetime. Recovery on a fresh session takes the original valid `playing` lobby. An invalid recovery setup throws `TypeError`. Replication follows `docs/product/netplay-rooms.md` "Host-authoritative state".

`matchHooks(setup, encode, decodeSeat, confirmReturn)` requires a playing setup or throws `Error`. The game connects these hooks to its scheduler.

- `authorize(from, data)` accepts only a command for the sender's own human seat. `decodeSeat` must return `null` for malformed or system commands. The game also validates local host input.
- `dropCommands` and `returnCommands` encode one takeover or handback for the member's seat, or none for a spectator. Call `returned(member)` on verified return to notify `confirmReturn`. Control changes take effect when the ordered command is applied.
- `pause(from, host, paused)` encodes a pause or resume for the host and returns `null` for other senders.

`applyControl(control, event, delegate)` sets `paused` or updates the `delegated` seat list, calling `delegate(seat, active)` only on transitions. The game saves and restores both fields, supplies the AI and keeps processing ordered control events while paused.

## Chat

`ChatGate(limit, windowMs, maxLength)` requires positive safe integer limits and a finite positive window, otherwise it throws `RangeError`. `accept(member, text, nowMs)` uses receiver-side monotonic milliseconds. It allows at most `limit` accepted messages per sender in `(nowMs - windowMs, nowMs]`. A nonfinite timestamp, muted sender, non-string, blank text or text longer than `maxLength` UTF-16 code units is rejected. Rejections consume no allowance. `mute(member, muted)` keeps the recent history. The game checks membership and routes messages.

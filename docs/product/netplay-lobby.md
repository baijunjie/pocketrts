# Seats and match control

`@pocketrts/net/lobby` and `@pocketrts/net/lobby/core` expose the same roster, request and match controls. The game can drive the network session phases itself or use `@pocketrts/net/lobby/kit` to synchronize the room and handle transitions. See `docs/product/netplay-rooms.md` "Room phase and match phase" and "Resumable matches". These controls start inside a room. For the room list and entering a room, see `docs/product/netplay-room-finder.md` "Attempts".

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
| `seat`, `spectate` | Take an open seat or leave one's seat to watch. Moving directly preserves colour, alliance and seat data. Setting `allowSpectate` to false blocks voluntary spectating but still allows overflow spectators. The default is true. |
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

`connectLobby(channel, rules, options?)` takes a dedicated channel on each peer. Keep one connection throughout the session and use the same Kit version and return mode across the room. Read `state` for the initial view (possibly `null` until the first broadcast), `isHost` for authority and `onChange` for subsequent updates. `onStatus` reports local changes even without a new roster. `resync()` requests a fresh state. `dispose()` closes this channel only and makes further resyncs ineffective.

`options.eligible(member)` defaults to accepting all session members. The host checks eligibility on requests and reconciles the room with eligible members on membership changes, migration and resync. Apply policy changes on every potential host and call `resync()` on the host. While an excluded member remains connected, the Kit blocks starting a match. The game handles removal notices and disconnection. The filter leaves elections and the frozen match roster intact.

#### Requests and receipts

`request(action)` returns a local id. Install `onReceipt` first because it can run synchronously. Each receipt carries `id` and `status` (`accepted` or `rejected`). Read the confirmed roster after a rejection. `canEdit` requires an open, synchronized channel, an eligible local member in the room and no local match. `pending` counts queued and in-flight requests.

The Kit sends one request at a time. A literal supplies complete values. A pure builder `(state, self) => edit` runs at dispatch against the latest confirmed state after earlier requests settle. Only literals may set readiness or change phase. The host checks the sender, permissions, host id and setup revision stamped at dispatch. A rejection includes one `reason`.

| Reason | Meaning |
|---|---|
| `denied` | The host refused the request, including a stale revision or an invalid edit. |
| `invalid` | A builder returned null, failed or attempted a ready or phase action, or sending to the host failed. Immediate exceptions also propagate to the caller. |
| `busy` | There are already 64 outstanding requests, or a ready or phase action would have to wait behind another request. |
| `syncing` | The first confirmed roster is missing or `awaitingHost` is true. |
| `host-changed` | The host left or changed. Outstanding requests are cancelled even if the old host applied one. Recheck the successor's roster before acting. |
| `phase` | A room edit is unavailable or the peer received a non-room state with outstanding requests. |
| `closed` | The connection closed with work outstanding or the request came after closure. |

#### Return modes

Without `options.match`, the game controls session phases. With it, entering `playing` starts the session's match once and calls `match.enter(setup, ticket)` with a separate copy of the frozen setup, exposed as `started`. Repeated broadcasts and host migration do not restart the match. When `match.return` is `automatic` (the default), the shared return to `room` clears `started` and uses a fresh signaling client from `match.signal()`.

With `return: 'individual'`, each peer keeps `started` through results and even after the shared roster returns to the room. Close that peer's match channels and call `backToRoom(freshSignal)` when dismissing the match. The host first requests any remaining `finish` and `back` transitions. A true result consumes the signaling client and clears the local setup. False leaves the client with the caller, including when the channel is closed, no individual match is active or a host transition fails. A denied transition keeps the setup available for retry.

An early returner waits with `waitingForRoom` and cannot edit until the roster returns. If elected host while waiting, it attempts to finish and return the shared match. Seated non-host players must ready up again. Spectators automatically acknowledge the current room revision once back, including after a host change. The host sees `waitingForSpectators` and cannot start until every other spectator acknowledges that revision.

By default the match has no ticket. With `match.resumable` enabled, `ticket` is a promise for that member's private recovery ticket. Open match channels synchronously in `enter` before awaiting the ticket. Rejection means the session failed. On a fresh recovered session, pass the original playing lobby as `options.resume`. The game restores its match directly, without another `enter` callback. An invalid recovery setup throws `TypeError`.

Room eligibility and match recovery are separate. For lockstep, supply the same `mayReturn(id)` policy on all candidate hosts. When driving Core directly, connect the scheduler's verified `returned` notification to the match hook that calls `session.confirmReturn`. The lockstep Kit handles that notification. See `docs/product/netplay-lockstep.md` "Recovering a match" for admission and verification.

### Host-authoritative seats

For a match whose host broadcasts the whole state, `connectSeats(channel, setup, game, options?)` from `@pocketrts/net/lobby/kit` takes its own channel on each original and replacement connection. Use the frozen playing setup throughout the match. A setup outside `playing` throws `Error`. The game retains the private ticket and opens each replacement session.

- The game provides immutable JSON `initial` data, an `isData` validator and a pure `reduce(data, member, action)`. Returning `null` or the same object refuses an action. Each peer rebuilds the local game in `apply(data)`, which can run again for the same data, and computes an integer `checksum()` of the rebuilt game.
- `state` can be `null` until the first broadcast. It carries a revision, game data, the `away` member IDs without control and the subset `connected` with restored links. `onChange` reports subsequent states. `status(member)` distinguishes `offline`, `verifying` and `active`. An active spectator still has no seat.
- `canAct` requires an open channel, a local active human seat and authority to advance. `request(action)` returns false otherwise. True means submitted. The host can still reject an action, including one arriving after loss of authority. Only an authorized host can call `update(next)` successfully. The game receives the current data and away list and decides how to play for absent members.
- A returning member stays in `away` while it rebuilds and reports its checksum for the received revision. If the host no longer has that comparison, the client requests fresh state and retries automatically. The host reports `checked` with the member, revision and result. It confirms a matching return with the session and removes the member from `away` only while still authorized and the member remains eligible and connected. Every candidate host must use the same `mayReturn(member)` policy, which defaults to allowing everyone.
- `onEvent` reports `away` and `returned` transitions. A `refused` event leaves the computer or other stand-in in control. The reasons are `mismatch` for a different checksum, `denied` for policy refusal and `unavailable` for missing host authority. Call `retry()` to request fresh state and try again. A pending claim is renewed when the host changes. `dispose()` closes only this channel.

### Ordered match controls

`matchHooks(setup, encode, decodeSeat, confirmReturn, numbering?)` requires a playing setup or throws `Error`. The default `seat` numbering uses roster indices. With `occupied`, humans and AI are numbered consecutively from zero in roster order, skipping open and closed seats. The game connects these hooks to its scheduler.

- `authorize(from, data)` accepts only a command for the sender's own human seat. `decodeSeat` must return `null` for malformed or system commands. The game also validates local host input.
- `dropCommands` and `returnCommands` encode one takeover or handback for the member's seat, or none for a spectator. Call `returned(member)` on verified return to notify `confirmReturn`. Control changes take effect when the ordered command is applied.
- `pause(from, host, paused)` encodes a pause or resume for the host and returns `null` for other senders.

`applyControl(control, event, delegate)` sets `paused` or updates the `delegated` seat list, calling `delegate(seat, active)` only on transitions. The game saves and restores both fields, supplies the AI and keeps processing ordered control events while paused.

## Chat

`ChatGate(limit, windowMs, maxLength)` requires positive safe integer limits and a finite positive window, otherwise it throws `RangeError`. `accept(member, text, nowMs, sequence?)` uses receiver-side monotonic milliseconds. It allows at most `limit` accepted messages per sender in `(nowMs - windowMs, nowMs]`. An invalid member id, nonfinite timestamp, muted sender, non-string, blank text or text longer than `maxLength` UTF-16 code units is rejected. Rejections consume no allowance. `mute(member, muted)` keeps the recent history. The game checks membership and routes messages.

On an ordered channel, supply a nonnegative safe integer `sequence` increasing per sender. A repeated or lower number is rejected even after the rate window expires. A new sequence number is consumed even when the message then fails the text, mute or rate check. Omitting it disables replay checks for that message.

When a replacement ordered channel starts its sequence at zero, `restartSequence(member)` clears only that sender's sequence history. The mute setting and rate window carry across the connection change.

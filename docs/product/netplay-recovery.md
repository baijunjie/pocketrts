# Recovery across connections

`MatchRecovery` from `@pocketrts/net` coordinates one peer's attempts to regain a seat in a resumable match. The application decides when recovery is allowed, stores its ticket, restores the simulation and handles the user interface. The single-attempt and host verification rules are in `docs/product/netplay-rooms.md` "Resumable matches".

## Tracking a seat

- A new coordinator is `idle`. `track(session, ticket)` marks a seat `active`. It supersedes a pending attempt and closes a different session still being restored. The application keeps responsibility for a previous active session.
- `resume(ticket)` starts recovery from a snapshot, for example after a page reload. It returns false while a ticket is already tracked and otherwise returns true on starting. Starting without snapshot support throws `Error`.
- `lost(session, { retained = false, transient = true })` closes the current session and chooses the next source. It returns false for repeated or outdated reports. Losing an active session starts recovery without counting a failure.
- `finish()` forgets the ticket and returns to `idle`, leaving any connected session open for the caller. `cancel()` also closes that session. Both stop scheduled work and abort a pending connection. A superseded connection arriving late is closed and obsolete restoration results are ignored.

## Connecting and restoring

Pass `open`, `attach` and `failed` to the constructor. While `connecting`, `open(ticket, signal)` makes one attempt with fresh dependencies. Each successful connection enters `restoring` and calls `attach(session, source)`. Open the session's channels before awaiting further work. Returning or resolving `false` reports a refusal of this source. Other successful results leave the coordinator waiting for verification.

Call `returned(session)` on the verified return event for this peer. With lockstep this is the scheduler's ordered return. With host-authoritative state it is the `returned` event from `connectSeats`. The call returns true once for the current restoring session, makes the seat `active` and clears the failure count. Host confirmation remains separate, as described in `docs/product/netplay-lobby.md` "Host-authoritative seats" and "Ordered match controls".

`snapshot` support defaults to true. The next `source` depends on what was lost.

| Situation | Next source |
|---|---|
| Active session lost with `retained: true` | `retained`, using the local world. An unsuccessful connection attempt leaves that choice intact. |
| Active session lost without a usable world | `snapshot` if available. |
| Retained world refused or its connection lost before verification | `snapshot` if available. With snapshots disabled, another retained attempt requires both `retained: true` and `transient: true` on that loss. |
| Snapshot connection lost before verification | Another `snapshot` only for a transient loss. |

A loss without a usable next source ends in `unrecoverable`.

## Retry timing and failure

`onStatus` can run synchronously. Read `stage`, `source`, `failures`, `reason` and `retryInMs` on each notification. The remaining delay is zero outside `waiting`. `retry()` skips the wait and returns true only in that stage.

A retryable `ResumeError` (`duplicate`, `unavailable`, `link` or `timeout`) records its reason. A connection clears that reason. Retryable connection failures and losses during restoration count towards the same consecutive failure limit. Connecting alone leaves that count intact.

| Option | Default | Rule |
|---|---|---|
| `retryMs` | 500 | Positive finite delay after the first failure. Each further failure doubles the delay. |
| `maxRetryMs` | 15,000 | Finite cap on backoff, at least `retryMs`. |
| `minGapMs` | 1,000 | Nonnegative finite minimum interval from a successful recovery connection to the next automatic attempt. This can extend the wait. |
| `maxFailures` | `Infinity` | Positive safe integer or `Infinity`. Reaching the limit ends in `exhausted`. |

Invalid options throw `RangeError`. `expired`, `version` and `game` end recovery immediately. A current attempt reporting `cancelled`, another unexpected connection error or a thrown or rejected restoration ends in `error`.

Terminal failure clears the ticket, counters and timers and closes the recovery session. The coordinator enters `failed` and calls `failed(reason, error?)` once unless the status handler has already moved on. Explicit cancellation and finishing never call this callback. Either `track` or `resume` can start again after failure.

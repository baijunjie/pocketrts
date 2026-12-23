# @pocketrts/lockstep-demo

This private workspace app demonstrates [`@pocketrts/lockstep`](../../packages/lockstep) in the browser using TypeScript and Vite. One visitor plays three independent clients on one page, breaks one, and brings it back. The network runs in the page. Client A steps synchronously with `connectMatch`. B and C use `connectAsyncMatch` and deliver each batch on the next virtual clock step. All three use the same turn protocol, recovery and checksums. `@pocketrts/net` is not involved; it has its own demo, [`apps/netplay-demo`](../netplay-demo).

## Try it

1. Pick a client. Tap its field, or focus it and use the arrow keys, to steer its ship.
2. Press **Cut the network**. The client goes offline and the computer takes its seat.
3. Press **Reconnect**. The client is connected at once, but the computer keeps the seat while missed frames are replayed.
4. Once the host has compared a checksum, control goes back to the player. The six steps and the event log follow along. **Slow motion** makes them easier to watch.

Each panel shows what that client itself holds: its connection, who controls its seat, its frame and its checksum against the host's. Also available: added latency, a freeze, a corrupted world (dropped as diverged, or refused on return and then recovered from a snapshot), withdrawing the right to return, cutting off the host, and **Reset**.

The ship world is deliberately trivial and integer-only. The timeouts are shorter than the package defaults so every outcome shows within seconds.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/lockstep-demo dev        # http://localhost:5183
pnpm --filter @pocketrts/lockstep-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/lockstep-demo typecheck
CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/lockstep-demo e2e
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.

## Files

| Path | Role |
|------|------|
| `index.html`, `src/style.css` | Page shell and styles; the shared demo layout comes from [`apps/demo-theme.css`](../demo-theme.css) |
| `src/network.ts` | The simulated room: a virtual clock, ordered links with latency, faults, host choice and replacement connections |
| `src/lab.ts` | Creates the clients and drives their worlds and recovery through `connectMatch` or `connectAsyncMatch`. The package's tests also use it. |
| `src/simulation.ts` | Implements `MatchSimulation` for the lab by running queued slots and delivering checksums on its virtual clock. |
| `src/world.ts` | The deterministic ship world, its save format, and the command codec |
| `src/main.ts` | Panels, controls, event log and render loop. Configures client A to run synchronously and clients B and C to run in batches. |
| `vite.config.ts` | Port 5183 and source-condition resolution of the workspace package |
| `scripts/e2e.mjs` | End-to-end check in a real Chrome (below) |

## End-to-end check

`scripts/e2e.mjs` drives a real Chrome through `playwright-core` against a Vite dev server it starts on a free port; it needs no other service. It checks equal checksums, a cut client covered by the computer, connected without control, control after the check, a diverged world refused and then recovered from a snapshot, a barred client, a replaced host returning as a guest, a client dropped for diverging, latency with a short freeze, tap and keyboard use, and no sideways scrolling on phones or right to left. It stops everything it started before exiting.

- `CHROME_PATH` (required): a Chrome or Chromium executable. A separate browser instance is launched; open windows are not touched.
- `E2E_OUT`: where screenshots go (default: a `pocketrts-lockstep-e2e` folder in the system temp directory).
- `HEADED=1`: show the browser window.

It is not part of `pnpm test`.

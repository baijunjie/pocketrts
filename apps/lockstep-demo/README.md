# @pocketrts/lockstep-demo

Interactive browser demo of [`@pocketrts/lockstep`](../../packages/lockstep) (private workspace package, plain TypeScript with Vite, no framework). One page and no server: three simulated players run one match in the same tab, each with its own `Lockstep`, its own world and its own view of the room, linked by an in-memory network. `@pocketrts/net` is not involved (it has its own demo, [`apps/netplay-demo`](../netplay-demo)); the scheduler needs only a `send` hook and to be told about membership changes, which a small stand-in for the room and connection layer provides.

What it shows:

- Every player moves its own ship on a small field by clicking it (or by the autopilot), and all three worlds stay identical: each card shows the slot, the world checksum, and the last checksum the player reported to the host.
- Per-player latency: with a slow player the worlds still match checksum for checksum.
- **Freeze** (the player stops running and handling messages, as a busy or background page): the others halt and wait, then drop it for stalling; a short freeze is caught up without a drop; after thawing, a dropped player learns why. A frozen host that the others replaced leaves as `frozen` once thawed instead of playing on alone.
- **Cut off** (the player's links close, as when the network drops): the player leaves and the others carry on.
- **Desync** (the player's world is corrupted): the host notices the differing checksum and drops the player. Not offered on the host, whose checksum is the reference.
- A frozen or lost host is replaced by the next player (host migration).
- An event log of the host's verdicts and of what each player drops.

The ship world is deliberately trivial and integer-only; the page is about the scheduler. The timeouts are shorter than the package defaults so every outcome shows within seconds.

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
| `src/sim.ts` | `Match` and `Peer`: the simulated players, the in-memory network (per-pair in-order delivery with latency), the stand-in room layer (membership, links closing, host change), and the freeze, cut-off and desync controls. It creates and drives every `Lockstep` |
| `src/world.ts` | The deterministic ship world (`World`) and the command codec and `Command` type |
| `src/main.ts` | One card per player (field, state, controls), the event log, the autopilot and the render loop |
| `vite.config.ts` | Port 5183 and source-condition resolution of the workspace package |
| `scripts/e2e.mjs` | End-to-end check in a real Chrome (below) |

## End-to-end check

`scripts/e2e.mjs` drives a real Chrome through `playwright-core` against a Vite dev server it starts on a free port; it needs no other service. It runs twelve checks, each from a fresh match: equal checksums while ships move, equal checksums under added latency and after lowering it, a desynced player dropped, a frozen player waited for and then dropped, the dropped player learning why once thawed, a short freeze caught up, a frozen host replaced, the replaced host leaving once thawed, a cut-off player leaving, and no sideways scrolling at phone width. It stops everything it started before exiting.

- `CHROME_PATH` (required): a Chrome or Chromium executable. A separate browser instance is launched; open windows are not touched.
- `E2E_OUT`: where screenshots go (default: a `pocketrts-lockstep-e2e` folder in the system temp directory).
- `HEADED=1`: show the browser window.

It is not part of `pnpm test`.

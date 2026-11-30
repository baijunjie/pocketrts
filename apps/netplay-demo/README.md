# @pocketrts/netplay-demo

Minimal browser demo of the Pocket RTS netplay layer (private workspace package, plain TypeScript with Vite, no framework). Use it as the reference for wiring a new game onto [`@pocketrts/net`](../../packages/net) and [`@pocketrts/lockstep`](../../packages/lockstep).

What it shows:

- Hosting a room (optional password, the room sizes the service allows for the game; until it tells, the page offers 2, 3, 4, 6 or 8), the list of rooms on the same network, joining by room code or from the list.
- The member list with the host marked; the host migrates when the host's page closes.
- Chat over a `channels()` sub-channel.
- Host-authoritative room state with `HostState`: a room title only the host may change, a ready flag per member, and the start of the match.
- A deterministic counter run by `Lockstep`: every member presses `+1` / `×2`, and every page shows the same count and running checksum.
- The demo's own English text for every reason code, including a system chat line when the host's room cannot be listed (`onRegisterFailed`).

## Run

From the repository root, after `pnpm install`, in two terminals:

```sh
pnpm --filter @pocketrts/signal dev          # signaling service, ws://localhost:8787/<game>, game "demo" registered
pnpm --filter @pocketrts/netplay-demo dev    # page, http://localhost:5180
```

Open `http://localhost:5180/` in one tab. Create a room in Player A and enter its code in Player B. To play across windows or devices, use **Open a single client** or go directly to `/client.html` on each device. For LAN access, start Vite with `pnpm --filter @pocketrts/netplay-demo dev --host 0.0.0.0` and use the computer’s LAN address in the URL. By default each client connects to port 8787 on that host.

Other commands:

```sh
pnpm --filter @pocketrts/netplay-demo build      # typecheck + production build into dist/
pnpm --filter @pocketrts/netplay-demo typecheck
CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/netplay-demo e2e
```

## Configuration

| Variable | Default | Meaning |
|----------|---------|---------|
| `VITE_SIGNAL_URL` | `ws://<page host>:8787` | Signaling service base address; the client connects to `${VITE_SIGNAL_URL}/<game>` |
| `VITE_GAME` | `demo` | Game id; the service must serve it, otherwise the lobby shows the demo's `game` text and disables creating and joining |
| `VITE_BUILD_VERSION` | `dev` in the dev server; in `build`, a hash of this app's `src/`, the sources of `packages/net` and `packages/lockstep`, and `pnpm-lock.yaml` | Only pages with the same version share a room |

The default game id `demo` is registered by default on the Node signaling service.

## Files

| Path | Role |
|------|------|
| `index.html` | Playground entry point with one iframe per player and a link to the standalone client |
| `src/playground.ts`, `src/playground.css` | Fit each iframe to its client content and lay out the panels side by side on wide screens or stacked on narrow screens |
| `client.html` | Single-client entry point used by both player panels and standalone windows |
| `src/config.ts` | The `NetConfig` built from the variables above |
| `src/main.ts` | Lobby and room pages: room list, create / join, channels `room` (`HostState`), `chat` and `lockstep` |
| `src/counter.ts` | The lockstep counter: `Lockstep` on the `lockstep` channel, `LockstepQueue` with a text codec, `authorize`, `dropCommands`, the frame loop with `frameSteps` and checksums |
| `src/text.ts` | English text for `JoinReason`, `CloseReason` and `SelfDropReason` codes, and for a failed room registration |
| `vite.config.ts` | Vite build entries for the playground and standalone client, source-condition resolution of the workspace packages, and the build version hash |
| `scripts/e2e.mjs` | End-to-end check in a real Chrome (below) |

## End-to-end check

`scripts/e2e.mjs` drives a real Chrome through `playwright-core`. It starts the Node signaling service and a Vite dev server on free ports. On the playground, it creates and joins a room across the two panels, sends chat messages, and compares the counter and checksums. It checks desktop and mobile panel layout and captures screenshots at both widths.

Using the standalone client in three isolated browser contexts, it checks: hosting with a password, the room list, joining by code, a wrong password refused, joining from the list, chat both ways, `HostState` changes seen alike, host migration after the host's page closes, the lockstep counter showing the same count and checksum on both remaining pages, room sizes following the service limits, the name field locked in a room, leaving shown as a notice rather than an error, a long default room name cut to fit, and (on a second dev server built with `VITE_GAME`) a page whose game the service does not serve. It stops everything it started before exiting.

- `CHROME_PATH` (required): a Chrome or Chromium executable. A separate browser instance is launched; open windows are not touched.
- `E2E_OUT`: where screenshots go (default: a `pocketrts-netplay-e2e` folder in the system temp directory).
- `HEADED=1`: show the browser windows.

It is not part of `pnpm test`.

## Limits of the demo

- After the counter starts there is no way back to the room; leave and create a new room.
- The room code is only known to the host (`RoomSession.code`); other members cannot show it.
- No TURN server: devices that cannot link directly fail to join with `link`.

# @pocketrts/netplay-demo

Browser demo of the Pocket RTS netplay layer (private workspace package, plain TypeScript with Vite, no framework). Use it as the reference for wiring a new game onto [`@pocketrts/net`](../../packages/net). The lockstep simulation of [`@pocketrts/lockstep`](../../packages/lockstep) has its own demo, [`apps/lockstep-demo`](../lockstep-demo).

The page has two views:

- **Simulated network** (default, `#simulated`): three clients on one page, with no service and no connection outside it. Rooms, elections, private tickets and checks are the real package code on the signaling core of [`apps/signal`](../signal); only the sockets and direct links are simulated.
- **Real WebRTC** (`#webrtc`): two clients in iframes that connect through a signaling service. The frames load only when this view is opened.

## Try the simulated network

1. Pick a client, send a message, press **Ready** on a panel, or let the host leave the room to see the next client take over.
2. Press **Get ready and start**. **Advance** moves a client's own piece.
3. Press **Cut the network**. The computer plays the seat.
4. Press **Reconnect**. The client returns with its private ticket and gets control only after the host has compared its checksum. With **Rebuild its game wrongly**, or without **May return to its seat**, it is connected but refused.
5. Cut off the host to see an election. The signaling service names a new host only when the old lease ends, after up to about 15 seconds.

The real clients also show hosting with a password, the room list, room sizes offered by the service, chat through `ChatGate`, a shared title and ready flags through `connectLobby`, host migration, and the demo's own English text for every reason code.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/netplay-demo dev    # page, http://localhost:5180
```

The real clients also need the signaling service, in a second terminal:

```sh
pnpm --filter @pocketrts/signal dev          # ws://localhost:8787/<game>, game "demo" registered
```

Then open `http://localhost:5180/#webrtc`. Create a room in Player A and enter its code in Player B; press **Leave** in Player A to see the host move to Player B. To play across windows or devices, use **open a single client** or go directly to `/client.html` on each device. For LAN access, start Vite with `pnpm --filter @pocketrts/netplay-demo dev --host 0.0.0.0` and use the computer’s LAN address in the URL. By default each client connects to port 8787 on that host.

Other commands:

```sh
pnpm --filter @pocketrts/netplay-demo build      # typecheck + production build into dist/
pnpm --filter @pocketrts/netplay-demo typecheck
pnpm --filter @pocketrts/netplay-demo test
CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/netplay-demo e2e
```

## Configuration

| Variable | Default | Meaning |
|----------|---------|---------|
| `VITE_SIGNAL_URL` | `ws://<page host>:8787` | Signaling service base address; the client connects to `${VITE_SIGNAL_URL}/<game>` |
| `VITE_SIGNAL_TURNSTILE_SITE_KEY` | unset | Public Turnstile site key for a ticket-protected signaling service. The official homepage build provides it by default. |
| `VITE_GAME` | `demo` | Game id; the service must serve it, otherwise the lobby shows the demo's `game` text and disables creating and joining |
| `VITE_BUILD_VERSION` | `dev` in the dev server; in `build`, a hash of this app's `src/`, the sources of `packages/net`, and `pnpm-lock.yaml` | Only pages with the same version share a room |

The default game id `demo` is registered by default on the Node signaling service.

## Files

| Path | Role |
|------|------|
| `index.html` | Playground entry point with both views and a link to the standalone client |
| `src/memoryNetwork.ts` | The simulated sockets and direct links, with latency and cuts, around the signaling core |
| `src/simulation.ts` | The three simulated clients, from room to match and back, without DOM: `connectLobby`, `connectSeats`, `resumeMatch` |
| `src/race.ts` | The race rules, simulation step, validation and checksum shared by the three clients |
| `src/simulated.ts` | Panels, controls and event log of the simulated view |
| `src/playground.ts`, `src/playground.css` | Switch views, load each iframe on demand and fit it to its client content, and lay out the page |
| `client.html` | Single-client entry point and verification widget mount for both player panels and standalone windows. |
| `src/config.ts` | Builds the `NetConfig` and wires up the optional browser ticket provider. |
| `src/main.ts` | Handles verification and room discovery, connects the `room` channel through `connectLobby` and filters the `chat` channel with `ChatGate`. |
| `src/text.ts` | English text for `JoinReason` and `CloseReason` codes, and for a failed room registration |
| `vite.config.ts` | Vite build entries for the playground and standalone client, source-condition resolution of the workspace packages, and the build version hash |
| `tests/simulation.test.ts` | Checks signaling cleanup after failed or cancelled connections and guards the race against nondeterministic operations |
| `scripts/e2e.mjs` | End-to-end check in a real Chrome (below) |

## End-to-end check

`scripts/e2e.mjs` drives a real Chrome through `playwright-core`. It starts the Node signaling service and a Vite dev server on free ports. In the simulated view it checks chat, readiness and start, a cut client covered, refused and returned, a replaced host, a host leaving the room, reset, narrow and right-to-left layouts, and that nothing connects outside the page. In the WebRTC view it creates and joins a room across the two panels, sends a chat message, toggles a ready flag, and has Player A leave so Player B becomes the host. It checks desktop and mobile panel layout and captures screenshots at both widths.

Using the standalone client in three isolated browser contexts, it checks: hosting with a password, the room list, joining by code, a wrong password refused, joining from the list, chat both ways, `HostState` changes seen alike, host migration after the host's page closes, room sizes following the service limits, the name field locked in a room, leaving shown as a notice rather than an error, a long default room name cut to fit, and (on a second dev server built with `VITE_GAME`) a page whose game the service does not serve. It stops everything it started before exiting.

- `CHROME_PATH` (required): a Chrome or Chromium executable. A separate browser instance is launched; open windows are not touched.
- `E2E_OUT`: where screenshots go (default: a `pocketrts-netplay-e2e` folder in the system temp directory).
- `HEADED=1`: show the browser windows.

It is not part of `pnpm test`.

## Limits of the demo

- The room code is only known to the host (`RoomSession.code`); other members cannot show it.
- No TURN server: devices that cannot link directly fail to join with `link`.

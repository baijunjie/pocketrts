# @pocketrts/signal

Signaling service shared by Pocket RTS games (private workspace package). It only does matchmaking:

- keeps the room list of each network (devices with the same public address count as one LAN, and the lobby lists only rooms on the caller's network),
- hands out room codes and checks room passwords (stored as salted hashes),
- passes WebRTC handshake messages between a joiner and the room's host.

It never relays match data: members connect to each other directly (see [`@pocketrts/net`](../../packages/net)). The wire protocol is `@pocketrts/net/protocol`.

Several games share one deployment. Each game has its own lobby: its own room table, room codes, network lists and limits. A client connects to `${signalUrl}/${game}`, and rooms of one game are invisible to every other game.

## Why matchmaking only, and the constraints not to break

The goal is the lowest possible footprint on the free Cloudflare plan. An estimate from Cloudflare's published pricing (not a measurement): matchmaking costs about 2–3 requests per player joining, so the free daily allowance of 100,000 requests covers about 30,000 joins a day; relaying a whole match would cost about 230 GB-s of Durable Object duration per match, so the free allowance would last about 50 matches a day. Therefore:

- Each game's rooms live in one Durable Object (`Lobby`, one per game via `idFromName(game)`), not one per room. Connections are accepted with the WebSocket hibernation API, so an idle object is evicted and costs no duration.
- Client heartbeats (`ping`) are answered by the runtime's auto-response (`pong`) without waking the object.
- Once a match starts, members disconnect from the signaling service; match data only flows over their direct links.

Any change must keep these properties:

- No timers or alarms in the Durable Object (they prevent hibernation).
- Nothing whose cost grows with message count, above all never relaying match messages through the service.
- Room and connection state lives in WebSocket attachments (`ConnState`), so an evicted object can rebuild with `restore()`. SQLite records ticket redemptions only.

## Layout

| Path | Role |
|------|------|
| `src/core.ts` | `SignalCore`: input "connection opened (`open`) / message (`message`) / closed (`close`)", output the messages to send and connections to close (`Effect`). One core per game, with `limits?: Partial<GameLimits>`. `restore`, `takeDirty`, `parse`, `normalizeCode`, `resolveLimits` |
| `src/games.ts` | Shared game registry types, validation and URL path lookup. |
| `src/netKey.ts` | Network key from a client address (IPv4: whole address; IPv6: first 64 bits) |
| `src/sha256.ts` | Synchronous SHA-256 for password hashes (the core stays synchronous; Web Crypto is async only) |
| `src/node/server.ts` | Node entry: `createSignalServer({ games, trustProxy })`, one core per game; unknown games are upgraded and closed at once with `CLOSE.game` |
| `src/node/config.ts`, `src/node/main.ts` | Node command line: registry from `--games` / `SIGNAL_GAMES`, `PORT`, `HOST`, `TRUST_PROXY` |
| `src/worker/index.ts` | Cloudflare Workers entry routes ticket requests and admits WebSocket connections to each game's `Lobby` Durable Object. |
| `.env` | The committed game registry, limits and allowed page origins for the Worker. |
| `src/worker/config.ts` | Validates the bundled game registry and supplies it to the Worker. |
| `scripts/worker-env.ts`, `scripts/run-worker.mjs` | Read the public registry and pass it to Wrangler for bundling into the Worker. |
| `src/worker/tickets.ts` | Verifies Turnstile challenges, signs and validates connection tickets, and records their redemption. |
| `wrangler.jsonc` | Cloudflare Workers deployment configuration and the `LOBBY` binding. |
| `tsconfig.json`, `tsconfig.node.json`, `tsconfig.worker.json`, `tsconfig.test.json` | Typecheck configurations: core (plain ES2022), Node entry (Node types), Workers entry (Workers types), tests |

## Game registry

`GamesConfig` maps a game id to that game's limits. An unregistered or invalid game id receives HTTP 404 on the Worker, before a Durable Object sees the request. The client learns this from the ticket endpoint. The Node service accepts the upgrade and closes it with `CLOSE.game` (4003). The WebSocket game id is the last non-empty path segment, so the service can sit under a base path or accept a trailing slash.

```json
{
  "demo": {},
  "pocket-war": { "maxPlayers": 8, "minPlayers": 2, "roomsPerNet": 8 },
  "duel": { "maxPlayers": 2, "roomsPerNet": 4 }
}
```

| Limit | Default | Meaning |
|-------|---------|---------|
| `maxPlayers` | 8 | Largest room size a host may ask for (`host.max`); outside `minPlayers`..`maxPlayers` hosting is refused with reason `limits`, the connection stays |
| `minPlayers` | 2 | Smallest room size a host may ask for |
| `roomsPerNet` | 8 | Rooms allowed per network key; extra hosting is refused with reason `rooms`, the connection stays |

Missing fields use the defaults (`DEFAULT_GAME_LIMITS`). The service answers every `hello` with the game's resolved limits (`{ t: 'limits', limits }`), so clients do not need to hard-code them. Every limit must be a positive integer and `minPlayers` must not exceed `maxPlayers`. The Node entry validates outside input at startup. The Worker validates its bundled registry when the module loads. Global transport limits in `LIMITS` apply to every game.

- Node entry: `--games <file>` (a JSON file) or the `SIGNAL_GAMES` environment variable (JSON). `--games` wins when both are given. With neither, the development default `{"demo":{}}` is used.
- Worker: `SIGNAL_WORKER_GAMES` in [`.env`](.env) supplies the committed registry and each game's allowed page origin. [`.env.example`](.env.example) shows the format. The build embeds the registry into the Worker bundle.

## Run locally

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/signal dev                                   # Node, ws://localhost:8787/<game>, games {"demo":{}}
pnpm --filter @pocketrts/signal dev --games games.json                # registry from a file
SIGNAL_GAMES='{"demo":{},"duel":{"maxPlayers":2}}' pnpm --filter @pocketrts/signal dev
pnpm --filter @pocketrts/signal dev:worker                            # Workers runtime via wrangler dev, http://localhost:8787 (no login needed)
pnpm --filter @pocketrts/signal test
pnpm --filter @pocketrts/signal typecheck                             # core, Node entry, Workers entry and tests
pnpm --filter @pocketrts/signal build                                 # typecheck + bundle the Worker into dist/ (wrangler deploy --dry-run)
```

Node entry environment: `PORT` (default 8787), `HOST` (default `0.0.0.0`, so other devices on the LAN can connect: use the computer's LAN address, such as `ws://192.168.1.20:8787/demo`, on phones), `TRUST_PROXY=1` to take the client address from the first `X-Forwarded-For` entry (only behind a trusted reverse proxy). `dev:worker` passes extra arguments to `wrangler dev`, such as `--port 8788`.

`dev`, `dev:worker`, `build` and `deploy` resolve `@pocketrts/net/protocol` from its TypeScript sources (the `@pocketrts/source` export condition; for wrangler through `WRANGLER_BUILD_CONDITIONS`), so `packages/net` does not need to be built first.

## Deploy to Cloudflare

Cloudflare Workers Builds watches `baijunjie/pocketrts` on `main` for production releases of `pocketrts-signal`. It runs the build and deploy commands from the repository root. The service runs on a plan that supports SQLite-backed Durable Objects, including Workers Free.

1. Set the game registry in `apps/signal/.env`. Register each game's exact HTTPS origin and add its hostname to a managed Turnstile widget.
2. Configure only the secrets listed in `apps/signal/.env.secret.example` under the Worker's Cloudflare runtime variables and secrets. Keep the actual values in Cloudflare. The public registry ships with the Worker and the public Turnstile site key ships with the browser client.
3. Configure `pnpm --filter @pocketrts/signal run deploy` as the deploy command for the production branch.
4. Each browser client passes the public widget site key to `turnstileSignalTicket(siteKey)` as `NetConfig.getSignalTicket`, alongside its existing `signalUrl` and `game`.
5. Check with two devices: host a room, join it by code, exchange a message.

The Worker always requires a ticket. To exercise authentication locally, copy `.env.secret.example` to the ignored `.env.secret` in `apps/signal`, fill it with development credentials, and run `pnpm --filter @pocketrts/signal run dev:worker --env-file .env.secret`. Use a matching origin and site key in your local checkout. Use the Node service for ordinary local development and LAN play.

The Worker name is `pocketrts-signal`. Pocket War's existing service `pocket-war-signal` is a separate deployment: do not rename this Worker to it or deploy over it.

To add or remove a game, update the committed Worker registry and deploy again. Hosts register their rooms again after reconnecting. Removing a game returns HTTP 404 for new ticket and upgrade requests to its lobby.

## Costs

Estimates from Cloudflare's published pricing, not measurements; check the current Workers and Durable Objects pricing before relying on them.

- A protected connection uses a Worker request for the ticket and another for the WebSocket upgrade. The accepted upgrade also reaches the Durable Object. Incoming WebSocket messages count at a reduced ratio, and automatic heartbeat responses do not wake the object.
- Ticket redemption writes a short-lived row to the lobby's SQLite storage. The next redemption clears expired rows. Room state lives in the WebSocket attachments.
- Duration: hibernated objects are not billed. Objects are only awake while handling a message, so duration stays far below the free allowance in normal use.
- A request for an unregistered game returns HTTP 404 from the Worker without waking a Durable Object. The `limits` answer to `hello` is an outgoing message and does not count as a request.
- More games add no fixed cost: each game's Durable Object only exists while it has connections and sleeps between messages.
- Beyond the free plan, the Workers Paid plan (5 USD a month) raises the allowances; at this service's footprint that is unlikely to be needed.

## Differences from Pocket War's service

Ported from Pocket War's `server/signal`. Changes include several games per deployment, one Durable Object per game, configurable game limits returned by `hello`, mandatory Worker tickets, and the `createSignalServer` Node entry for tests over real sockets. Out-of-range room sizes and invalid text fields are refused without disconnecting. Out-of-range updates are dropped. A new host request withdraws the previous room before checking the request.

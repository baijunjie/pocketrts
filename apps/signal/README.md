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
- All state stays on the connections (`ConnState` in each WebSocket attachment), so an evicted object can rebuild with `restore()`; no storage writes.

## Layout

| Path | Role |
|------|------|
| `src/core.ts` | `SignalCore`: input "connection opened (`open`) / message (`message`) / closed (`close`)", output the messages to send and connections to close (`Effect`). One core per game, with `limits?: Partial<GameLimits>`. `restore`, `takeDirty`, `parse`, `normalizeCode`, `resolveLimits` |
| `src/games.ts` | Game registry: `GamesConfig`, `parseGames` (validation), `gameFromPath`, `resolveGame` |
| `src/netKey.ts` | Network key from a client address (IPv4: whole address; IPv6: first 64 bits) |
| `src/sha256.ts` | Synchronous SHA-256 for password hashes (the core stays synchronous; Web Crypto is async only) |
| `src/node/server.ts` | Node entry: `createSignalServer({ games, trustProxy })`, one core per game; unknown games are upgraded and closed at once with `CLOSE.game` |
| `src/node/config.ts`, `src/node/main.ts` | Node command line: registry from `--games` / `SIGNAL_GAMES`, `PORT`, `HOST`, `TRUST_PROXY` |
| `src/worker/index.ts` | Cloudflare Workers entry: routes `/<game>` to that game's `Lobby` Durable Object; unknown games are upgraded and closed at once with `CLOSE.game` in the Worker |
| `wrangler.jsonc` | Workers configuration (`name: "pocketrts-signal"`, the `LOBBY` binding, `vars.GAMES`) |
| `tsconfig.json`, `tsconfig.node.json`, `tsconfig.worker.json`, `tsconfig.test.json` | Typecheck configurations: core (plain ES2022), Node entry (Node types), Workers entry (Workers types), tests |

## Game registry

`GamesConfig` maps a game id to that game's limits. It is an allowlist: a WebSocket upgrade to a game that is not listed, or to a path whose last segment is not a valid id (`GAME_ID`: lowercase letters, digits and hyphens, 1–32 characters, not starting with a hyphen), is accepted and closed at once with close code 4003 (`CLOSE.game`). Browsers cannot read the HTTP status of a refused upgrade, so a close code is the only way the client can tell an unserved game from a network failure and stop reconnecting. The Worker does this itself, without reaching a Durable Object. The game id is the last non-empty path segment, so the service may sit under a base path, and a trailing slash is fine.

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

Missing fields use the defaults (`DEFAULT_GAME_LIMITS`). The service answers every `hello` with the game's resolved limits (`{ t: 'limits', limits }`), so clients do not need to hard-code them. Every limit must be a positive integer and `minPlayers` must not exceed `maxPlayers`; an invalid registry stops the Node entry at startup and makes the Worker answer upgrades with HTTP 500. Global transport limits (message size and rate, password tries, text length; `LIMITS`) are the same for every game.

- Node entry: `--games <file>` (a JSON file) or the `SIGNAL_GAMES` environment variable (JSON). `--games` wins when both are given. With neither, the development default `{"demo":{}}` is used.
- Worker: `vars.GAMES` in `wrangler.jsonc`, a JSON string, parsed once per isolate.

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

Deployment is done by hand by the repository owner; nothing in the repository deploys automatically. The free Workers plan is enough (SQLite-backed Durable Objects are available on it).

1. `pnpm --filter @pocketrts/signal exec wrangler login` and sign in with your Cloudflare account.
2. Edit `vars.GAMES` in `apps/signal/wrangler.jsonc` to list the games to serve, for example `"{\"pocket-war\":{},\"duel\":{\"maxPlayers\":2}}"`.
3. `pnpm --filter @pocketrts/signal deploy`. The service is published as `https://pocketrts-signal.<subdomain>.workers.dev`.
4. Configure each game's client with `signalUrl: "wss://pocketrts-signal.<subdomain>.workers.dev"` and its game id; the client connects to `wss://…/<game>`.
5. Check with two devices: host a room, join it by code, exchange a message.

The Worker name is `pocketrts-signal`. Pocket War's existing service `pocket-war-signal` is a separate deployment: do not rename this Worker to it or deploy over it.

To add or remove a game later, change `vars.GAMES` and deploy again. A deploy restarts the Durable Objects: connected clients are disconnected and reconnect, and rooms are registered again by their hosts. Removing a game refuses new connections to it with close code 4003.

## Costs

Estimates from Cloudflare's published pricing, not measurements; check the current Workers and Durable Objects pricing before relying on them.

- Free plan: 100,000 requests a day. Each WebSocket upgrade is one Worker request plus one Durable Object request; incoming WebSocket messages are billed as Durable Object requests at a reduced ratio; heartbeats are answered by the auto-response without waking the object. A player hosting or joining costs about 2–3 requests, so the free plan covers on the order of 30,000 joins a day across all games.
- Duration: hibernated objects are not billed. Objects are only awake while handling a message, so duration stays far below the free allowance in normal use.
- A connection to a game that is not registered costs one Worker request: the Worker accepts and closes it itself, without waking any Durable Object. The `limits` answer to `hello` is an outgoing message, which is not billed as a request.
- More games add no fixed cost: each game's Durable Object only exists while it has connections and sleeps between messages.
- Beyond the free plan, the Workers Paid plan (5 USD a month) raises the allowances; at this service's footprint that is unlikely to be needed.

## Differences from Pocket War's service

Ported from Pocket War's `server/signal`, with the same behaviour per game. Changes: several games per deployment (registry, URL path routing, one Durable Object per game, per-game `GameLimits` instead of the global `maxPlayers` / `minPlayers` / `roomsPerNet`), unknown games closed with close code 4003 right after the upgrade, the `limits` message in answer to `hello`, an out-of-range room size refused with `limits` instead of disconnecting, an empty or too long text field in `hello`, `host` or `join` refused with `text` (connection kept) instead of disconnecting with 4000, an out-of-range `update` dropped instead of disconnecting, a `host` from a connection that already hosts a room withdrawing that room before any check (so a refused request leaves no room behind, as the client forgets its room on a refusal), the Node entry exported as `createSignalServer` for tests over real sockets, and English comments.

# Migrating Pocket War to the shared netplay layer

How Pocket War's online play maps onto `@pocketrts/net`, `@pocketrts/lockstep` and `apps/signal`, what stays in the game, the glue the game has to write, and what callers will notice. Every name below was checked against the package sources in this repository (`packages/net/src`, `packages/lockstep/src`, `apps/signal/src`) and against Pocket War's source (read-only). Pocket War paths are relative to its repository root.

Related documents:

- [`@pocketrts/net` README](../../packages/net/README.md): interface, reason codes, trust model, limits.
- [`@pocketrts/lockstep` README](../../packages/lockstep/README.md): interface, minimal usage, reason codes, parameters, freezes. The row-by-row mapping of Pocket War's scheduler is in 3.7.
- [`apps/signal` README](../../apps/signal/README.md), in particular [Differences from Pocket War's service](../../apps/signal/README.md#differences-from-pocket-wars-service) and [Game registry](../../apps/signal/README.md#game-registry).
- [`apps/netplay-demo`](../../apps/netplay-demo): the smallest working use of `@pocketrts/net` (config from `import.meta.env`, a room with chat and host state, a code → text table); [`apps/lockstep-demo`](../../apps/lockstep-demo): `@pocketrts/lockstep` wired to a simulated room.

## 1. Mapping table

"Stays" means the file stays in Pocket War; the right-hand column then says how it changes.

### `src/net/` (connection layer)

| Pocket War | Replaced by | Notes |
|------------|-------------|-------|
| `transport.ts`: `SocketLike`, `SocketFactory`, `Link`, `LinkFactory` | `@pocketrts/net`: same names, same shapes | |
| `browser.ts`: `webSocketFactory`, `rtcLinkFactory(iceServers?)` | `webSocketFactory`, `rtcLinkFactory(iceServers?)` | Same behaviour (negotiated ordered data channel id 0). |
| `browser.ts`: `STUN_SERVERS` | `DEFAULT_ICE_SERVERS` | Same value (`stun:stun.cloudflare.com:3478`). `NetConfig.iceServers` overrides it. |
| (none) | `browserRoomDeps(config)` | Builds `RoomDeps` with a **new** `SignalClient`. Pocket War's lobby hands its own lobby client to the room instead; keep doing that with a hand-built `RoomDeps` (see 3.3). |
| `signalClient.ts`: `new SignalClient(url, version, { socket, reconnect? })` | `new SignalClient(config: NetConfig, { socket, reconnect? })` | The client connects to `signalEndpoint(config)` = `${signalUrl}/${game}`. |
| `signalClient.ts`: `RefusedError` (`reason: RefuseReason \| 'disconnected' \| 'timeout'`) | `RefusedError` (`reason: SignalReason`) | `SignalReason` adds `'game'` (malformed game id, or a game the service does not serve) `'limits'` (room size outside the game's limits) and `'text'` (an empty or too long text field; the old service disconnected instead). |
| `signalClient.ts`: `HostOptions`, `REQUEST_MS` | Same names | `REQUEST_MS` is still 12 000. |
| `room.ts`: `createRoom(deps, opts)`, `joinRoom(deps, target, name, password?)`, `RoomDeps`, `MemberInfo` | Same names and signatures | |
| `room.ts`: `RoomSession.onClosed(reason: string)` | `onClosed(reason: CloseReason)`, `CloseReason = 'left' \| 'link'` | Text → code. |
| `room.ts`: `RoomSession.setSeats(taken, avail)` | `setOccupancy(players, capacity)` | Same wire field (`update.seats`), same dedup of identical values, same "full when players ≥ capacity". New: values outside `1 ≤ players ≤ capacity ≤ max` throw a `RangeError`, and the host's own join check uses them too (section 4). |
| `room.ts`: `JoinError` (message is Chinese text) | `JoinError` with `reason: JoinReason` and `member?: string` | Text → code. |
| `room.ts`: `LINK_LOST`, `JOIN_CANCELLED`, `JOIN_TIMEOUT`, `MATCH_STARTED`, `unreachable(name)` | `CloseReason 'link'`, `JoinReason 'cancelled'`, `'join-timeout'`, `'playing'`, `'link'` + `JoinError.member` | Texts move to the game (3.2). |
| `room.ts`: `MAX_MSG_BYTES`, `HANDSHAKE_MS`, `JOIN_MS`, `PING_MS`, `PING_MISSES`, `PLAY_PING_MISSES`, `REGISTER_RETRY_MS` | Same names and values | |
| `refuse.ts`: `refuseText`, `REFUSE_FALLBACK` | Removed | The game owns a code → text table (3.2). |
| `config.ts`: `signalUrl()`, `buildVersion()` | `NetConfig { signalUrl, game, version, iceServers?, getSignalTicket? }` built by the game; `signalEndpoint(config)` | The package reads no environment (3.1). |
| `config.ts`: `NO_SIGNAL` | Stays in the game | The layer has no "not configured" state; the game simply does not build a `NetConfig`. |
| `lockstep.ts`, `lockstepQueue.ts` | `@pocketrts/lockstep` | Row by row in 3.7: constants → `DEFAULT_LOCKSTEP_OPTIONS`, `LsMsg` → `LockstepMsg`, `teamOf` + `takeover` → `dropCommands`, `selfDropped(text)` → `selfDropped(code)`, `dropText` removed, `toText`/`fromText` → `bytesToText`/`textToBytes`, `commandText`/`textCommand` → a `CommandCodec<Command>`, `new LockstepQueue(ls)` → `new LockstepQueue(ls, codec)`. |
| `README.md` | Package READMEs | |

### `server/signal/` (signaling service)

| Pocket War | Replaced by | Notes |
|------------|-------------|-------|
| `protocol.ts` | `@pocketrts/net/protocol` | Existing wire messages unchanged; additions only: the service answers `hello` with `{ t: 'limits', limits }`, `RefuseReason` gains `'limits'` and `'text'`, `CLOSE.game` (4003). `LIMITS.maxPlayers`, `LIMITS.minPlayers`, `LIMITS.roomsPerNet` moved to per-game `GameLimits` / `DEFAULT_GAME_LIMITS` (same values 8 / 2 / 8), which the client receives as `SignalClient.limits`. `LIMITS.textLen`, `CODE_ALPHABET`, `CODE_LEN`, `RoomInfo` unchanged. New: `GAME_ID`. |
| `core.ts`, `netKey.ts`, `sha256.ts` | `apps/signal/src/core.ts`, `netKey.ts`, `sha256.ts` | One `SignalCore` per game with `limits?: Partial<GameLimits>`. |
| `node/main.ts` | `apps/signal/src/node/` (`createSignalServer`, `--games` / `SIGNAL_GAMES`) | |
| `worker/index.ts` (one `Lobby` via `idFromName('lobby')`, any path) | `apps/signal/src/worker/index.ts` (one `Lobby` per game via `idFromName(game)`, path `/<game>`) | Unknown or malformed game: the Worker answers both the ticket endpoint and the upgrade with HTTP 404, without waking a lobby; the client learns of it from the ticket endpoint. Every upgrade needs a Turnstile-backed ticket (3.1). |
| `wrangler.jsonc` (`name: "pocket-war-signal"`) | `apps/signal/wrangler.jsonc` (`name: "pocketrts-signal"`), `apps/signal/.env` (game registry) | Separate deployment; never deploy over `pocket-war-signal`. |

### `src/ui/`, `src/sim/` and build files (game side)

| Pocket War | Fate | What changes |
|------------|------|--------------|
| `ui/roomSync.ts` `RoomSync`: `req` / `state` / `sync` messages, `request()`, `commit()`, host-change takeover, `reconcile` on migration | `HostState<RoomState, RoomReq>` on its own channel | The generic part (host holds state, reduce, broadcast, migrate, reconcile, resync) is `HostState` ([Host-authoritative state](../../packages/net/README.md#host-authoritative-state)). The `RoomSync` class can stay as a thin façade for `roomPage.ts`. See 3.5. |
| `RoomSync`: `kick`, `start`, `rtt` messages | Stay: game messages on a `'room'` channel | The kick reason becomes a code instead of `KICKED` / `ROOM_FULL` text on the wire. |
| `RoomSync`: `chat`, `mchat` messages, `cleanChat`/`chatAllowed` throttling | Stay: game messages on a `'chat'` channel | |
| `RoomSync`: `{ t: 'm', m: LsMsg }` and `MatchLink` (`receive`, `memberLeft`, `hostChanged`) | `'lockstep'` channel: `onMessage`, `onMember`, `onHost` | |
| `RoomSync`: `setSeats(...)` in `commit` | `session.setOccupancy(...)` in `HostState.onChange` on the host | |
| `RoomSync`: direct edits of the host's own state, then `commit` (room code, freeing a kicked seat, clearing ready) | `HostState.update(fn)` on the host | See 3.5. |
| `RoomSync.onEnd(reason: string \| null)` | Game keeps it, fed from `Channel.onClosed(CloseReason)` plus its own end reason | |
| `RoomSync`: `names` cache, `kicked` set, system chat lines, `onNotice`, `RTT_MS` | Stay | `session.members` still drops a member before `onMember(id, false)` fires, so the name cache is still needed. |
| `ui/roomState.ts` (`RoomState`, `reduceRoom`, `addMember`, `removeMember`, `reconcile`, `initialRoom`, `isRoomState`, `matchSetup`, `startBlocker`, chat limits) | Stays unchanged | Called from the `HostState` hooks. |
| `ui/lan.ts` | Stays | Builds a `NetConfig` (keeps the `&signal=` / `&version=` debug overrides); `backToRoom(new SignalClient(config, { socket: webSocketFactory }))`. |
| `ui/lobbyPage.ts` | Stays | `new SignalClient(config, …)`; `lobby.gameRefused` / `lobby.onGameRefused` → show the `game` text instead of the 6 s "connection failed" hint and retry button (3.3); `errText` → code table; `text === PASSWORD_TEXT` → `e.reason === 'password'`; `LIMITS.maxPlayers` → `lobby.limits?.maxPlayers` (told by the service after connecting) or a game constant (8); `roomBlocked` unchanged (`RoomInfo` unchanged). |
| `ui/roomPage.ts` | Stays | Unchanged if `RoomSync` keeps its façade (`state`, `request`, `kick`, `start`, `sendChat`, `rtts`, `isHost`). |
| `ui/lanMatch.ts` | Stays, rewired | Lockstep wiring per 3.7; `dropped` / `selfDropped` texts from codes; messages on the `'lockstep'` and `'chat'` channels. |
| `ui/lanSetup.ts` (`lanGame`, `authorizeCommand`, `allianceOut`) | Stays unchanged | `lanGame(...).teams` feeds `dropCommands`; `authorizeCommand` feeds `authorize`. |
| `ui/matchChat.ts` | Stays unchanged | UI only. |
| `sim/match.ts` `CommandQueue` | Stays | `LockstepQueue<Command>` satisfies it structurally (`take()` without the unused `tick`). |
| `sim/commands.ts` (`Command`, `encodeCommand`, `decodeCommand`, `takeover`, `pause`) | Stays | Wrapped in a `CommandCodec<Command>`. |
| `vite.config.ts` (`sourceHash()` → `VITE_BUILD_VERSION`) | Stays unchanged | |
| `.env.production` `VITE_SIGNAL_URL` | Stays, new value | The base address of the `pocketrts-signal` deployment (without `/pocket-war`). |
| `tests/net/*`, `tests/server/signal/*` | Ported to `packages/net/tests`, `packages/lockstep/tests`, `apps/signal/tests` | Pocket War keeps tests for its own glue (`tests/ui/*`); `tests/net/refuse.test.ts` becomes a test of the game's text table. |

## 2. What stays in the game

The shared layer has no game rules and no user-facing text ([design rules](../product/netplay-overview.md#design-rules)). All of this stays in Pocket War:

| Area | Where it lives today |
|------|----------------------|
| Seats (8 fixed), seat kinds (human / AI / open / closed), owners, colours, factions, team (ally) numbers, AI difficulty and names | `ui/roomState.ts`, `ui/seats.ts` |
| Room state shape, request validation (`reduceRoom`), start conditions (`startBlocker`), team summary | `ui/roomState.ts` |
| Ready flags and the rules that clear them | `ui/roomState.ts` |
| Kick (who may kick, the kicked set, the "kicked" / "room full" outcomes) | `ui/roomSync.ts` |
| Match setup → simulation options, member → team mapping, random faction draw | `ui/lanSetup.ts` |
| Command format, binary encoding, `takeover` and `pause` system commands, who may issue what (`authorizeCommand`) | `sim/commands.ts`, `ui/lanSetup.ts` |
| AI takeover itself (the simulation handling `takeover`) | `sim/commands.ts` |
| World checksum | `sim/checksum.ts` via `match.world.checksum` |
| Map seed, fog, speed fixed at 1×, host-only pause, help not pausing | `ui/roomState.ts`, `ui/lanMatch.ts`, `game.ts` |
| Room and match chat: length, rate limit, ally-only, alliance-out mute, unmute at game over | `ui/roomState.ts`, `ui/roomSync.ts`, `ui/lanMatch.ts`, `ui/matchChat.ts` |
| RTT broadcast every 2 s (host's view of each member) | `ui/roomSync.ts` |
| System chat lines (joined / left / kicked / became host), banners ("waiting for the host…", "the host dropped, switching…", "waiting for <name>…"), loading screen | `ui/roomSync.ts`, `ui/lanMatch.ts` |
| All Chinese text, including the code → text tables | new game module (3.2) |
| Lobby UI: player name, room list rendering, 6 s "connection failed" hint and retry, password dialog, code input filter | `ui/lobbyPage.ts` |
| Screen flow lobby → room → match → room, `pagehide` → `leave()`, back-button guard | `ui/lan.ts`, `ui/roomPage.ts` |
| Spectator rules after elimination | `ui/lanMatch.ts`, `game.ts` |
| Build version from the source hash, signaling address, `&signal=` / `&version=` debug overrides | `vite.config.ts`, `ui/lan.ts` |

## 3. Glue the game must write

The sketches use only names exported by the packages. Pocket War names (`RoomState`, `reduceRoom`, `encodeCommand`, …) are its existing exports.

### 3.1 `NetConfig` from the build

`signalUrl` is the **base** address of the shared service; the game id is separate, and `signalEndpoint` joins them. Do not put `/pocket-war` into `VITE_SIGNAL_URL`: the client would connect to `…/pocket-war/pocket-war`, which the service would still route (it reads the last path segment), but the base address is what the other games share.

```ts
// src/net/config.ts (game)
import { turnstileSignalTicket, type NetConfig } from '@pocketrts/net';

export const GAME = 'pocket-war';
export const NO_SIGNAL = 'No signaling service configured';

/** null when no signaling service is configured (the LAN play entry stays disabled). */
export function netConfig(q: URLSearchParams): NetConfig | null {
  const signalUrl = q.get('signal') || (import.meta.env.VITE_SIGNAL_URL as string | undefined);
  if (!signalUrl) return null;
  // Empty for the local Node service, which takes connections without tickets.
  const siteKey = import.meta.env.VITE_SIGNAL_TURNSTILE_SITE_KEY as string | undefined;
  return {
    signalUrl,
    game: GAME,
    version: q.get('version') || (import.meta.env.VITE_BUILD_VERSION as string | undefined) || 'dev',
    getSignalTicket: siteKey ? turnstileSignalTicket(siteKey) : undefined,
  };
}
```

The shared Worker refuses every upgrade without a ticket, so Pocket War needs `@pocketrts/net` 0.4.0 or later: earlier versions never ask for one, and every connection is refused with HTTP 403, which the browser only sees as a failed connection that keeps retrying. `turnstileSignalTicket(siteKey, mount?, theme?)` runs a Turnstile challenge before each connection, posts its response to `/ticket/pocket-war`, and hands back a single-use ticket. The widget appears only when Turnstile needs the player to interact; without `mount` it is pinned to the page's bottom-right corner, and a function returning an element shows it inside the lobby instead. See [Browser verification and tickets](../product/netplay-signaling.md#browser-verification-and-tickets).

`vite.config.ts` stays as it is: production builds still define `import.meta.env.VITE_BUILD_VERSION` as the 12-character source hash.

Deployment order:

1. `pocket-war` is registered in `apps/signal/.env` with origin `https://war.pocketrts.com` and `maxPlayers` 8. The other limits default to `minPlayers` 2 and `roomsPerNet` 8. Registry changes take effect after the next Worker deployment. [Deploy to Cloudflare](../../apps/signal/README.md#deploy-to-cloudflare)
2. Add `war.pocketrts.com` to the hostnames of the Turnstile widget whose site key the game uses, or create a widget for it, and put its public site key in `VITE_SIGNAL_TURNSTILE_SITE_KEY` in Pocket War's `.env.production`.
3. Point `VITE_SIGNAL_URL` in Pocket War's `.env.production` at `wss://pocketrts-signal.bjj19851010.workers.dev`.
4. Locally: `pnpm --filter @pocketrts/signal dev --games games.json` (or `SIGNAL_GAMES='{"pocket-war":{}}'`), `VITE_SIGNAL_URL=ws://localhost:8787` and an empty `VITE_SIGNAL_TURNSTILE_SITE_KEY`. The dev default registry is `{"demo":{}}`, which does **not** include `pocket-war`.

If `pocket-war` is not registered, the Worker's ticket endpoint answers HTTP 404 (the Node service closes every connection with 4003): the lobby stops reconnecting, `lobby.gameRefused` turns `true` and `lobby.onGameRefused` fires once, and `createRoom` / `joinRoom` fail with `'game'` (see 4, "unregistered game id"). Since the client never reconnects after that, the lobby page shows the `game` text instead of its 6 s "connection failed" hint and retry button (3.3).

The old `pocket-war-signal` Worker routes every path to its single lobby (`idFromName('lobby')`), and the old Node entry does not look at the path either, so a migrated client pointed at the old service still connects. Existing wire messages are unchanged; the old service never sends `limits`, so `SignalClient.limits` stays `null` there and only the client's integer check applies, and it disconnects an out-of-range `max` as before.

### 3.2 Code → text tables

The repository keeps English only, so the values below are English glosses; Pocket War fills in its existing Chinese strings from `src/net/refuse.ts`, `src/net/room.ts`, `src/net/lockstep.ts` (`DROP_TEXT` and the two literal `die(...)` texts) and `src/ui/lanMatch.ts` (`dropped`).

```ts
// src/ui/netText.ts (game)
import type { CloseReason, JoinError, JoinReason } from '@pocketrts/net';
import type { DropReason, SelfDropReason } from '@pocketrts/lockstep';

/** Old REFUSE_FALLBACK: used for anything that is not a known code. */
export const FALLBACK = 'The signaling service did not accept the request, try again later';

const JOIN_TEXT: Record<JoinReason, string> = {
  // refuse.ts TEXT
  'no-room': 'The room does not exist or was closed',
  full: 'The room is full',
  playing: 'The match has started',
  password: 'Wrong password',
  version: 'Version mismatch, reload the page',
  'no-hello': 'The signaling service is not ready, try again later',
  rooms: 'Too many rooms on this network, try again later',
  disconnected: 'Lost the connection to the signaling service',
  timeout: 'Connecting to the signaling service timed out, check the network and retry',
  // new code, no old text: the configured game id is malformed, or the service does not serve pocket-war
  game: 'This signaling service does not serve Pocket War',
  // new code, no old text: the room size is outside the registry's limits for pocket-war (a build or config error)
  limits: FALLBACK,
  // new code, no old text: a name, password or code is empty or longer than LIMITS.textLen (the old service disconnected)
  text: FALLBACK,
  // room.ts failText: anything that was not a RefusedError
  closed: FALLBACK,
  // room.ts unreachable(name); filled in by joinText
  link: '',
  // room.ts Joiner: link.onclose
  'host-left': 'The host left',
  // room.ts JOIN_CANCELLED
  cancelled: 'Timed out, the host cancelled this join',
  // room.ts JOIN_TIMEOUT
  'join-timeout': 'Timed out before linking to every member, retry',
};

/** Without the "join failed:" / "create failed:" prefix, as before. */
export function joinText(e: JoinError): string {
  if (e.reason === 'link') return `Cannot link directly to ${e.member ?? 'the host'}: the network type may not allow it or the router isolates devices`;
  return Object.hasOwn(JOIN_TEXT, e.reason) ? JOIN_TEXT[e.reason] : FALLBACK;
}

export const CLOSE_TEXT: Record<CloseReason, string> = {
  left: 'Left the room', // room.ts leave()
  link: 'Lost the direct links to the other members, left the room', // room.ts LINK_LOST
};

/** Another member was dropped (lanMatch.ts dropped()). */
export const DROP_TEXT: Record<DropReason, string> = {
  left: 'dropped out',
  desync: 'is out of sync with the host',
  stall: 'fell behind for too long',
  load: 'timed out loading',
};

/** This peer was dropped (lockstep.ts DROP_TEXT and die(...)). */
export const SELF_DROP_TEXT: Record<SelfDropReason, string> = {
  left: 'Lost the host, left the match',
  desync: 'Out of sync with the host, left the match',
  stall: 'Fell behind for too long, left the match',
  load: 'Timed out loading, left the match',
  isolated: 'Lost every other member',
  hidden: 'The page stayed in the background too long, dropped',
  frozen: 'The page was stuck too long, left the match',
};
```

`lanMatch.ts` also calls its own `selfDropped` with a "failed to start: …" text when building the world throws. That is not a lockstep reason: keep it as a game-side path that shows the dialog directly.

### 3.3 Lobby: watching, hosting and joining

```ts
import {
  RefusedError, SignalClient, JoinError, createRoom, joinRoom, rtcLinkFactory, webSocketFactory, type NetConfig, type RoomDeps,
} from '@pocketrts/net';

const ROOM_SEATS = 8; // was LIMITS.maxPlayers; must not exceed the registry's maxPlayers for pocket-war (lobby.limits once connected)

const lobby = new SignalClient(config, { socket: webSocketFactory });
lobby.onStatus = up => renderStatus(up);
lobby.onRooms = list => renderRooms(list); // RoomInfo[]
// The service does not serve the game (HTTP 404 from the Worker's ticket endpoint, 4003 from Node): the client never
// reconnects, so show the 'game' text and drop the 6 s "connection failed" hint and retry button. gameRefused is
// already true for a malformed game id (onGameRefused does not fire then), so check it once as well
const showGameRefused = (): void => {
  stopRetryHint(); // cancel the 6 s timer and hide the retry button
  renderStatusText(JOIN_TEXT.game);
};
lobby.onGameRefused = showGameRefused;
if (lobby.gameRefused) showGameRefused();
lobby.watch();

// Hand the lobby client to the room, as lobbyPage.ts does today (the session owns it from then on)
const deps = (c: SignalClient): RoomDeps => ({ signal: c, links: rtcLinkFactory(config.iceServers), version: config.version });

try {
  const s = await joinRoom(deps(lobby), target, myName(), password);
  // open every channel now, synchronously (3.4)
} catch (e) {
  if (e instanceof JoinError && e.reason === 'password') askPassword(target, password === undefined ? '' : joinText(e));
  else say(`Join failed: ${e instanceof JoinError ? joinText(e) : FALLBACK}`);
}
// Hosting: createRoom(deps(lobby), { name, hostName, max: ROOM_SEATS, password })
```

When `config.getSignalTicket` is set, a client that is not connected may be waiting for the player to finish the Turnstile challenge rather than failing, and `SignalClient` does not report when the ticket arrives. So, as `apps/netplay-demo/src/main.ts` does, show a "verifying this browser" status and keep hosting and joining disabled for as long as the client is not connected, and set `lobby.onTicketError` to say verification failed and is being retried. Keep the 6 s "connection failed" hint for builds without tickets, such as the local Node service.

Once a session owns the client it takes over `onGameRefused` (`joinRoom` when the join succeeds, `createRoom` once the room is registered), so the lobby's handler stays in place while a `createRoom` or `joinRoom` can still fail. After a failed `createRoom`, keep doing what `lobbyPage.ts` does today and replace the lobby client (`connect()`): the failed attempt leaves its callbacks on that client, and after `timeout` or `disconnected` it may still register the room later ([Creating a room](../product/netplay-rooms.md#creating-a-room)). After a failed `joinRoom` the lobby keeps its client, as it does now. In the room, a host whose service stops serving the game gets `onRegisterFailed('game')` once and its `code` turns `null` (show it with the other registration notices, 3.5).

`RefusedError` only reaches the game if it calls `SignalClient.host()` / `join()` itself; `createRoom` / `joinRoom` wrap it in `JoinError` with the same reason.

### 3.4 Channels instead of `{ t: … }` dispatch

`RoomSync` multiplexed everything over `session.onMessage` with a `t` field. Open named channels instead, once per session, synchronously right after `createRoom` / `joinRoom` resolve: a message for a channel that is not open yet is dropped, and a name can be open only once at a time ([Channels](../../packages/net/README.md#channels)).

| Channel | Carries | Replaces |
|---------|---------|----------|
| `'state'` | `HostState` (its own `req` / `ack` / `state` / `sync` wire) | `RoomMsg` `req`, `state`, `sync` |
| `'room'` | `{ t: 'kick'; id; why: 'kicked' \| 'full' }`, `{ t: 'start'; setup }`, `{ t: 'rtt'; m }` | `RoomMsg` `kick`, `start`, `rtt` |
| `'chat'` | `{ t: 'chat'; text }`, `{ t: 'mchat'; text; ally }` | `RoomMsg` `chat`, `mchat` |
| `'lockstep'` | `LockstepMsg` | `RoomMsg` `{ t: 'm', m }` |

```ts
import { channels, type RoomSession } from '@pocketrts/net';

function openChannels(session: RoomSession) {
  const mux = channels(session); // takes over session.onMessage / onMember / onHost / onClosed / onCode / onRegisterFailed
  return {
    mux,
    state: mux.channel('state'),
    room: mux.channel('room'),
    chat: mux.channel('chat'),
  };
}
```

The `'lockstep'` channel belongs to one match. `LanMatch` opens it when the match starts (`ch.mux.channel('lockstep')`) and closes it when this peer's match ends (`close()`: results screen, own drop, leaving); the next match opens the name again and gets a fresh channel, so nothing from the previous match's handlers survives. Every peer has left the previous match before a new one starts (a match starts from the room phase), so the new channel gets no stale turns. Lockstep messages that arrive before this peer's `LanMatch` exists (it is created when the `start` message arrives) are dropped by an unopened name: open the channel in the same synchronous callback that learns of the start (no `await` in between; otherwise the host's `go` and first turns are lost and the member is dropped with `stall`), and buffer early messages if the scheduler starts later, as the demo does with `early`.

Every open channel receives every session event (`onMember`, `onHost`, `onClosed`, `onCode`, `onRegisterFailed`) in the order the channels were opened. Handle each event in one place, for example system chat lines and `onEnd` on `'room'`:

```ts
let endReason: string | null | undefined; // as RoomSync.endReason: null = own leave, text = kicked
ch.room.onClosed = reason => onEnd(endReason !== undefined ? endReason : CLOSE_TEXT[reason]);
ch.room.onMember = (id, joined) => system(`${nameOf(id)} ${joined ? 'joined the room' : 'left the room'}`); // keep the kicked / name-cache rules
ch.room.onHost = id => { onNotice(`${nameOf(id)} is now the host`); system(`${nameOf(id)} is now the host`); };
```

Ally-only match chat sends one message per ally: `for (const id of allies) ch.chat.send(id, msg)`.

### 3.5 Room state through `HostState`

`HostState` replaces the generic half of `RoomSync`. What the old host edited directly on its own state (the room code from `onCode`, freeing a kicked member's seat, clearing ready on the way back to the room) becomes `room.update(fn)`, which only the host may call and which broadcasts like a request.

The hooks must be pure functions (they can be computed again after a host change), so the kicks that `RoomSync` sent from inside `addMember` / `reconcile` move out of them: after the hooks ran, the host kicks every member that has no seat. With the host's own full check (section 4) a joiner normally never gets in without a seat; the kick stays as a fallback.

```ts
import { HostState } from '@pocketrts/net';
import {
  addMember, initialRoom, isRoomState, occupied, reconcile, reduceRoom, removeMember, seatOf, type RoomRequest, type RoomState,
} from './roomState';

let started: MatchSetup | null = null;
const kicked = new Set<number>();
const kick = (id: number, why: 'kicked' | 'full'): void => ch.room.send(id, { t: 'kick', id, why });

const room = new HostState<RoomState, RoomRequest>(ch.state, {
  // Creation and "became host without any state" (old: initialRoom(<default room name>, '', self, myName, 1))
  initial: () => initialRoom(init.roomName ?? DEFAULT_ROOM_NAME, session.code ?? '', session.self, myName(), init.seed ?? 1),
  reduce: (s, from, r) => (started || kicked.has(from) || typeof r !== 'object' || r === null ? null : reduceRoom(s, from, session.host, r)),
  // A member without a free seat stays unseated; kickSeatless() sends it away
  memberJoined: (s, id) => (started ? s : (addMember(s, id, nameOf(id)) ?? s)),
  memberLeft: (s, id) => (started ? s : (removeMember(s, id) ?? s)),
  // After becoming host, and on resync(). During a match: null = keep the state and do not broadcast
  // (old: RoomSync.hostChanged returned early while started)
  reconcile: (s, members) => (started ? null : reconcile({ ...s, code: session.code ?? '' }, members).state),
  isState: isRoomState,
});

/** Host: send away members the state has no seat for (old: kicks inside addMember / reconcile). */
function kickSeatless(): void {
  if (!room.isHost || !room.state || started) return;
  for (const id of session.members.keys()) if (id !== session.self && seatOf(room.state, id) < 0) kick(id, 'full');
}

room.onChange = s => {
  if (room.isHost) session.setOccupancy(s.seats.filter(occupied).length, s.seats.filter(x => x.kind !== 'closed').length);
  render();
};
// 'room' was opened after 'state', so these run after HostState has applied the hooks
ch.room.onMember = (id, joined) => { if (joined) kickSeatless(); /* system lines as in 3.4 */ };
ch.room.onHost = id => { if (id === session.self) kickSeatless(); /* notices as in 3.4 */ };
ch.state.onCode = code => { if (room.isHost) room.update(s => ({ ...s, code: code ?? '' })); }; // null: unlisted, no code (stored as '')
ch.state.onRegisterFailed = reason => { if (room.isHost) system(REGISTER_TEXT[reason] ?? REGISTER_TEXT.other); }; // e.g. rooms: "too many rooms on this network, the room is not listed"

// Kick (host): mark, tell everybody, free the seat
function kickMember(id: number): void {
  if (!room.isHost || !room.state || id === session.self) return;
  kicked.add(id);
  ch.room.send('all', { t: 'kick', id, why: 'kicked' });
  room.update(s => removeMember(s, id) ?? s); // old: removeMember on the host's state, then commit
  system(`${nameOf(id)} was asked to leave by the host`);
}
```

Receiving side of `'room'`, as in `RoomSync.receive`:

```ts
ch.room.onMessage = (from, m) => {
  const msg = m as RoomCtl;
  if (from !== session.host || typeof msg !== 'object' || msg === null) return;
  if (msg.t === 'kick' && msg.id === session.self) {
    endReason = msg.why === 'full' ? ROOM_FULL : KICKED; // ROOM_FULL / KICKED
    session.leave();
  } else if (msg.t === 'kick' && msg.why === 'kicked') {
    kicked.add(msg.id);
    system(`${nameOf(msg.id)} was asked to leave by the host`);
  } else if (msg.t === 'start' && !started && isMatchSetup(msg.setup)) enter(msg.setup);
  else if (msg.t === 'rtt' && Array.isArray(msg.m)) { /* validate, store, onRtt() */ }
};
```

Back to the room after a match (old `RoomSync.backToRoom`):

```ts
started = null;
session.backToRoom(new SignalClient(config, { socket: webSocketFactory }));
if (room.isHost) room.update(s => ({ ...s, ready: s.ready.map(() => false) })); // clear ready
room.resync(); // host: reconcile (frees seats of dropped members) and broadcast; member: ask for a copy
kickSeatless();
```

### 3.6 Seats → `setOccupancy(players, capacity)`

`players` = occupied seats (humans and AI), `capacity` = seats not closed; both computed exactly as `RoomSync.commit` did for `setSeats`. Call it from `HostState.onChange` on the host (3.5). The room list then shows `players / capacity` and the service refuses joins with `full` once `players >= capacity`. The host's own join check now uses the same rule (`players >= capacity` → `full`), besides the member count against `max`: when AI or closed seats leave no free seat, a joiner is refused with `full` instead of joining and being kicked. Because `HostState.onChange` runs synchronously inside the member event, the occupancy is already updated when the host takes the next queued joiner. Values outside `1 ≤ players ≤ capacity ≤ max` throw a `RangeError`; Pocket War's values always fit (occupied seats are a subset of the seats not closed, at most 8). From `@pocketrts/net` 0.2.0 the session exposes that limit as `session.max` (the `max` given when hosting, the same on every member and after host changes), so a game whose seat count can exceed it can clamp `capacity` first.

### 3.7 Lockstep and AI takeover via `dropCommands`

How Pocket War's `src/net/lockstep.ts`, `src/net/lockstepQueue.ts` and `src/ui/lanMatch.ts` map onto `@pocketrts/lockstep`:

| Pocket War | `@pocketrts/lockstep` |
|------------|-----------------------|
| `TURN_TICKS`, `TURN_MS`, `LEAD`, `CHECK_TURNS`, `STALL_MS`, … constants | `DEFAULT_LOCKSTEP_OPTIONS.turnTicks`, `.turnMs`, `.lead`, `.checkTurns`, `.stallMs`, …; override per match with `options` |
| `CATCHUP_SLOTS`, `MAX_FRAME_STEPS` | `catchupSlots(options)`, `options.maxFrameSteps` |
| `frameSteps(acc, dt, avail)` | `frameSteps(acc, dt, avail, ls.options)` |
| `Lockstep.isCheckTurn(n)` | `ls.isCheckTurn(n)` (the static `Lockstep.isCheckTurn(n, checkTurns?)` remains) |
| `LsMsg` | `LockstepMsg` (same messages on the wire) |
| `LockstepConfig.teamOf` + `takeover` | `LockstepConfig.dropCommands` (see the code below) |
| `LockstepHooks.selfDropped(text)` | `selfDropped(code)`: `left`, `desync`, `stall`, `load`, `isolated`, `hidden`, `frozen` |
| `dropText(reason)` and built-in Chinese texts | Removed: map `DropReason` / `SelfDropReason` to text in the game (3.2) |
| `toText` / `fromText` (lockstepQueue.ts) | `bytesToText` / `textToBytes` |
| `commandText` / `textCommand` | A `CommandCodec<Command>` (see the code below) |
| `new LockstepQueue(ls)` implementing `CommandQueue` | `new LockstepQueue(ls, codec)`; Pocket War's `CommandQueue.take(tick)` ignores `tick`, so it can wrap it or use it structurally |
| lanMatch: `send: (to, m) => sync.session.send(to, { t: 'm', m })` and `msg.t === 'm'` dispatch | The per-match `'lockstep'` channel (3.4): `send: lockstepCh.send`, `lockstepCh.onMessage = (f, m) => ls.receive(f, m)` |
| lanMatch: `memberLeft(id)` → `memberLost` unless it is the host; `hostChanged(id)` | `lockstepCh.onMember` / `lockstepCh.onHost`, the same calls |
| lanMatch: `dropped` → `session.drop(id)` + message with a reason text | `dropped(id, reason)` → `session.drop(id)` + the game's text for the code |
| lanMatch: `dropHost: () => session.drop(session.host)` | Same |
| lanMatch: `setLinkTimeout(LOAD_MS + 5000)` at start, `null` once not loading | Same, with `ls.options.loadMs` |
| lanMatch: `advance()` with `world.checksum` | Same loop: `frameSteps`, `take`, `step`, `stepped`, `isCheckTurn`, `checksum` |

`options` must be valid: the constructor throws a `RangeError` otherwise (see the lockstep README "Parameters"); Pocket War's constants are the defaults and pass.

The AI takeover becomes `dropCommands`: on the host, for every drop and for the old host after a migration, it inserts "the AI takes over this side" into the same turn as the drop, only for members that control a side. The scheduler sequences these commands as the host's own, never passes them through `authorize`, and withdraws them if a migration finds the drop already announced, so each side is taken over exactly once on every peer.

`LanMatch` opens the `'lockstep'` channel when the match starts, in the same synchronous callback that handles the `start` message (3.4), and closes it when this peer's match ends:

```ts
import { Lockstep, LockstepQueue, bytesToText, frameSteps, textToBytes, type CommandCodec, type LockstepMsg } from '@pocketrts/lockstep';
import { decodeCommand, encodeCommand, type Command } from '../sim/commands';

const codec: CommandCodec<Command> = {
  encode: c => bytesToText(encodeCommand(c)),
  decode: t => { const b = textToBytes(t); return b ? decodeCommand(b) : null; },
};

const lockstepCh = ch.mux.channel('lockstep'); // opened per match, before any await
const teams = lanGame(setup).teams; // member id → team, 0 = none
const ls = new Lockstep(
  {
    self: session.self,
    host: session.host,
    members: [...session.members.keys()],
    authorize: (from, d) => authorizeCommand(teams, from, textToBytes(d)),
    // Old: teamOf + takeover; called on the host for every drop and on a new host for the old host ('left')
    dropCommands: id => {
      const team = teams.get(id) ?? 0;
      return team ? [codec.encode({ kind: 'takeover', team })] : [];
    },
    now: () => performance.now(),
  },
  {
    send: (to, m) => lockstepCh.send(to, m),
    dropped: (id, reason) => {
      session.drop(id);
      const team = teams.get(id) ?? 0;
      const ai = team > 0 && !game?.world.eliminated[team];
      announce(`${nameOf(id)} ${DROP_TEXT[reason]}${ai ? ', the computer takes over' : ''}`);
    },
    selfDropped: reason => showLeftDialog(SELF_DROP_TEXT[reason]),
    dropHost: () => session.drop(session.host),
    status: () => { if (ls.phase !== 'loading') session.setLinkTimeout(null); render(); },
  },
);
lockstepCh.onMessage = (from, m) => ls.receive(from, m as LockstepMsg);
lockstepCh.onMember = (id, joined) => { if (!joined && id !== ls.host) ls.memberLost(id); };
lockstepCh.onHost = id => ls.hostChanged(id);
session.setLinkTimeout(ls.options.loadMs + 5000);
const queue = new LockstepQueue(ls, codec); // passes as sim/match.ts CommandQueue

// advance(): frameSteps(acc + real, DT, ls.available(), ls.options); ls.isCheckTurn(t) instead of Lockstep.isCheckTurn(t)
// close() (results screen, own drop, leaving): ls.close(); lockstepCh.close(); the next match opens 'lockstep' again
```

`authorize` still rejects `takeover` and `pause` from members; `dropCommands` results and the host's own commands are not checked, exactly as `takeover(team)` and host commands were not.

## 4. Behaviour changes callers will notice

Each row was checked in the sources named.

| Change | Before (Pocket War) | Now | Where |
|--------|---------------------|-----|-------|
| Browser verification before connecting | The lobby connected straight away | On the shared Worker, every connection and reconnection first runs a Turnstile challenge and fetches a ticket, which can take up to 90 s and may show the widget for the player to interact with; a failed verification fires `onTicketError` and retries with the reconnect backoff; a host or join request started while a ticket is being fetched gets 90 s more before `timeout` | `signalClient.ts`, `turnstile.ts` |
| Failure reasons are codes | `JoinError.message`, `onClosed(reason)`, `selfDropped(reason)` carry Chinese text; `refuseText` maps service codes | `JoinError.reason: JoinReason` (+ `member`), `CloseReason`, `DropReason`, `SelfDropReason`; the game maps them (3.2) | `room.ts`, `lockstep.ts` |
| Host-to-joiner refusal reasons | The host sent the **text** (`reject.reason`, `cancel.reason`) and the joiner showed whatever string arrived | The host sends a code from `version` / `playing` / `full` / `cancelled`; anything else is read as `cancelled` | `room.ts` `HostReason`, `hostReason()` |
| Unknown lockstep drop code from the wire | `dropText(r) ?? DROP_TEXT.left` | Read as `'left'` | Unchanged in effect (`lockstep.ts` `dropReason()`) |
| Own kick / own leave close the session as `'left'` | `onClosed(<"left the room" text>)`, overridden by `RoomSync.endReason` (kick text or `null`) | `onClosed('left')`; there is no `'kicked'` code because kicking is a game rule, so keep an `endReason` as `RoomSync` did | `room.ts` `leave()`; `CloseReason = 'left' \| 'link'` |
| Room-state requests survive a host change | `RoomSync.request` sent a request once to the current host; if that host left, the request was lost; after a host change members only sent `sync` | Requests are numbered; a member keeps each until a broadcast (or an `ack` for a rejection) shows it handled, holds new ones after a host change until the new host's first broadcast, then resends all unhandled ones in order; the new host skips numbers already handled. A member becoming host applies its own unhandled requests. At most 64 are kept (`MAX_PENDING_REQUESTS`) | `hostState.ts` |
| Room state on a host change during a match | `RoomSync.hostChanged` returned early when `started` (no reconcile, no broadcast) | Same when `reconcile` returns `null` while `started` (3.5): the new host keeps the state, does not broadcast and does not fire `onChange`. Members that ask for a copy still get one. Guard `memberJoined` / `memberLeft` with `started` too | `hostState.ts` `takeOver()` |
| Host edits the room state directly | `RoomSync` edited the host's own state and called `commit` | `HostState.update(fn)` / `set(state)`, host only (throw on a member), broadcast whole | `hostState.ts` |
| Hooks are pure | Kicks were sent from inside `addMember` / `reconcile` | `HostState` hooks must have no side effects (they can be computed again after a host change); kick from the channel callbacks (3.5) | `hostState.ts` |
| Members no longer clear ready locally on returning to the room | `RoomSync.backToRoom` cleared `ready` on every peer immediately | Members see cleared ready flags when the host's broadcast arrives | `hostState.ts` (members apply only broadcasts) |
| `setSeats` → `setOccupancy` | `setSeats(taken, avail)`; any values were sent, and values the service treated as malformed closed the connection (then the client reconnected and sent them again) | `setOccupancy(players, capacity)`, same wire field; values outside `1 ≤ players ≤ capacity ≤ max` throw a `RangeError` and are not sent | `room.ts` |
| The host's join check counts seats | The host compared the member count with `max`; a joiner arriving when AI or closed seats left no seat got in and was then kicked with "room full" | The host also refuses with `full` when `players >= capacity` (the service's rule), so the joiner sees `full` at once. Keep the kick for seatless members as a fallback (3.5) | `room.ts` `isFull()` |
| Registering again after a refusal | A new host (or the host back from a match, or a host whose signaling connection reconnected) whose registration was refused (for example `rooms`) stayed unlisted without a code for good, silently | `onRegisterFailed(reason)` tells the host (first failure, and again when the reason changes); it retries every 5 s (`REGISTER_RETRY_MS`) while host in the room phase and gets `onCode` when it succeeds (from `@pocketrts/net` 0.2.0 also `onCode(null)` when the room loses its code, so the code shown in the room state can be cleared); not retried for `game` / `limits` / `text`; the timer stops on `enterMatch()` / `leave()`. Show a notice (3.5) | `room.ts` `register()` |
| Channels can be closed and reopened | n/a (one `onMessage` dispatch) | `Channel.close()`; the name can be opened again. A match channel per match (3.4) | `channels.ts` |
| Signaling client constructor | `new SignalClient(url, version, opts)` | `new SignalClient(config, opts)`; URL is `${signalUrl}/${game}` | `signalClient.ts`, `config.ts` |
| Malformed game id | n/a | Never connects; `gameRefused` is `true` from construction (`onGameRefused` does not fire); `host()` / `join()` reject with `'game'` at once (`JoinError('game')`); `watch()` shows nothing and `onStatus` never fires | `signalClient.ts` (`badGame`) |
| Well-formed but unregistered game id | n/a | The Worker answers the ticket endpoint with HTTP 404; the Node service accepts the upgrade and closes it at once with 4003 (`CLOSE.game`). Either way the client stops reconnecting, sets `gameRefused` and fires `onGameRefused` once, `onStatus` may report a brief connect on Node, and `createRoom` / `joinRoom` (and every later request) fail with `'game'`; a host in the room phase gets `onRegisterFailed('game')` and its `code` turns `null` | `apps/signal/src/worker/index.ts`, `node/server.ts`, `games.ts`; `signalClient.ts`, `turnstile.ts` |
| Service is multi-game | One lobby for everything | One lobby (Durable Object) per registered game; rooms, codes, network lists and `roomsPerNet` are per game; a Pocket War room code does not resolve under another game id | `apps/signal` |
| Per-game limits | `LIMITS.maxPlayers` / `minPlayers` / `roomsPerNet` in the shared protocol, importable by the client | Configured per game in the service registry. The service reports them after every `hello` (`SignalClient.limits`, `onLimits`). A `max` outside them fails with `'limits'` and the connection stays open | `protocol.ts` `GameLimits`, `signalClient.ts`, `apps/signal` README |
| ICE servers configurable | `rtcLinkFactory()` with `STUN_SERVERS` | `NetConfig.iceServers` (default `DEFAULT_ICE_SERVERS`, same STUN server) | `browser.ts` |
| Message envelope | `{ t: 'app', d: { t: …, … } }` | `{ t: 'app', d: { c: channel, m: … } }`. Old and new builds never share a room anyway (different source hash → `version`) | `channels.ts`, `room.ts` |
| Lockstep options | Module constants | `LockstepOptions` (same defaults, plus `freezeMarginMs`) | `lockstep.ts` |
| A page frozen for about 10 s in a match | A host frozen that long was replaced by the members, then on thawing dropped them all and played on alone; a member frozen that long was dropped by the host, then on thawing became host of a match of one. Two matches, each side believing the other left | From `@pocketrts/lockstep` 0.2.0: a peer out of touch for `silentMs - freezeMarginMs` (8 s) or more leaves with `selfDropped('frozen')` (`'hidden'` when the page was hidden meanwhile) and the others carry on. A freeze of 8–10 s that the others would have survived now also ends that peer's match. No wiring change; the lockstep wire messages are unchanged | `lockstep.ts` `leaveIfOutOfTouch()` |

Not changed, although it might be expected: room-phase rules, join queueing and timings, heartbeat limits (5 / 10 misses), migration rules, re-registration with a new code, the lockstep algorithm and wire messages (the `frozen` rule above is decided locally on each peer). The tests ported from Pocket War (`packages/net/tests/room.test.ts`, `signalClient.test.ts`, `browser.test.ts`, `packages/lockstep/tests/lockstep.test.ts`) are the evidence.

## 5. Check against Pocket War's `docs/product/multiplayer.md`

Headings follow that document's sections in order, translated.

### Overview

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Browser only, up to 8 seats | `rtcLinkFactory`, `webSocketFactory`; `maxPlayers` 8 in the `pocket-war` registry entry | `ROOM_SEATS`, `max` passed to `createRoom` |
| Signaling service only matchmakes; full mesh, no relay | `apps/signal`, `createRoom` / `joinRoom`, `RoomSession` | — |
| Same network = same public address (IPv4, IPv6 /64) | `apps/signal/src/netKey.ts` | — |
| Cross-network join by 6-character code; no TURN | `CODE_ALPHABET`, `CODE_LEN`, `joinRoom({ code })`, `DEFAULT_ICE_SERVERS`; failure `JoinReason 'link'` | Text for `link` |
| Same version required | `NetConfig.version`; service `version` refusal; host's own check | `vite.config.ts` source hash; `roomBlocked` |
| Mutual trust; code + optional password | [Trust model](../../packages/net/README.md#trust-model) | — |
| Entry disabled without a signaling service | — | `netConfig()` returns `null`; `NO_SIGNAL` |
| Screen flow | `enterMatch`, `backToRoom`, `leave`, `onClosed` | `ui/lan.ts` |

### Lobby

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Name (default, 16 chars, remembered) | — | `lobbyPage.ts` |
| Room list: name, lock, host, players / max, state; auto refresh | `SignalClient.watch()`, `onRooms`, `RoomInfo` (`players`, `max` come from `setOccupancy`) | Rendering, `roomBlocked` |
| Room leaves the list at match start, comes back with a new code | `enterMatch()`, `backToRoom()` (re-registers) | — |
| Connection status, 6 s failure hint, auto retry, retry button | `SignalClient.onStatus`, `connected`, reconnect backoff, `onTicketError` | `CONNECT_WAIT_MS` (only without tickets; with tickets a verifying status replaces it, 3.3), texts, recreating the client |
| Create room: name ≤ 32, optional password ≤ 32 | `HostOptions`, `LIMITS.textLen` | Default room name |
| At most 8 rooms per network | `roomsPerNet` (registry) → `JoinReason 'rooms'` | Text |
| Room code input (6 chars, no 0 O 1 I L, upper-case filter) | `CODE_ALPHABET`, `CODE_LEN` | Input filter |
| Password prompt; 5 wrong tries disconnect | `JoinReason 'password'`; `LIMITS.passwordTries` | Dialog, `e.reason === 'password'` |
| Failure reasons listed in Chinese | `JoinReason` codes | `joinText` (3.2) |

### Joining

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Link to host, then every member; all-or-nothing | `joinRoom` (`Joiner`) | — |
| Timings 12 s / 15 s / 45 s | `REQUEST_MS`, `HANDSHAKE_MS`, `JOIN_MS` | — |
| One join at a time, queue | `room.ts` host queue | — |
| Seat on first free seat; "room full" when none | Host's join check (`full` when `players >= capacity`), `HostState` `memberJoined` hook | `addMember`, `setOccupancy`, `kickSeatless` fallback, text |
| Joins in progress void at match start ("the match has started") | `enterMatch()` → `JoinReason 'playing'` | Text |

### Room → Seats

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Seat attributes, status, colours unique, defaults | — | `roomState.ts`, `seats.ts`, `roomPage.ts` |
| Latency per seat every ~2 s (host's view) | `session.members.get(id)?.rtt` on the host | `'room'` `rtt` broadcast, `RTT_MS` |
| Everyone edits own seat / moves; host-only settings, AI, close/open, kick, start | `HostState.request`, `reduce(state, from, req)` with `from` from the link | `reduceRoom`, `kickMember` |
| Host is authoritative; own edits apply when the broadcast returns | `HostState` | — |
| Ready rules, start conditions, team summary, random factions | — | `roomState.ts`, `lanSetup.ts` |

### Room → Room name and room code

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Code shown, copy | `RoomSession.code`, `onCode`, `HostState.update` | Storing the code in the state; copy UI; notice on `onRegisterFailed` |
| Code changes after host change and after returning from a match | `room.ts` re-registration | — |

### Room → Room chat

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| To all members, not stored | `'chat'` channel, `Channel.send('all', …)` | Message type, history |
| 120 chars, 4 per 4 s, excess dropped on receipt | — | `cleanChat`, `chatAllowed` |
| System lines for join / leave / kick / new host | `Channel.onMember`, `onHost` | Texts, name cache, kicked set |

### Room → Leaving, kicking and the host leaving

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Leave; close/refresh counts as leaving, others know at once | `RoomSession.leave()` (sends `bye`) | `pagehide` handler |
| Kicked member returns to the lobby with a notice | `session.leave()` on the kicked side → `onClosed('left')` | `'room'` kick message, `endReason` |
| Host leaves: smallest id takes over, notice, seat freed, room kept, re-registered | `room.ts` migration + `onHost`; `HostState` takeover + `reconcile` | `reconcile` hook, notice texts |
| Broken link in the room phase: host removes the later joiner; isolated member leaves; unreachable new host → leave; 5 s | `room.ts`; `CloseReason 'link'`; `PING_MISSES` | `CLOSE_TEXT.link` |
| Back-button guard | — | `roomPage.ts` |

### Online match → Start

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Start: everyone builds the same world | `'room'` `start` + `enterMatch()` | `matchSetup`, `lanGame` |
| Loading screen per member | `Lockstep.loaded`, `members`, `status()` | Rendering |
| 60 s load limit; host leaving during loading | `loadMs`, `DropReason 'load'`; lockstep migration; `setLinkTimeout(loadMs + 5000)` | — |
| Each peer controls its seat's side; fog by alliance | — | `lanGame` teams, simulation |

### Online match → Sync and command delay

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Only commands synchronized, 0.1 s turns, host orders | `Lockstep` (`turnMs` 100, `turnTicks` 3) | Deterministic simulation |
| Commands sent any time; ~0.2 s delay | `submit`, `lead` 2 | Immediate feedback UI |
| Wait for a peer > 8 turns behind; show after 0.6 s; catch up after background | `lagTurns`, `waitShowMs`, `Lockstep.waiting`, `frameSteps` | Banner text ("waiting for…", "you (this device is behind)") |

### Online match → Speed, pause, help and quitting

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Speed fixed at 1× | — | `game.ts` |
| Pause host-only, moves to the new host | `Lockstep.isHost`; `authorize` rejects member `pause` | `canPause`, texts, banners |
| Help does not pause | — | `game.ts` |
| Exit with confirmation; side handed to AI | `session.leave()` → peers `onMember(false)` → `memberLost` → host drop `'left'` → `dropCommands` | Confirmation dialog |

### Online match → Drops and takeover

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Dropped / lagging / desynced side taken over by AI | `dropCommands` | `takeover` command in the simulation |
| Others see who and why, "the computer takes over" unless eliminated | `dropped(id, reason)` | `DROP_TEXT`, elimination check |
| Detection: page close (`bye`), 10 s link silence, 10 s host silence, 10 s stall, 60 s load, 10 s background | `leave()`; `PLAY_PING_MISSES`; `silentMs`; `stallMs`; `loadMs`; `visibility()` + `SelfDropReason 'hidden'` | `visibilitychange` → `ls.visibility(document.hidden)` |
| The peer that was frozen or hidden long enough to be replaced or dropped is the one that leaves ("left the match" for the old host), so the match never splits in two | `SelfDropReason 'frozen'` (or `'hidden'`), `freezeMarginMs` | Text for `frozen` |
| Checksums every 10 turns, host wins | `checkTurns`, `isCheckTurn`, `checksum`, `DropReason 'desync'` | `world.checksum` |
| Host drop: smallest id, missing turns refilled, old host's side to AI | Session migration + `Lockstep.hostChanged`; `dropCommands(oldHost, 'left')` | — |
| "the host dropped, switching" / "you are now the host" / "waiting for the host" | `Lockstep.migrating`, `isHost`, `hostSilentFor()` | Texts, `HOST_QUIET_MS` |
| Own drop dialog | `selfDropped(reason)` | `SELF_DROP_TEXT`, dialog |
| New host with no reports in 5 s leaves (3+ players) | `migrateMs`, `SelfDropReason 'isolated'` | Text |

### Online match → Spectating after defeat

Entirely game code (`game.ts`, `lanMatch.ts`). No shared-layer interface involved.

### Online match → Match chat

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| All / allies-only; allies = same team, online | `'chat'` channel; `Channel.send(id, …)` per ally; `Lockstep.members` for who is still in | `allies()`, `matchChat.ts` |
| Display, history, system lines, input-mode texts | — | `matchChat.ts`, `lanMatch.ts` |
| Limits as room chat; does not go through turns | `'chat'` channel (not `'lockstep'`) | `allowChatFrom` |
| Mute when the alliance is out; drop such messages on receipt; unmute at game over | — | `allianceOut`, `syncChatLock` |

### Online match → Results and back to the room

| Behaviour | Shared layer | Game code that remains |
|-----------|--------------|------------------------|
| Results, "back to the room" | `Lockstep.finish()` | `gameOver` |
| Back in the same room: ready cleared, dropped members' seats freed, AI kept, re-registered with a new code | `backToRoom(signal)`; `HostState.update`, `resync()` | Clearing ready; `reconcile` hook |
| A broken member–member link during the match is ruled on in the room; members back before the host wait for it | `room.ts` (`lost` reports on `backToRoom`, host's `heldLost`) | — |

### Known issues

| Known issue | Status in the shared layer |
|-------------|----------------------------|
| Link broken between two non-host members in a match, members return first, host leaves before returning: never ruled on | Fixed in `@pocketrts/net` 0.2.0: after a host change in the room phase, members report every link they still have marked down to the new host; a new host rules on reports it received before taking over (or holds them while still in the match); and a member that took over while still in the match removes the members whose links to it broke when it goes back to the room. Same rule as before (the larger id is removed). |
| Host and the second-smallest id leave at once in the room phase: the rest may all leave with a link error | Fixed in `@pocketrts/net` 0.2.0: a member whose link to the successor is already down asks the members it can reach and waits; once they confirm the successor is gone, the next id takes over and the room stays. A waiting member still leaves with `link` when it has no open link left, when the successor is alive and rules it out, or after about 30 s without an answer; under a genuine partition (some members cannot reach the successor but can reach each other) those members continue as a second room with their own host. See docs/product/netplay-rooms.md, "Host election and migration". |

## Gaps

No Pocket War behaviour lacks an interface. The ones that need more than a renamed call:

| Pocket War behaviour | Interface |
|----------------------|-----------|
| No room-state takeover broadcast while a match runs | `HostState` `reconcile` returning `null` (3.5) |
| The host edits the room state directly | `HostState.update` / `set` (3.5) |
| Kicks decided from room-state changes | Channel callbacks; `HostState` hooks stay pure (3.4, 3.5) |
| A fresh lockstep stream per match | `Channel.close()` and opening `'lockstep'` again (3.4, 3.7) |

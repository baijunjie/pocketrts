/**
 * Cloudflare Workers entry of the signaling service (production). Configuration: ../../wrangler.jsonc.
 *
 * Routing: a WebSocket upgrade to `/<game>` is checked against the registry in `env.GAMES` (parsed once per isolate).
 * An upgrade to a game that is not registered (unknown or malformed id) is accepted and closed at once with
 * `CLOSE.game` by the Worker itself, never reaching a Durable Object (no wake-up, no duration billed): browsers cannot
 * read an HTTP status from a failed upgrade, but they do see a close code. Each registered game has its own Durable Object (`Lobby`, addressed by
 * `idFromName(game)`) holding all of that game's connections and rooms, not one object per room.
 *
 * Resource use: connections are accepted with the WebSocket hibernation API, so an idle object can be evicted and is
 * not billed for duration; client heartbeats (ping) are answered by an auto-response without waking the object; there
 * are no timers or alarms (they would prevent hibernation); the object never relays match data. When an evicted
 * object wakes, its constructor runs again and rebuilds the core from each connection's attachment.
 */
import { DurableObject } from 'cloudflare:workers';
import { CLOSE, PING, PONG } from '@pocketrts/net/protocol';
import { SignalCore, type ConnState, type Effect } from '../core.js';
import { parseGames, resolveGame, type GamesConfig } from '../games.js';
import { netKey } from '../netKey.js';

export interface Env {
  LOBBY: DurableObjectNamespace<Lobby>;
  /** Game registry: a JSON string (`vars.GAMES` in wrangler.jsonc); an object is accepted too. */
  GAMES: string | GamesConfig;
}

/** Headers (not exported: the main module may only export handlers and classes) through which the Worker hands the computed network key and the game id to the Durable Object. */
const NET_HEADER = 'X-Signal-Net';
const GAME_HEADER = 'X-Signal-Game';
/** WebSocket tag carrying the game id (connection ids never contain ':', so it cannot collide with one). */
const GAME_TAG = 'game:';

const TEXT = { 'content-type': 'text/plain; charset=utf-8' };

let parsed: { raw: Env['GAMES']; games: GamesConfig } | undefined;

/** The registry, parsed once per isolate (and again only if the binding changes). Throws when invalid. */
function gamesOf(env: Env): GamesConfig {
  if (parsed?.raw !== env.GAMES) parsed = { raw: env.GAMES, games: parseGames(env.GAMES) };
  return parsed.games;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('pocketrts signal\n', { headers: TEXT });
    }
    let games: GamesConfig;
    try {
      games = gamesOf(env);
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      return new Response('invalid games config\n', { status: 500, headers: TEXT });
    }
    const game = resolveGame(games, new URL(req.url).pathname);
    if (game === null) return refuseGame();
    // Real client address: CF-Connecting-IP, filled in by Cloudflare (also under local wrangler dev)
    const headers = new Headers(req.headers);
    headers.set(NET_HEADER, netKey(req.headers.get('CF-Connecting-IP') ?? ''));
    headers.set(GAME_HEADER, game);
    const stub = env.LOBBY.get(env.LOBBY.idFromName(game));
    return stub.fetch(new Request(req.url, { headers }));
  },
} satisfies ExportedHandler<Env>;

/** Accept the upgrade in the Worker and close it at once with `CLOSE.game`. */
function refuseGame(): Response {
  const pair = new WebSocketPair();
  const [client, server] = [pair[0], pair[1]];
  server.accept();
  server.close(CLOSE.game, 'game');
  return new Response(null, { status: 101, webSocket: client });
}

/** One game's lobby: all of its connections and rooms. */
export class Lobby extends DurableObject<Env> {
  /** Created on the first connection, or in the constructor when woken with connections already attached. */
  private core: SignalCore | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    const sockets = ctx.getWebSockets();
    const game = sockets.length > 0 ? ctx.getTags(sockets[0]!).find(t => t.startsWith(GAME_TAG))?.slice(GAME_TAG.length) : undefined;
    if (game === undefined) return;
    const states: ConnState[] = [];
    for (const ws of sockets) {
      const s = ws.deserializeAttachment() as ConnState | null;
      if (s) states.push(s);
    }
    this.core = this.createCore(game);
    this.core.restore(states);
  }

  override async fetch(req: Request): Promise<Response> {
    const game = req.headers.get(GAME_HEADER);
    if (!game) return new Response('missing game\n', { status: 400, headers: TEXT });
    this.core ??= this.createCore(game);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const id = this.core.open(req.headers.get(NET_HEADER) ?? '?');
    // The connection id is the first tag, used to find the WebSocket again; the game tag survives eviction
    this.ctx.acceptWebSocket(server, [id, GAME_TAG + game]);
    this.flush([]);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const id = this.idOf(ws);
    if (id === undefined || !this.core) return ws.close(CLOSE.protocol, 'protocol');
    if (typeof message !== 'string') {
      this.flush([{ close: id, code: CLOSE.protocol, reason: 'protocol' }, ...this.core.close(id)]);
      return;
    }
    this.flush(this.core.message(id, message));
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const id = this.idOf(ws);
    if (id !== undefined && this.core) this.flush(this.core.close(id));
    // Complete the closing handshake; newer compatibility dates do it automatically and a second close throws, ignore it
    try {
      if (code >= 1000 && code <= 4999 && ![1004, 1005, 1006, 1015].includes(code)) ws.close(code, reason);
      else ws.close();
    } catch {
      /* already closed */
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    const id = this.idOf(ws);
    if (id !== undefined && this.core) this.flush(this.core.close(id));
  }

  private createCore(game: string): SignalCore {
    let limits: GamesConfig[string] | undefined;
    try {
      limits = gamesOf(this.env)[game];
    } catch {
      // The Worker refuses upgrades while the registry is invalid; connections already here keep the defaults
    }
    return new SignalCore({ limits });
  }

  private idOf(ws: WebSocket): string | undefined {
    return this.ctx.getTags(ws)[0];
  }

  /** Carry out the core's sends and closes, then write changed connection states back to their attachments. */
  private flush(effects: Effect[]): void {
    for (const e of effects) {
      if ('close' in e) {
        for (const ws of this.ctx.getWebSockets(e.close)) {
          try {
            ws.close(e.code, e.reason);
          } catch {
            /* already closed */
          }
        }
      } else {
        const text = JSON.stringify(e.msg);
        for (const ws of this.ctx.getWebSockets(e.to)) {
          try {
            ws.send(text);
          } catch {
            /* the peer is closing; wait for its close event */
          }
        }
      }
    }
    for (const id of this.core?.takeDirty() ?? []) {
      for (const ws of this.ctx.getWebSockets(id)) ws.serializeAttachment(this.core!.state(id));
    }
  }
}

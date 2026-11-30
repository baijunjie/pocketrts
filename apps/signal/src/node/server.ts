/**
 * Node entry of the signaling service (local development, LAN parties, tests; production runs on worker/index.ts).
 * One HTTP server; a WebSocket upgrade to `/<game>` joins that game's lobby. Each registered game gets its own
 * {@link SignalCore}, created on first use. An upgrade to a game that is not registered (unknown or malformed id) is
 * accepted and closed at once with `CLOSE.game`, without creating a lobby: browsers cannot read an HTTP status from a
 * failed upgrade, but they do see a close code.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { CLOSE, LIMITS, PING, PONG } from '@pocketrts/net/protocol';
import { WebSocketServer, type WebSocket } from 'ws';
import { SignalCore, type Effect } from '../core.js';
import { resolveGame, type GamesConfig } from '../games.js';
import { netKey } from '../netKey.js';

export interface SignalServerOptions {
  /** Registered games (allowlist) and their limits. */
  games: Readonly<GamesConfig>;
  /** Take the client address from the first `X-Forwarded-For` entry (only behind a trusted reverse proxy). */
  trustProxy?: boolean;
}

export interface SignalServer {
  /** The HTTP server; call `listen` on it. */
  readonly server: Server;
  /** Close every WebSocket and stop the HTTP server. */
  close(): Promise<void>;
}

interface Lobby {
  core: SignalCore;
  sockets: Map<string, WebSocket>;
}

export function createSignalServer(opts: SignalServerOptions): SignalServer {
  const games = opts.games;
  const lobbies = new Map<string, Lobby>();
  const lobbyOf = (game: string): Lobby => {
    let lobby = lobbies.get(game);
    if (!lobby) lobbies.set(game, (lobby = { core: new SignalCore({ limits: games[game] }), sockets: new Map() }));
    return lobby;
  };

  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('pocketrts signal\n');
  });
  // maxPayload slightly above the limit, so the core disconnects oversized messages with the "limit" close code
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.msgBytes * 4 });

  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const game = resolveGame(games, new URL(req.url ?? '/', 'http://localhost').pathname);
    if (game === null) {
      wss.handleUpgrade(req, socket, head, ws => ws.close(CLOSE.game, 'game'));
      return;
    }
    wss.handleUpgrade(req, socket, head, ws => connect(lobbyOf(game), ws, req));
  });

  function connect({ core, sockets }: Lobby, ws: WebSocket, req: IncomingMessage): void {
    const apply = (effects: Effect[]): void => {
      for (const e of effects) {
        if ('close' in e) {
          const target = sockets.get(e.close);
          sockets.delete(e.close);
          target?.close(e.code, e.reason);
        } else {
          sockets.get(e.to)?.send(JSON.stringify(e.msg));
        }
      }
    };
    const fwd = opts.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim() : '';
    const addr = fwd || req.socket.remoteAddress || '';
    const id = core.open(netKey(addr));
    sockets.set(id, ws);
    ws.on('message', (data, isBinary) => {
      if (isBinary) return apply([{ close: id, code: CLOSE.protocol, reason: 'protocol' }, ...core.close(id)]);
      const text = data.toString();
      if (text === PING) return ws.send(PONG);
      apply(core.message(id, text));
    });
    ws.on('close', () => {
      sockets.delete(id);
      apply(core.close(id));
    });
    ws.on('error', () => ws.close());
  }

  return {
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOSE, LIMITS, PING, PONG, SIGNAL_TICKET_PROTOCOL, type ServerMsg } from '@pocketrts/net/protocol';
import { loadWorkerGames } from '../../scripts/worker-env.js';

// A fixed registry, so that editing the deployed settings in apps/signal/.env cannot change these tests
const testGames = {
  demo: { origin: 'https://pocketrts.com', limits: {} },
  duel: { origin: 'https://duel.example.com', limits: { maxPlayers: 2, roomsPerNet: 1 } },
};

// Runtime classes: the Durable Object base class and WebSocket pairs (in-memory stand-ins here)
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}));

class FakeWs {
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  attachment: unknown = null;
  accepted = false;
  /** Make close / send throw, as when the peer is going away */
  throwOnClose = false;
  throwOnSend = false;
  send(text: string): void {
    if (this.throwOnSend) throw new Error('closing');
    this.sent.push(text);
  }
  accept(): void {
    this.accepted = true;
  }
  close(code?: number, reason?: string): void {
    if (this.throwOnClose) throw new Error('already closed');
    this.closedWith = { code, reason };
  }
  serializeAttachment(v: unknown): void {
    this.attachment = JSON.parse(JSON.stringify(v));
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
  msgs(): ServerMsg[] {
    return this.sent.map(s => JSON.parse(s) as ServerMsg);
  }
}

/** In-memory DurableObjectState: one ctx can be handed to several Lobby instances to simulate eviction and wake-up */
class FakeCtx {
  sockets: { ws: FakeWs; tags: string[] }[] = [];
  autoResponse: unknown = null;
  private redeemed = new Set<string>();
  storage = { sql: { exec: (sql: string, nonce: string) => {
    if (!sql.startsWith('INSERT')) return { rowsWritten: 0 };
    if (this.redeemed.has(nonce)) return { rowsWritten: 0 };
    this.redeemed.add(nonce);
    return { rowsWritten: 1 };
  } } };
  setWebSocketAutoResponse(p: unknown): void {
    this.autoResponse = p;
  }
  acceptWebSocket(ws: FakeWs, tags: string[]): void {
    this.sockets.push({ ws, tags });
  }
  getWebSockets(tag?: string): FakeWs[] {
    return this.sockets.filter(s => tag === undefined || s.tags.includes(tag)).map(s => s.ws);
  }
  getTags(ws: FakeWs): string[] {
    return this.sockets.find(s => s.ws === ws)?.tags ?? [];
  }
}

let pairs: FakeWs[][] = [];

class FakePair {
  0 = new FakeWs();
  1 = new FakeWs();
  constructor() {
    pairs.push([this[0], this[1]]);
  }
}

class FakeResponse {
  status: number;
  webSocket: unknown;
  headers: Headers;
  constructor(
    readonly body: unknown,
    init: { status?: number; webSocket?: unknown; headers?: ConstructorParameters<typeof Headers>[0] } = {},
  ) {
    this.status = init.status ?? 200;
    this.webSocket = init.webSocket;
    this.headers = new Headers(init.headers);
  }
  static json(body: unknown, init: { headers: Record<string, string> }): FakeResponse {
    return new FakeResponse(JSON.stringify(body), init);
  }
}

beforeEach(() => {
  pairs = [];
  vi.stubGlobal('__SIGNAL_WORKER_GAMES__', testGames);
  vi.stubGlobal('WebSocketPair', FakePair);
  vi.stubGlobal('WebSocketRequestResponsePair', class { constructor(readonly request: string, readonly response: string) {} });
  vi.stubGlobal('Response', FakeResponse);
});

/** The Workers entry only typechecks under Workers types (tsconfig.worker.json), not with these Node-typed tests: load it by runtime path and declare the minimal types used here */
interface Lobby {
  fetch(req: Request): Promise<unknown>;
  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void>;
  webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void>;
  webSocketError(ws: WebSocket): Promise<void>;
}
interface WorkerModule {
  default: { fetch(req: Request, env: unknown): Promise<unknown> };
  Lobby: new (ctx: never, env: never) => Lobby;
}
const WORKER_PATH = '../../src/worker/index.ts';

async function load(): Promise<WorkerModule> {
  return (await import(/* @vite-ignore */ WORKER_PATH)) as WorkerModule;
}

const ENV = {};

/** Connect a client: returns the server-side FakeWs (Lobby sends to it; client messages enter through Lobby.webSocketMessage) */
async function connect(lobby: Lobby, net = 'lan', game = 'demo') {
  const res = (await lobby.fetch(new Request(`https://x/${game}`, {
    headers: { 'X-Signal-Net': net, 'X-Signal-Game': game, 'X-Signal-Ticket-Nonce': crypto.randomUUID(), Upgrade: 'websocket' },
  }))) as unknown as FakeResponse;
  expect(res.status).toBe(101);
  const server = pairs.at(-1)![1];
  return {
    ws: server,
    send: (m: object | string) => lobby.webSocketMessage(server as unknown as WebSocket, typeof m === 'string' ? m : JSON.stringify(m)),
    msgs: () => server.msgs(),
    last: () => server.msgs().at(-1),
  };
}

async function setup() {
  const { Lobby } = await load();
  const ctx = new FakeCtx();
  const lobby = new Lobby(ctx as never, ENV as never);
  return { Lobby, ctx, lobby };
}

/** A fake Durable Object namespace recording the names asked for and the requests forwarded to each object. */
function fakeNamespace() {
  const names: string[] = [];
  const forwarded: { name: string; req: Request }[] = [];
  return {
    names,
    forwarded,
    LOBBY: {
      idFromName: (n: string) => (names.push(n), { name: n }),
      get: (id: { name: string }) => ({ fetch: (req: Request) => (forwarded.push({ name: id.name, req }), Promise.resolve('ok')) }),
    },
  };
}

const upgrade = (path: string, headers: Record<string, string> = {}) => new Request(`https://x${path}`, { headers: { Upgrade: 'websocket', ...headers } });
const globalFetch = globalThis.fetch;

describe('Worker: protected upgrades', () => {
  const origin = 'https://pocketrts.com';
  const ip = '203.0.113.9';
  const env = {
    TURNSTILE_SECRET: 'test-turnstile-secret', SIGNAL_TICKET_SECRET: 'test-signal-secret',
  };
  const issue = () => new Request('https://x/ticket/demo', {
    method: 'POST', headers: { Origin: origin, 'CF-Connecting-IP': ip }, body: 'challenge-token',
  });

  it('requires a valid challenge and rejects direct, cross-origin, forged and replayed upgrades', async () => {
    const { default: worker, Lobby } = await load();
    const ns = fakeNamespace();
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'pocketrts.com', action: 'other' }) });
    vi.stubGlobal('fetch', fetch);
    try {
      const config = { ...env, LOBBY: ns.LOBBY };
      const handle = (req: Request) => worker.fetch(req, config) as Promise<FakeResponse>;
      const removed = await handle(new Request('https://x/ticket/removed', { method: 'POST', headers: { Origin: origin }, body: 'challenge-token' }));
      expect(removed.status).toBe(404);
      expect(removed.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect((await handle(upgrade('/demo', { Origin: origin }))).status).toBe(403);
      expect((await handle(issue())).status).toBe(403);
      fetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, hostname: 'pocketrts.com', action: 'netplay' }) });
      const issued = await handle(issue());
      expect(issued.status).toBe(200);
      expect(issued.headers.get('Access-Control-Allow-Origin')).toBe(origin);
      const { ticket } = JSON.parse(String(issued.body)) as { ticket: string };
      const headers = { Origin: origin, 'CF-Connecting-IP': ip, 'Sec-WebSocket-Protocol': `${SIGNAL_TICKET_PROTOCOL}, ${ticket}` };
      expect((await handle(upgrade('/demo', { ...headers, Origin: 'https://other.example.com' }))).status).toBe(403);
      expect((await handle(upgrade('/demo', { ...headers, 'CF-Connecting-IP': '203.0.113.10' }))).status).toBe(403);
      expect((await handle(upgrade('/demo', { ...headers, 'CF-Connecting-IP': '' }))).status).toBe(403);
      expect((await handle(upgrade('/duel', { ...headers, Origin: 'https://duel.example.com' }))).status).toBe(403);
      expect((await handle(upgrade('/demo', { ...headers, 'Sec-WebSocket-Protocol': `${headers['Sec-WebSocket-Protocol']}00` }))).status).toBe(403);
      expect(ns.forwarded).toHaveLength(0);

      const ctx = new FakeCtx();
      const lobby = new Lobby(ctx as never, config as never);
      await handle(upgrade('/signal/demo/', { ...headers, 'X-Signal-Ticket-Nonce': 'forged', 'X-Signal-Game': 'duel', 'X-Signal-Net': 'forged' }));
      const req = ns.forwarded[0]!.req;
      expect(ns.names).toEqual(['demo']);
      expect(req.headers.get('X-Signal-Game')).toBe('demo');
      expect(req.headers.get('X-Signal-Net')).toBe('4:203.0.113.9');
      expect(req.headers.get('X-Signal-Ticket-Nonce')).toMatch(/^[a-f0-9]{64}$/);
      expect(req.headers.has('Sec-WebSocket-Protocol')).toBe(false);
      const accepted = await lobby.fetch(req) as FakeResponse;
      expect(accepted.status).toBe(101);
      expect(accepted.headers.get('Sec-WebSocket-Protocol')).toBe(SIGNAL_TICKET_PROTOCOL);
      const restored = new Lobby(ctx as never, config as never);
      expect((await restored.fetch(req) as FakeResponse).status).toBe(403);
    } finally {
      vi.stubGlobal('fetch', globalFetch);
    }
  });
});

describe('Worker: routing to Durable Objects', () => {
  it('answers requests that are not WebSocket upgrades with a line of text, without touching any object', async () => {
    const { default: worker } = await load();
    const ns = fakeNamespace();
    const res = (await worker.fetch(new Request('https://x/demo'), { ...ENV, LOBBY: ns.LOBBY } as never)) as unknown as FakeResponse;
    expect(res.status).toBe(200);
    expect(String(res.body)).toContain('pocketrts signal');
    expect(ns.names).toEqual([]);
  });

  it('refuses upgrades without a ticket even when the ticket secrets are unset', async () => {
    const { default: worker } = await load();
    const ns = fakeNamespace();
    const env = { ...ENV, LOBBY: ns.LOBBY };
    const res = await worker.fetch(upgrade('/demo'), env) as FakeResponse;
    expect(res.status).toBe(403);
    expect(ns.names).toEqual([]);
    expect(ns.forwarded).toEqual([]);
  });

  it('rejects an upgrade to an unknown or malformed game without opening a socket', async () => {
    const { default: worker } = await load();
    const ns = fakeNamespace();
    for (const path of ['/', '/nope', '/Demo', '/constructor', '/de_mo']) {
      const res = (await worker.fetch(upgrade(path), { ...ENV, LOBBY: ns.LOBBY } as never)) as unknown as FakeResponse;
      expect(res.status, path).toBe(404);
    }
    expect(ns.names).toEqual([]);
    expect(pairs).toEqual([]);
  });

  it('refuses a ticket without a client address before verifying the challenge', async () => {
    const { default: worker } = await load();
    const ns = fakeNamespace();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      const req = new Request('https://x/ticket/demo', { method: 'POST', headers: { Origin: 'https://pocketrts.com' }, body: 'challenge-token' });
      const env = { TURNSTILE_SECRET: 'test-turnstile-secret', SIGNAL_TICKET_SECRET: 'test-signal-secret', LOBBY: ns.LOBBY };
      expect((await worker.fetch(req, env) as FakeResponse).status).toBe(403);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.stubGlobal('fetch', globalFetch);
    }
  });

  it('uses the bundled game registry and page origins independently of stale runtime variables', async () => {
    const { default: worker } = await load();
    const ns = fakeNamespace();
    const env = { GAMES: '{"solo":{}}', SIGNAL_ORIGINS: '{"demo":"https://other.example.com"}', LOBBY: ns.LOBBY };
    expect((await worker.fetch(upgrade('/solo'), env) as FakeResponse).status).toBe(404);
    const issue = (origin: string) => new Request('https://x/ticket/demo', { method: 'POST', headers: { Origin: origin }, body: 'challenge-token' });
    expect((await worker.fetch(issue('https://other.example.com'), env) as FakeResponse).status).toBe(403);
    expect((await worker.fetch(issue('https://pocketrts.com'), env) as FakeResponse).status).toBe(503);
    expect(ns.names).toEqual([]);
  });
});

describe('Lobby: per-game limits', () => {
  it('rejects an unticketed upgrade and closes legacy sockets restored after deployment', async () => {
    const { Lobby, ctx, lobby } = await setup();
    const req = upgrade('/demo', { 'X-Signal-Game': 'demo' });
    expect((await lobby.fetch(req) as FakeResponse).status).toBe(403);
    const legacy = new FakeWs();
    ctx.acceptWebSocket(legacy, ['legacy-id', 'game:demo']);
    new Lobby(ctx as never, ENV as never);
    expect(legacy.closedWith).toEqual({ code: 1008, reason: 'ticket required' });
  });

  it('applies the limits of the game named by the Worker', async () => {
    const { lobby } = await setup();
    const big = await connect(lobby, 'lan', 'duel');
    await big.send({ t: 'hello', version: 'v1' });
    expect(big.last()).toEqual({ t: 'limits', limits: { maxPlayers: 2, minPlayers: 2, roomsPerNet: 1 } });
    await big.send({ t: 'host', name: 'r', hostName: 'h', max: 3 });
    expect(big.last()).toEqual({ t: 'refused', reason: 'limits' });
    expect(big.ws.closedWith).toBeNull();
    const a = await connect(lobby, 'lan', 'duel');
    await a.send({ t: 'hello', version: 'v1' });
    await a.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(a.last()?.t).toBe('hosted');
    const b = await connect(lobby, 'lan', 'duel');
    await b.send({ t: 'hello', version: 'v1' });
    await b.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(b.last()).toEqual({ t: 'refused', reason: 'rooms' });
  });

  it('keeps the game across eviction (from the socket tag) and still applies its limits', async () => {
    const { Lobby, ctx, lobby } = await setup();
    const a = await connect(lobby, 'lan', 'duel');
    await a.send({ t: 'hello', version: 'v1' });
    await a.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    // Woken with sockets attached: the room count of the restored core still counts against roomsPerNet
    const lobby2 = new Lobby(ctx as never, ENV as never);
    const c = await connect(lobby2, 'lan', 'duel');
    await c.send({ t: 'hello', version: 'v1' });
    await c.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(c.last()).toEqual({ t: 'refused', reason: 'rooms' });
    // Woken by a message, not a request: the game, and so its limits, come from the socket tag
    const lobby3 = new Lobby(ctx as never, ENV as never);
    await lobby3.webSocketMessage(c.ws as unknown as WebSocket, JSON.stringify({ t: 'host', name: 'r', hostName: 'h', max: 3 }));
    expect(c.last()).toEqual({ t: 'refused', reason: 'limits' });
    await lobby3.webSocketMessage(c.ws as unknown as WebSocket, JSON.stringify({ t: 'hello', version: 'v1' }));
    expect(c.last()).toEqual({ t: 'limits', limits: { maxPlayers: 2, minPlayers: 2, roomsPerNet: 1 } });
  });

  it('refuses a request without the game header', async () => {
    const { lobby } = await setup();
    const res = (await lobby.fetch(new Request('https://x/demo', { headers: { 'X-Signal-Net': 'lan' } }))) as unknown as FakeResponse;
    expect(res.status).toBe(400);
  });
});

describe('Lobby: hibernation API and messages', () => {
  it('sets the heartbeat auto-response (ping → pong) in the constructor, so heartbeats never wake the object', async () => {
    const { ctx } = await setup();
    expect(ctx.autoResponse).toMatchObject({ request: PING, response: PONG });
  });

  it('accepts a hibernatable WebSocket tagged with its connection id and game, answers 101, and saves the state in the attachment', async () => {
    const { ctx, lobby } = await setup();
    await connect(lobby);
    expect(ctx.sockets).toHaveLength(1);
    expect(ctx.sockets[0].tags).toEqual([expect.any(String), 'game:demo', 'verified-ticket']);
    const state = ctx.sockets[0].ws.attachment as { id: string; net: string };
    expect(state.id).toBe(ctx.sockets[0].tags[0]);
    expect(state.net).toBe('lan');
  });

  it('host, watch and join: messages flow through the right sockets and state changes are written back to attachments', async () => {
    const { ctx, lobby } = await setup();
    const w = await connect(lobby);
    const h = await connect(lobby);
    const j = await connect(lobby, 'elsewhere');
    await w.send({ t: 'hello', version: 'v1' });
    await w.send({ t: 'watch' });
    await h.send({ t: 'hello', version: 'v1' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4, password: 'pw' });
    const hosted = h.last() as Extract<ServerMsg, { t: 'hosted' }>;
    expect(hosted.t).toBe('hosted');
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toMatchObject([{ name: 'room', locked: true }]);
    await j.send({ t: 'hello', version: 'v1' });
    await j.send({ t: 'join', code: hosted.code, password: 'pw' });
    expect(j.last()).toMatchObject({ t: 'joining', room: hosted.room });
    expect(h.last()).toMatchObject({ t: 'peer' });
    // The host's attachment carries the room, without the plain password (hash only)
    const saved = ctx.sockets[1].ws.attachment as { room?: { code: string } };
    expect(saved.room?.code).toBe(hosted.code);
    expect(JSON.stringify(saved)).not.toContain('"password"');
    expect(JSON.stringify(saved)).not.toMatch(/:"pw"/);
  });

  it('evicted and woken: a new instance rebuilds the room table from attachments and lists, joins, forwards and withdraws as before', async () => {
    const { Lobby, ctx, lobby } = await setup();
    const w = await connect(lobby);
    const h = await connect(lobby);
    await w.send({ t: 'hello', version: 'v1' });
    await w.send({ t: 'watch' });
    await h.send({ t: 'hello', version: 'v1' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4, password: 'pw' });
    const hosted = h.last() as Extract<ServerMsg, { t: 'hosted' }>;
    const j = await connect(lobby);
    await j.send({ t: 'hello', version: 'v1' });
    await j.send({ t: 'join', room: hosted.room, password: 'pw' });
    // Wake-up: same sockets, a new Lobby instance (its in-memory core starts empty)
    const lobby2 = new Lobby(ctx as never, ENV as never);
    const send = (c: typeof w, m: object) => lobby2.webSocketMessage(c.ws as unknown as WebSocket, JSON.stringify(m));
    // Handshake forwarding: the joiner is still joining
    const jid = ctx.getTags(j.ws as never)[0];
    const hid = ctx.getTags(h.ws as never)[0];
    h.ws.sent.length = 0;
    await send(j, { t: 'signal', to: hid, data: 'sdp' });
    expect(h.msgs()).toEqual([{ t: 'signal', from: jid, data: 'sdp' }]);
    // A newcomer joins by code (the password is still checked)
    const k = await connect(lobby2);
    await k.send({ t: 'hello', version: 'v1' });
    await k.send({ t: 'join', code: hosted.code, password: 'bad' });
    expect(k.ws.msgs().at(-1)).toEqual({ t: 'refused', reason: 'password' });
    await k.send({ t: 'join', code: hosted.code, password: 'pw' });
    expect(k.ws.msgs().at(-1)).toMatchObject({ t: 'joining', room: hosted.room });
    // The watcher's subscription was restored too: it gets the emptied list when the host leaves
    await lobby2.webSocketClose(h.ws as unknown as WebSocket, 1000, 'bye');
    expect(w.msgs().at(-1)).toEqual({ t: 'rooms', list: [] });
  });

  it('close and error: the core withdraws the room and notifies; valid close codes are echoed, a throwing close is ignored', async () => {
    const { lobby } = await setup();
    const w = await connect(lobby);
    const h = await connect(lobby);
    await w.send({ t: 'hello', version: 'v1' });
    await w.send({ t: 'watch' });
    await h.send({ t: 'hello', version: 'v1' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4 });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(1);
    h.ws.throwOnClose = true;
    await expect(lobby.webSocketClose(h.ws as unknown as WebSocket, 1000, 'bye')).resolves.toBeUndefined();
    expect(w.last()).toEqual({ t: 'rooms', list: [] });
    // Codes such as 1006 cannot be sent back: close without arguments
    const h2 = await connect(lobby);
    await h2.send({ t: 'hello', version: 'v1' });
    await h2.send({ t: 'host', name: 'room', hostName: 'Bob', max: 4 });
    await lobby.webSocketClose(h2.ws as unknown as WebSocket, 1006, '');
    expect(h2.ws.closedWith).toEqual({ code: undefined, reason: undefined });
    expect(w.last()).toEqual({ t: 'rooms', list: [] });
    const h3 = await connect(lobby);
    await h3.send({ t: 'hello', version: 'v1' });
    await h3.send({ t: 'host', name: 'room', hostName: 'Carol', max: 4 });
    await lobby.webSocketError(h3.ws as unknown as WebSocket);
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toEqual([]);
  });

  it('when the core asks to disconnect (limits), closes that socket with the matching code', async () => {
    const { lobby } = await setup();
    const c = await connect(lobby);
    await c.send({ t: 'hello', version: 'x'.repeat(LIMITS.msgBytes) });
    expect(c.ws.closedWith).toEqual({ code: CLOSE.limit, reason: 'limit' });
    const d = await connect(lobby);
    await d.send('not json');
    expect(d.ws.closedWith).toEqual({ code: CLOSE.protocol, reason: 'protocol' });
  });

  it('a binary message disconnects as malformed and withdraws its room; unknown sockets are closed', async () => {
    const { lobby } = await setup();
    const w = await connect(lobby);
    const h = await connect(lobby);
    await w.send({ t: 'hello', version: 'v1' });
    await w.send({ t: 'watch' });
    await h.send({ t: 'hello', version: 'v1' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4 });
    await lobby.webSocketMessage(h.ws as unknown as WebSocket, new ArrayBuffer(4));
    expect(h.ws.closedWith).toEqual({ code: CLOSE.protocol, reason: 'protocol' });
    expect(w.last()).toEqual({ t: 'rooms', list: [] });
    const stranger = new FakeWs();
    await lobby.webSocketMessage(stranger as unknown as WebSocket, '{"t":"watch"}');
    expect(stranger.closedWith).toEqual({ code: CLOSE.protocol, reason: 'protocol' });
  });

  it('a send that throws for a closing peer does not affect delivery to others', async () => {
    const { lobby } = await setup();
    const w1 = await connect(lobby);
    const w2 = await connect(lobby);
    for (const w of [w1, w2]) {
      await w.send({ t: 'hello', version: 'v1' });
      await w.send({ t: 'watch' });
    }
    w1.ws.throwOnSend = true;
    const h = await connect(lobby);
    await h.send({ t: 'hello', version: 'v1' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4 });
    expect((w2.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(1);
  });

  it('connections from different networks cannot see each other\'s rooms (network key from the Worker\'s header)', async () => {
    const { lobby } = await setup();
    const near = await connect(lobby, '4:1.1.1.1');
    const far = await connect(lobby, '4:2.2.2.2');
    const h = await connect(lobby, '4:1.1.1.1');
    for (const c of [near, far, h]) await c.send({ t: 'hello', version: 'v1' });
    await near.send({ t: 'watch' });
    await far.send({ t: 'watch' });
    await h.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4 });
    expect((near.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(1);
    expect((far.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(0);
  });
});

describe('Worker: deployed settings', () => {
  it('accepts the game registry committed in apps/signal/.env', async () => {
    vi.resetModules();
    vi.stubGlobal('__SIGNAL_WORKER_GAMES__', loadWorkerGames());
    const { workerGames } = await import('../../src/worker/config.js');
    expect(Object.keys(workerGames).length).toBeGreaterThan(0);
  });
});

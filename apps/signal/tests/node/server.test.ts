import type { AddressInfo } from 'node:net';
import { CLOSE, LIMITS, PING, PONG, type ServerMsg } from '@pocketrts/net/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { GamesConfig } from '../../src/games.js';
import { listenAddress } from '../../src/node/config.js';
import { createSignalServer, type SignalServer } from '../../src/node/server.js';

const GAMES: GamesConfig = { demo: {}, duel: { maxPlayers: 2, roomsPerNet: 1 } };

let running: SignalServer[] = [];
let sockets: WebSocket[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const ws of sockets) ws.terminate();
  await Promise.all(running.map(s => s.close()));
  running = [];
  sockets = [];
});

/** Start a server on a free loopback port; returns its base URL. */
async function start(opts: { trustProxy?: boolean; games?: GamesConfig } = {}): Promise<string> {
  const s = createSignalServer({ games: opts.games ?? GAMES, trustProxy: opts.trustProxy });
  running.push(s);
  await new Promise<void>(resolve => s.server.listen(0, '127.0.0.1', resolve));
  return `127.0.0.1:${(s.server.address() as AddressInfo).port}`;
}

/** A real WebSocket client with a message log and helpers to wait for messages or the close. */
async function client(base: string, game = 'demo', headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://${base}/${game}`, { headers });
  sockets.push(ws);
  const texts: string[] = [];
  const waiters: (() => void)[] = [];
  let closed: { code: number; reason: string } | undefined;
  const wake = (): void => void waiters.splice(0).forEach(w => w());
  ws.on('message', data => {
    texts.push(String(data));
    wake();
  });
  ws.on('close', (code, reason) => {
    closed = { code, reason: String(reason) };
    wake();
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  const msgs = (): ServerMsg[] => texts.filter(t => t !== PONG).map(t => JSON.parse(t) as ServerMsg);
  /** Wait until the predicate holds (checked after every message and on close). */
  const until = async <T>(check: () => T | undefined, what: string): Promise<T> => {
    const deadline = Date.now() + 3000;
    for (;;) {
      const v = check();
      if (v !== undefined) return v;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>(resolve => {
        waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
  };
  return {
    ws,
    texts,
    msgs,
    send: (m: object | string) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    /** Wait for the n-th (1-based) message of type t, counting from the start of the connection. */
    next: <K extends ServerMsg['t']>(t: K, n = 1) =>
      until(() => msgs().filter((m): m is Extract<ServerMsg, { t: K }> => m.t === t)[n - 1], `${t} #${n}`),
    closed: () => until(() => closed, 'close'),
  };
}

type Client = Awaited<ReturnType<typeof client>>;

async function hello(c: Client): Promise<void> {
  c.send({ t: 'hello', version: 'v1' });
}

/** Watch and return the first list; the n-th list can then be awaited with next('rooms', n). */
async function watch(c: Client): Promise<ServerMsg[]> {
  await hello(c);
  c.send({ t: 'watch' });
  await c.next('rooms');
  return c.msgs();
}

async function host(c: Client, extra: object = {}) {
  await hello(c);
  c.send({ t: 'host', name: 'room', hostName: 'Alice', max: 2, ...extra });
  return c.next('hosted');
}

/** Upgrade to a path and resolve with the close code the server sent, and whether any message came before it. */
function closeCode(base: string, path: string): Promise<{ code: number; messages: number }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}${path}`);
    sockets.push(ws);
    let messages = 0;
    ws.on('message', () => messages++);
    ws.on('unexpected-response', (_req, res) => reject(new Error(`${path} answered HTTP ${res.statusCode}`)));
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', version: 'v1' })));
    ws.on('close', code => resolve({ code, messages }));
    ws.on('error', () => {});
  });
}

describe('Node entry over real WebSockets', () => {
  it('answers plain HTTP with a line of text', async () => {
    const base = await start();
    const res = await fetch(`http://${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/plain');
    expect(await res.text()).toContain('pocketrts signal');
  });

  it('host, watch and join go through the core as JSON text to the right sockets', async () => {
    const base = await start();
    const w = await client(base);
    await watch(w);
    const h = await client(base);
    const hosted = await host(h, { max: 4 });
    const list = await w.next('rooms', 2);
    expect(list.list).toMatchObject([{ room: hosted.room, name: 'room', max: 4 }]);
    const j = await client(base);
    await hello(j);
    j.send({ t: 'join', code: hosted.code });
    expect(await j.next('joining')).toMatchObject({ room: hosted.room });
    const peer = await h.next('peer');
    // The handshake is forwarded between host and joiner
    j.send({ t: 'signal', to: (await j.next('joining')).peer, data: 'offer' });
    expect(await h.next('signal')).toEqual({ t: 'signal', from: peer.peer, data: 'offer' });
  });

  it('groups by the socket address; X-Forwarded-For is ignored unless trustProxy is set', async () => {
    const base = await start();
    const w = await client(base, 'demo', { 'x-forwarded-for': '10.0.0.1' });
    await watch(w);
    const spoof = await client(base, 'demo', { 'x-forwarded-for': '10.0.0.2' });
    await host(spoof);
    // Both are 127.0.0.1 to the server: same network despite different forwarded addresses
    expect((await w.next('rooms', 2)).list).toHaveLength(1);

    const proxied = await start({ trustProxy: true });
    const near = await client(proxied, 'demo', { 'x-forwarded-for': '203.0.113.7, 10.9.9.9' });
    const far = await client(proxied, 'demo', { 'x-forwarded-for': '198.51.100.1' });
    await watch(near);
    await watch(far);
    const h = await client(proxied, 'demo', { 'x-forwarded-for': '203.0.113.7' });
    await host(h);
    expect((await near.next('rooms', 2)).list).toHaveLength(1);
    // Without the header the socket address is used: 127.0.0.1 is yet another network
    const local = await client(proxied);
    await watch(local);
    expect((await local.next('rooms')).list).toHaveLength(0);
    expect(far.msgs().filter(m => m.t === 'rooms')).toHaveLength(1);
  });

  it('answers ping with pong outside the core (no rate limit)', async () => {
    const base = await start();
    const c = await client(base);
    for (let i = 0; i < LIMITS.burst * 3; i++) c.send(PING);
    await new Promise<void>((resolve, reject) => {
      const t = setInterval(() => {
        if (c.texts.length >= LIMITS.burst * 3) clearInterval(t), resolve();
      }, 10);
      setTimeout(() => (clearInterval(t), reject(new Error('missing pongs'))), 3000);
    });
    expect(c.texts).toEqual(Array(LIMITS.burst * 3).fill(PONG));
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('closes on a binary frame with the protocol code and withdraws its room', async () => {
    const base = await start();
    const w = await client(base);
    await watch(w);
    const h = await client(base);
    await host(h);
    await w.next('rooms', 2);
    h.ws.send(Buffer.from([1, 2, 3]));
    expect((await h.closed()).code).toBe(CLOSE.protocol);
    expect(await w.next('rooms', 3)).toEqual({ t: 'rooms', list: [] });
  });

  it('closes oversized messages with the limit code from the core, not the socket library', async () => {
    const base = await start();
    const c = await client(base);
    c.send({ t: 'hello', version: 'x'.repeat(LIMITS.msgBytes) });
    expect(await c.closed()).toEqual({ code: CLOSE.limit, reason: 'limit' });
  });

  it('a close the core asks for is handled once: the close event that follows does not withdraw or push again', async () => {
    const base = await start();
    const w = await client(base);
    await watch(w);
    const h = await client(base);
    await host(h);
    await w.next('rooms', 2);
    h.send({ t: 'hello', version: 'x'.repeat(LIMITS.msgBytes) });
    expect((await h.closed()).code).toBe(CLOSE.limit);
    expect(await w.next('rooms', 3)).toEqual({ t: 'rooms', list: [] });
    // Give the server's own close event time to run, then check nothing else reached the watcher
    const late = await client(base);
    await watch(late);
    await late.next('rooms');
    expect(w.msgs().filter(m => m.t === 'rooms')).toHaveLength(3);
    // The lobby still works
    expect(await host(await client(base))).toMatchObject({ t: 'hosted' });
    expect(await w.next('rooms', 4)).toMatchObject({ list: [{ name: 'room' }] });
  });

  it('closes the connection when its socket reports an error, and withdraws its room', async () => {
    const accepted: WebSocket[] = [];
    const orig = WebSocketServer.prototype.handleUpgrade;
    vi.spyOn(WebSocketServer.prototype, 'handleUpgrade').mockImplementation(function (this: WebSocketServer, req, socket, head, cb) {
      orig.call(this, req, socket, head, (ws, r) => {
        accepted.push(ws);
        cb(ws, r);
      });
    });
    const base = await start();
    const w = await client(base);
    await watch(w);
    const h = await client(base);
    await host(h);
    await w.next('rooms', 2);
    accepted[1]!.emit('error', new Error('boom'));
    await h.closed();
    expect(await w.next('rooms', 3)).toEqual({ t: 'rooms', list: [] });
  });

  it('withdraws the room when the host disconnects', async () => {
    const base = await start();
    const w = await client(base);
    await watch(w);
    const h = await client(base);
    await host(h);
    await w.next('rooms', 2);
    h.ws.close();
    expect(await w.next('rooms', 3)).toEqual({ t: 'rooms', list: [] });
  });
});

describe('games on one Node server', () => {
  it('accepts an upgrade to an unknown or malformed game id and closes it at once with CLOSE.game', async () => {
    const base = await start();
    for (const path of ['/nope', '/Demo', '/', '/constructor']) {
      expect(await closeCode(base, path), path).toEqual({ code: CLOSE.game, messages: 0 });
    }
    // A registered game under a base path and with a trailing slash is accepted
    const ok = await client(base, 'signal/demo/');
    expect(ok.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('two games on the same network cannot see each other\'s rooms', async () => {
    const base = await start();
    const demoWatcher = await client(base, 'demo');
    const duelWatcher = await client(base, 'duel');
    await watch(demoWatcher);
    await watch(duelWatcher);
    const h = await client(base, 'duel');
    await host(h);
    expect((await duelWatcher.next('rooms', 2)).list).toHaveLength(1);
    // A late demo watcher still sees an empty list, and nothing was pushed to the first one
    const late = await client(base, 'demo');
    await watch(late);
    expect((await late.next('rooms')).list).toEqual([]);
    expect(demoWatcher.msgs().filter(m => m.t === 'rooms')).toHaveLength(1);
  });

  it('a room code or room id from one game does not resolve in another', async () => {
    const base = await start();
    const hosted = await host(await client(base, 'duel'));
    const j = await client(base, 'demo');
    await hello(j);
    j.send({ t: 'join', code: hosted.code });
    expect(await j.next('refused')).toEqual({ t: 'refused', reason: 'no-room' });
    j.send({ t: 'join', room: hosted.room });
    expect(await j.next('refused', 2)).toEqual({ t: 'refused', reason: 'no-room' });
    const k = await client(base, 'duel');
    await hello(k);
    k.send({ t: 'join', code: hosted.code });
    expect(await k.next('joining')).toMatchObject({ room: hosted.room });
  });

  it('refuses invalid text with text and keeps the connection (no disconnect for a client to reconnect over)', async () => {
    const base = await start();
    const c = await client(base, 'demo');
    c.send({ t: 'hello', version: 'x'.repeat(LIMITS.textLen + 1) });
    expect(await c.next('refused')).toEqual({ t: 'refused', reason: 'text' });
    await hello(c);
    c.send({ t: 'host', name: 'r'.repeat(LIMITS.textLen + 1), hostName: 'h', max: 2 });
    expect(await c.next('refused', 2)).toEqual({ t: 'refused', reason: 'text' });
    c.send({ t: 'join', code: 'C'.repeat(LIMITS.textLen + 1) });
    expect(await c.next('refused', 3)).toEqual({ t: 'refused', reason: 'text' });
    expect(await host(c)).toMatchObject({ t: 'hosted' });
    expect(c.ws.readyState).toBe(WebSocket.OPEN);
  });

  it('per-game limits apply independently', async () => {
    const base = await start();
    // duel: maxPlayers 2, roomsPerNet 1
    const big = await client(base, 'duel');
    await hello(big);
    expect(await big.next('limits')).toEqual({ t: 'limits', limits: { maxPlayers: 2, minPlayers: 2, roomsPerNet: 1 } });
    big.send({ t: 'host', name: 'r', hostName: 'h', max: 3 });
    expect(await big.next('refused')).toEqual({ t: 'refused', reason: 'limits' });
    // The connection stays and can host a size within the limits
    big.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(await big.next('hosted')).toMatchObject({ t: 'hosted' });
    const second = await client(base, 'duel');
    await hello(second);
    second.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(await second.next('refused')).toEqual({ t: 'refused', reason: 'rooms' });
    // demo: defaults (maxPlayers 8, roomsPerNet 8), unaffected by duel's rooms and limits
    expect(await host(await client(base, 'demo'), { max: 3 })).toMatchObject({ t: 'hosted' });
    expect(await host(await client(base, 'demo'), { max: 8 })).toMatchObject({ t: 'hosted' });
  });
});

describe('Node entry configuration', () => {
  it('listens on 0.0.0.0:8787 by default; PORT and HOST change it', () => {
    expect(listenAddress({})).toEqual({ port: 8787, host: '0.0.0.0' });
    expect(listenAddress({ PORT: '', HOST: '' })).toEqual({ port: 8787, host: '0.0.0.0' });
    expect(listenAddress({ PORT: 'abc' })).toEqual({ port: 8787, host: '0.0.0.0' });
    expect(listenAddress({ PORT: '9001', HOST: '127.0.0.1' })).toEqual({ port: 9001, host: '127.0.0.1' });
    expect(listenAddress({ PORT: '1' }).port).toBe(1);
    expect(listenAddress({ PORT: '65535' }).port).toBe(65535);
  });

  it('falls back to 8787 for a PORT that is not an integer from 1 to 65535', () => {
    for (const PORT of ['-1', '1.5', '0', '65536', '70000', 'abc', '80abc', 'Infinity']) {
      expect(listenAddress({ PORT }).port, PORT).toBe(8787);
    }
  });
});

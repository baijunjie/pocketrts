import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, SIGNAL_TICKET_PROTOCOL } from '../src/protocol.js';
import { REQUEST_MS, RefusedError, SignalClient } from '../src/signalClient.js';
import { FakeSignalServer } from './fakes.js';

let server: FakeSignalServer;
beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeSignalServer();
});
afterEach(() => vi.useRealTimers());

const tick = async (ms = 50): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));

/** Advance fake time until p settles (at most 20 s); return its result or throw its error */
async function until<T>(p: Promise<T>): Promise<T> {
  let out: { v: T } | { e: unknown } | undefined;
  p.then(v => (out = { v }), e => (out = { e }));
  for (let t = 0; t < 20_000 && !out; t += 50) await tick(50);
  if (!out) throw new Error('did not settle');
  if ('e' in out) throw out.e;
  return out.v;
}

describe('signaling client', () => {
  it('reconnects after a disconnect: reports the version, watches the list and registers the host room again (with a new code)', async () => {
    const host = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const status: boolean[] = [];
    watcher.onStatus = v => status.push(v);
    await tick();
    watcher.watch();
    const p = host.host({ name: 'r', hostName: 'h', max: 4 });
    await tick();
    const first = await p;
    const codes: string[] = [];
    host.onHosted = (_r, code) => codes.push(code);
    expect(watcher.rooms).toHaveLength(1);
    // Drop every connection; the service stays up
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(100);
    expect(status).toEqual([true, false]);
    expect(watcher.rooms).toHaveLength(1);
    await tick(1500);
    expect(status).toEqual([true, false, true]);
    expect(codes).toHaveLength(1);
    expect(codes[0]).not.toBe(first.code);
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0].hostName).toBe('h');
  });

  it('a disconnect while awaiting an answer fails the request with disconnected; no reconnect after close()', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await tick();
    server.up = false;
    const p = c.join({ code: 'AAAAAA' });
    let err: unknown;
    p.catch(e => (err = e));
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(100);
    expect(err).toBeInstanceOf(RefusedError);
    expect((err as RefusedError).reason).toBe('disconnected');
    c.close();
    server.up = true;
    await tick(20_000);
    expect(server.sockets.size).toBe(0);
  });

  it('a heartbeat without an answer counts as a disconnect and reconnects', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await tick();
    const status: boolean[] = [];
    c.onStatus = v => status.push(v);
    // The service stops answering anything (pong included), but the connection stays open
    const s = [...server.sockets.values()][0];
    s.deliver = () => {};
    await tick(25_000 + 10_000 + 100);
    expect(status[0]).toBe(false);
    await tick(2000);
    expect(c.connected).toBe(true);
  });
});

describe('signaling client: basic messages', () => {
  const make = (net = 'lan', version = 'v1', opts: { reconnect?: boolean } = {}) => new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: version }, { socket: server.factory(net), ...opts });

  it('reports the build version first on connect; ready() resolves once connected and rejects after close()', async () => {
    const c = make('lan', 'build-7');
    expect(c.connected).toBe(false);
    const ready = c.ready();
    await tick();
    await ready;
    expect(c.connected).toBe(true);
    const id = [...server.sockets.keys()][0];
    expect(server.core.state(id)?.version).toBe('build-7');
    c.close();
    expect(c.connected).toBe(false);
    await expect(c.ready()).rejects.toThrow();
  });

  it('watching before connecting: watches on connect and receives the current list', async () => {
    const h = make();
    await tick();
    h.host({ name: 'room', hostName: 'Alice', max: 4 });
    await tick();
    const w = make();
    w.watch();
    expect(w.rooms).toEqual([]);
    await tick();
    expect(w.rooms).toHaveLength(1);
    w.unwatch();
    await tick();
    const lists: number[] = [];
    w.onRooms = l => lists.push(l.length);
    const h2 = make();
    h2.host({ name: 'room 2', hostName: 'Bob', max: 4 });
    await tick();
    expect(lists).toEqual([]);
  });

  it('hosting answers with the room id and code; the list follows player and seat updates', async () => {
    const h = make();
    const w = make();
    await tick();
    w.watch();
    const p = h.host({ name: 'room', hostName: 'Alice', max: 6, password: 'pw' });
    await tick();
    const { room, code } = await p;
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(w.rooms).toMatchObject([{ room, locked: true, players: 1, max: 6 }]);
    h.update(3, 'lobby', 5);
    await tick();
    expect(w.rooms[0]).toMatchObject({ players: 3, max: 5, state: 'lobby' });
    h.update(3, 'playing');
    await tick();
    expect(w.rooms[0].state).toBe('playing');
  });

  it('join by room code or room id; a refusal throws RefusedError with the reason; only the right password gets in', async () => {
    const h = make();
    await tick();
    const hp = h.host({ name: 'room', hostName: 'Alice', max: 4, password: 'pw' });
    await tick();
    const { room, code } = await hp;
    const j = make('elsewhere');
    await tick();
    const bad = j.join({ code }, 'nope');
    bad.catch(() => {});
    await tick();
    await expect(bad).rejects.toMatchObject({ reason: 'password' });
    const noPw = j.join({ code });
    noPw.catch(() => {});
    await tick();
    await expect(noPw).rejects.toMatchObject({ reason: 'password' });
    const peers: string[] = [];
    h.onPeer = p => peers.push(p);
    const ok = j.join({ room }, 'pw');
    await tick();
    const r = await ok;
    expect(r.room).toBe(room);
    expect(peers).toHaveLength(1);
    expect(peers[0]).not.toBe(r.peer);
    const none = j.join({ code: 'ZZZZZZ' });
    none.catch(() => {});
    await tick();
    await expect(none).rejects.toMatchObject({ reason: 'no-room' });
    const v = make('elsewhere', 'v2');
    await tick();
    const wrongVersion = v.join({ code });
    wrongVersion.catch(() => {});
    await tick();
    await expect(wrongVersion).rejects.toMatchObject({ reason: 'version' });
  });

  it('handshake data is forwarded between host and joiner through the service; the joiner gets gone when the host disconnects', async () => {
    const h = make();
    await tick();
    const hp = h.host({ name: 'room', hostName: 'Alice', max: 4 });
    await tick();
    const { room } = await hp;
    const j = make();
    await tick();
    const got: [string, unknown][] = [];
    const hostGot: [string, unknown][] = [];
    const gone: string[] = [];
    j.onSignal = (from, data) => got.push([from, data]);
    j.onGone = r => gone.push(r);
    h.onSignal = (from, data) => hostGot.push([from, data]);
    let hostPeer = '';
    let joinerPeer = '';
    h.onPeer = p => (joinerPeer = p);
    const jp = j.join({ room });
    await tick();
    hostPeer = (await jp).peer;
    j.signal(hostPeer, { sdp: 'offer' });
    h.signal(joinerPeer, { sdp: 'answer' });
    await tick();
    expect(hostGot).toEqual([[joinerPeer, { sdp: 'offer' }]]);
    expect(got).toEqual([[hostPeer, { sdp: 'answer' }]]);
    h.close();
    await tick();
    expect(gone).toEqual([room]);
  });

  it('only one host or join request awaits an answer at a time: a later one supersedes an earlier one', async () => {
    const h = make();
    await tick();
    const first = h.host({ name: 'room', hostName: 'Alice', max: 4 });
    first.catch(() => {});
    const second = h.host({ name: 'room 2', hostName: 'Alice', max: 4 });
    await tick();
    await expect(first).rejects.toThrow('superseded');
    await expect(second).resolves.toMatchObject({ code: expect.any(String) });
  });

  it('messages from the service that are not JSON or not known are ignored', async () => {
    const c = make();
    await tick();
    const sock = [...server.sockets.values()][0];
    sock.deliver('not json');
    sock.deliver('{"t":"mystery"}');
    await tick();
    expect(c.connected).toBe(true);
    expect(c.rooms).toEqual([]);
  });
});

describe('signaling client: reconnecting', () => {
  it('acquires a new ticket for each connection and cancels verification on close', async () => {
    let next = 0;
    const getSignalTicket = vi.fn(async () => `ticket.${++next}`);
    const socket = vi.fn(server.factory());
    const config = { signalUrl: 'ws://fake', game: 'demo', version: 'v1', getSignalTicket };
    const client = new SignalClient(config, { socket });
    expect(socket).not.toHaveBeenCalled();
    await tick();
    expect(client.connected).toBe(true);
    expect(socket).toHaveBeenLastCalledWith('ws://fake/demo', [SIGNAL_TICKET_PROTOCOL, 'ticket.1']);
    [...server.sockets.values()][0]!.kill();
    await tick(1500);
    expect(client.connected).toBe(true);
    expect(socket).toHaveBeenLastCalledWith('ws://fake/demo', [SIGNAL_TICKET_PROTOCOL, 'ticket.2']);
    client.close();

    let signal: AbortSignal | undefined;
    let resolve!: (value: string) => void;
    const late = new SignalClient({
      ...config,
      getSignalTicket: (_endpoint, abort) => {
        signal = abort;
        return new Promise(done => (resolve = done));
      },
    }, { socket });
    late.close();
    expect(signal?.aborted).toBe(true);
    resolve('ticket.late');
    await tick(20_000);
    expect(socket).toHaveBeenCalledTimes(2);
  });

  it('the reconnect delay grows up to a cap and resets once connected', async () => {
    const attempts: number[] = [];
    let now = 0;
    const base = server.factory();
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, {
      socket: url => {
        attempts.push(now);
        return base(url);
      },
    });
    await tick();
    expect(c.connected).toBe(true);
    server.up = false;
    for (const s of [...server.sockets.values()]) s.kill();
    attempts.length = 0;
    for (let i = 0; i < 60_000 / 100; i++) {
      now += 100;
      await tick(100);
    }
    const gaps = attempts.slice(1).map((t, i) => t - attempts[i]);
    expect(gaps.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1] - 100);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10_100);
    // Connects again once the service is back
    server.up = true;
    await tick(11_000);
    expect(c.connected).toBe(true);
    // Reset: after another disconnect it reconnects quickly (without waiting for the cap)
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(100);
    expect(c.connected).toBe(false);
    await tick(1500);
    expect(c.connected).toBe(true);
  });

  it('with reconnect: false, no reconnect after a disconnect', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory(), reconnect: false });
    await tick();
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(30_000);
    expect(c.connected).toBe(false);
    expect(server.sockets.size).toBe(0);
  });

  it('after reconnecting, the host registers the room again and reports players and seats again, so the list keeps the count', async () => {
    const h = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await tick();
    w.watch();
    const p = h.host({ name: 'room', hostName: 'Alice', max: 6 });
    await tick();
    await p;
    h.update(4, 'lobby', 5);
    await tick();
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2500);
    expect(w.rooms).toHaveLength(1);
    expect(w.rooms[0]).toMatchObject({ hostName: 'Alice', players: 4, max: 5 });
  });

  it('a request made while disconnected is not lost silently: hosting is sent once connected', async () => {
    server.up = false;
    const h = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const p = h.host({ name: 'room', hostName: 'Alice', max: 4 });
    let done = false;
    p.then(() => (done = true));
    await tick(2500);
    expect(done).toBe(false);
    server.up = true;
    await tick(5000);
    expect(done).toBe(true);
  });

  it('the service stays unreachable: host and join fail with timeout within the limit; expired requests are not sent once connected', async () => {
    server.up = false;
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const errs: unknown[] = [];
    c.host({ name: 'room', hostName: 'Alice', max: 4 }).catch(e => errs.push(e));
    c.join({ code: 'ABCDEF' }).catch(e => errs.push(e));
    await tick(REQUEST_MS + 200);
    expect(errs).toHaveLength(2);
    for (const e of errs) expect((e as RefusedError).reason).toBe('timeout');
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    server.up = true;
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms).toEqual([]);
    c.close();
    w.close();
  });

  it('connected but no answer for too long: also fails with timeout; a late answer does not affect the next request', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(c.ready());
    // The service does not answer the join
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    core.message = (id, t) => (t.includes('"join"') ? [] : orig(id, t));
    const p = c.join({ code: 'ABCDEF' });
    let err: unknown;
    p.catch(e => (err = e));
    await tick(REQUEST_MS + 200);
    expect((err as RefusedError).reason).toBe('timeout');
    core.message = orig;
    const r = await until(c.host({ name: 'room', hostName: 'Alice', max: 4 }));
    expect(r.code).toBeTruthy();
    c.close();
  });

  it('the network has as many rooms as allowed: hosting is refused with rooms, the connection stays, and the room is not registered again later', async () => {
    const hosts: SignalClient[] = [];
    for (let i = 0; i < 8; i++) {
      const h = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
      await until(h.host({ name: `room ${i}`, hostName: 'Alice', max: 4 }));
      hosts.push(h);
    }
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const e = await until(c.host({ name: 'extra', hostName: 'Bob', max: 4 })).catch(x => x);
    expect((e as RefusedError).reason).toBe('rooms');
    expect(c.connected).toBe(true);
    for (const h of [...hosts, c]) h.close();
  });

  it('a disconnect while registering fails the request with disconnected, but the client registers the room again after reconnecting (the room is not lost)', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(c.ready());
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let killed = false;
    core.message = (id, t) => {
      if (t.includes('"t":"host"') && !killed) {
        killed = true;
        // The connection drops before the service receives the registration
        setTimeout(() => (server.sockets.get(id) as unknown as { kill(): void }).kill(), 0);
        return [];
      }
      return orig(id, t);
    };
    const hosted: string[] = [];
    c.onHosted = (_r, code) => hosted.push(code);
    const e = await until(c.host({ name: 'room', hostName: 'Alice', max: 4 })).catch(x => x);
    expect((e as RefusedError).reason).toBe('disconnected');
    await tick(5000);
    expect(hosted).toHaveLength(1);
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms.map(r => r.name)).toEqual(['room']);
    core.message = orig;
    c.close();
    w.close();
  });
});

describe('signaling client: whether a failed hosting is registered again', () => {
  it('after an explicit refusal (too many rooms on the network), the room is not registered again after a reconnect', async () => {
    const hosts: SignalClient[] = [];
    for (let i = 0; i < 8; i++) {
      const h = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
      await until(h.host({ name: `room ${i}`, hostName: 'Alice', max: 4 }));
      hosts.push(h);
    }
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const refused = await until(c.host({ name: 'extra', hostName: 'Bob', max: 4 })).catch(x => x);
    expect((refused as RefusedError).reason).toBe('rooms');
    expect(c.rehosting).toBe(false);
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms).toHaveLength(8);
    // Its connection drops and comes back: it does not register the room by itself
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(3000);
    expect(c.connected).toBe(true);
    expect(w.rooms).toHaveLength(8);
    for (const x of [...hosts, c, w]) x.close();
  });

  it('connected but no answer to the registration (timeout) is not a refusal: the client still registers the room after a reconnect', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(c.ready());
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    core.message = (id, t) => (t.includes('"t":"host"') ? [] : orig(id, t));
    const err = await until(c.host({ name: 'room', hostName: 'Alice', max: 4 })).catch(x => x);
    expect((err as RefusedError).reason).toBe('timeout');
    expect(c.rehosting).toBe(true);
    core.message = orig;
    const codes: string[] = [];
    c.onHosted = (_r, code) => codes.push(code);
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(3000);
    expect(codes).toHaveLength(1);
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms.map(r => r.name)).toEqual(['room']);
    c.close();
    w.close();
  });

  it('hosting that times out while waiting for the connection is not remembered: no expired room is registered once connected', async () => {
    server.up = false;
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const err = await until(c.host({ name: 'room', hostName: 'Alice', max: 4 })).catch(x => x);
    expect((err as RefusedError).reason).toBe('timeout');
    server.up = true;
    await tick(15_000);
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms).toEqual([]);
    c.close();
    w.close();
  });
});

describe('signaling client: game limits', () => {
  const make = (s: FakeSignalServer = server) => new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: s.factory() });

  it('exposes the limits the service sends after hello, and keeps them across reconnects', async () => {
    server = new FakeSignalServer({ maxPlayers: 4 });
    const c = make();
    const told: unknown[] = [];
    c.onLimits = l => told.push(l);
    expect(c.limits).toBeNull();
    await until(c.ready());
    await tick();
    expect(c.limits).toEqual({ maxPlayers: 4, minPlayers: 2, roomsPerNet: 8 });
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(100);
    expect(c.connected).toBe(false);
    expect(c.limits).toEqual({ maxPlayers: 4, minPlayers: 2, roomsPerNet: 8 });
    await tick(1500);
    expect(told).toHaveLength(2);
    c.close();
  });

  it('a room size outside the known limits fails with limits locally, without sending or remembering the room', async () => {
    server = new FakeSignalServer({ maxPlayers: 4 });
    const c = make();
    await until(c.ready());
    await tick();
    const sent: string[] = [];
    const sock = [...server.sockets.values()][0]!;
    const orig = sock.send.bind(sock);
    sock.send = (t: string) => (sent.push(t), orig(t));
    for (const max of [5, 1, 2.5]) {
      const e = await until(c.host({ name: 'r', hostName: 'h', max })).catch(x => x);
      expect((e as RefusedError).reason, String(max)).toBe('limits');
    }
    expect(sent.filter(t => t.includes('"t":"host"'))).toEqual([]);
    expect(c.rehosting).toBe(false);
    await expect(until(c.host({ name: 'r', hostName: 'h', max: 4 }))).resolves.toMatchObject({ code: expect.any(String) });
    c.close();
  });

  it('a room size the service refuses before the limits arrive fails with limits, keeps the connection and never loops reconnecting', async () => {
    server = new FakeSignalServer({ maxPlayers: 2 });
    // Hide the limits message, as from a client that asks before the answer to hello arrives
    const c = make();
    c.onLimits = () => (c.limits = null);
    const e = await until(c.host({ name: 'r', hostName: 'h', max: 8 })).catch(x => x);
    expect((e as RefusedError).reason).toBe('limits');
    expect(c.rehosting).toBe(false);
    await tick(30_000);
    expect(c.connected).toBe(true);
    expect(server.connects).toBe(1);
    c.close();
  });
});

describe('signaling client: game not registered on the service', () => {
  it('a close with CLOSE.game fails the pending request with game, stops reconnecting and fails later requests', async () => {
    server.registered = false;
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'nope', version: 'v1' }, { socket: server.factory() });
    const e = await until(c.host({ name: 'r', hostName: 'h', max: 4 })).catch(x => x);
    expect(e).toBeInstanceOf(RefusedError);
    expect((e as RefusedError).reason).toBe('game');
    expect(c.rehosting).toBe(false);
    await tick(60_000);
    expect(server.connects).toBe(1);
    expect(c.connected).toBe(false);
    await expect(c.ready()).rejects.toMatchObject({ reason: 'game' });
    const j = await until(c.join({ code: 'AAAAAA' })).catch(x => x);
    expect((j as RefusedError).reason).toBe('game');
    c.close();
  });

  it('a lobby that only watches learns it through gameRefused and onGameRefused (fired once)', async () => {
    server.registered = false;
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'nope', version: 'v1' }, { socket: server.factory() });
    let fired = 0;
    c.onGameRefused = () => fired++;
    c.watch();
    expect(c.gameRefused).toBe(false);
    await tick(100);
    expect(c.gameRefused).toBe(true);
    expect(fired).toBe(1);
    await tick(60_000);
    expect(fired).toBe(1);
    expect(server.connects).toBe(1);
    c.close();
    expect(fired).toBe(1);
  });

  it('an invalid game id reports gameRefused at once, without connecting; a served game never does', async () => {
    const bad = new SignalClient({ signalUrl: 'ws://fake', game: 'Not Valid', version: 'v1' }, { socket: server.factory() });
    expect(bad.gameRefused).toBe(true);
    const ok = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    let fired = 0;
    ok.onGameRefused = () => fired++;
    await tick(100);
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(ok.connected).toBe(true);
    expect(ok.gameRefused).toBe(false);
    expect(fired).toBe(0);
    expect(server.connects).toBe(2);
    bad.close();
    ok.close();
  });

  it('a join waiting for the connection fails with game at once, not with timeout', async () => {
    server.registered = false;
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'nope', version: 'v1' }, { socket: server.factory() });
    let err: unknown;
    c.join({ code: 'AAAAAA' }).catch(x => (err = x));
    await tick(100);
    expect(err).toMatchObject({ reason: 'game' });
    c.close();
  });
});

describe('signaling client: text fields and room updates the service would refuse', () => {
  const long = 'x'.repeat(LIMITS.textLen + 1);
  const make = (version = 'v1') => new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version }, { socket: server.factory() });
  /** Record every message the client sends on its current socket */
  const spy = (): string[] => {
    const sent: string[] = [];
    const sock = [...server.sockets.values()].at(-1)!;
    const orig = sock.send.bind(sock);
    sock.send = (t: string) => (sent.push(t), orig(t));
    return sent;
  };

  it('host and join with invalid text fail with text locally: nothing is sent, the room is not remembered, no reconnect loop', async () => {
    const c = make();
    await until(c.ready());
    const sent = spy();
    for (const opts of [{ name: '' }, { name: long }, { hostName: '' }, { hostName: long }, { password: long }]) {
      const e = await until(c.host({ name: 'r', hostName: 'h', max: 4, ...opts })).catch(x => x);
      expect((e as RefusedError).reason, JSON.stringify(opts)).toBe('text');
    }
    for (const [target, pw] of [[{ code: long }, undefined], [{ room: long }, undefined], [{ code: 'AAAAAA' }, long]] as const) {
      const e = await until(c.join(target, pw)).catch(x => x);
      expect((e as RefusedError).reason, JSON.stringify(target)).toBe('text');
    }
    expect(sent).toEqual([]);
    expect(c.rehosting).toBe(false);
    await tick(30_000);
    expect(c.connected).toBe(true);
    expect(server.connects).toBe(1);
    // Multi-byte text up to the limit is fine
    await expect(until(c.host({ name: '€'.repeat(LIMITS.textLen), hostName: 'h', max: 4 }))).resolves.toMatchObject({ code: expect.any(String) });
    c.close();
  });

  it('an invalid version never sends hello, fails host and join with text, and stays connected without reconnecting', async () => {
    // Record what the service receives from the very first message on
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    const received: string[] = [];
    core.message = (id, t) => (received.push(t), orig(id, t));
    const c = make(long);
    await until(c.ready());
    await tick();
    expect(received.filter(t => t.includes('"t":"hello"'))).toEqual([]);
    const e = await until(c.host({ name: 'r', hostName: 'h', max: 4 })).catch(x => x);
    expect((e as RefusedError).reason).toBe('text');
    const j = await until(c.join({ code: 'AAAAAA' })).catch(x => x);
    expect((j as RefusedError).reason).toBe('text');
    await tick(30_000);
    expect(server.connects).toBe(1);
    expect(c.connected).toBe(true);
    expect(received).toEqual([]);
    core.message = orig;
    c.close();
  });

  it('updates the service would drop are neither sent nor re-reported after a reconnect', async () => {
    const c = make();
    await until(c.host({ name: 'r', hostName: 'h', max: 4 }));
    c.update(2, 'lobby', 3);
    await tick();
    const sent = spy();
    c.update(5, 'lobby');
    c.update(2, 'lobby', 5);
    c.update(0, 'lobby');
    c.update(1.5, 'lobby');
    expect(sent).toEqual([]);
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(3000);
    const w = make();
    await until(w.ready());
    w.watch();
    await tick();
    expect(w.rooms[0]).toMatchObject({ players: 2, max: 3 });
    expect(server.connects).toBe(3);
    c.close();
    w.close();
  });
});

describe('signaling client: re-registration after a reconnect refused', () => {
  it('reports the refusal through onRehostRefused and stops registering the room on later reconnects', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(c.host({ name: 'r', hostName: 'h', max: 4 }));
    const refused: string[] = [];
    const hosted: string[] = [];
    c.onRehostRefused = reason => refused.push(reason);
    c.onHosted = (_r, code) => hosted.push(code);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let hosts = 0;
    core.message = (id, t) => {
      if (!t.includes('"t":"host"')) return orig(id, t);
      hosts++;
      return [{ to: id, msg: { t: 'refused', reason: 'rooms' } }];
    };
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(hosts).toBe(1);
    expect(refused).toEqual(['rooms']);
    expect(c.rehosting).toBe(false);
    core.message = orig;
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(5000);
    expect(c.connected).toBe(true);
    expect(hosts).toBe(1);
    expect(hosted).toEqual([]);
    c.close();
  });

  /** Hold the service's handling of host messages until release() (answers then go out in arrival order) */
  function holdHosting() {
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    const held: [string, string][] = [];
    core.message = (id, t) => (t.includes('"t":"host"') ? (held.push([id, t]), []) : orig(id, t));
    return {
      held,
      release: () => {
        core.message = orig;
        for (const [id, t] of held.splice(0)) server.apply(orig(id, t) as Parameters<typeof server.apply>[0]);
      },
    };
  }

  it('host() while the automatic re-registration awaits its answer: the promise gets the new room, onHosted sees both codes in order', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    const w = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    w.watch();
    await until(c.host({ name: 'old', hostName: 'h', max: 4 }));
    const hosted: string[] = [];
    c.onHosted = (_r, code) => hosted.push(code);
    const hold = holdHosting();
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(1500);
    expect(c.connected).toBe(true);
    expect(hold.held).toHaveLength(1);
    expect(c.rehostPending).toBe(true);
    let result: { room: string; code: string } | undefined;
    void c.host({ name: 'new', hostName: 'h', max: 4 }).then(r => (result = r));
    await tick(50);
    expect(hold.held).toHaveLength(2);
    hold.release();
    await tick(50);
    expect(c.rehostPending).toBe(false);
    expect(hosted).toHaveLength(2);
    expect(hosted[0]).not.toBe(hosted[1]);
    expect(result?.code).toBe(hosted[1]);
    // The service keeps only the newer room for this connection
    expect(w.rooms.map(r => r.name)).toEqual(['new']);
    c.close();
    w.close();
  });

  it('after the automatic re-registration is refused, an explicit host() succeeds and is remembered again', async () => {
    const c = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory() });
    await until(c.host({ name: 'r', hostName: 'h', max: 4 }));
    const refused: string[] = [];
    const hosted: string[] = [];
    c.onRehostRefused = reason => refused.push(reason);
    c.onHosted = (_r, code) => hosted.push(code);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let refuseNext = true;
    core.message = (id, t) => {
      if (refuseNext && t.includes('"t":"host"')) {
        refuseNext = false;
        return [{ to: id, msg: { t: 'refused', reason: 'rooms' } }];
      }
      return orig(id, t);
    };
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(refused).toEqual(['rooms']);
    expect(c.rehosting).toBe(false);
    expect(c.rehostPending).toBe(false);
    const r = await until(c.host({ name: 'r', hostName: 'h', max: 4 }));
    expect(hosted).toEqual([r.code]);
    expect(c.rehosting).toBe(true);
    core.message = orig;
    // Remembered again: registered by itself after the next reconnect
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(hosted).toHaveLength(2);
    expect(refused).toEqual(['rooms']);
    c.close();
  });
});

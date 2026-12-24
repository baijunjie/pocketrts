import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RefusedError, REQUEST_MS } from '../src/signalClient.js';
import { JoinError, joinRoom, type RoomSession } from '../src/room.js';
import { RoomFinder, type EntryFailure, type RoomFinderOptions, type RoomRequest } from '../src/roomFinder.js';
import type { NetConfig } from '../src/config.js';
import type { SocketFactory, SocketLike } from '../src/transport.js';
import { World, settle, tick } from './harness.js';

const room = { name: 'room', hostName: 'ann', max: 4 };

let world: World;
let finders: RoomFinder[];
beforeEach(() => {
  vi.useFakeTimers();
  world = new World();
  finders = [];
});
afterEach(() => {
  for (const f of finders) f.close();
  vi.useRealTimers();
});

/** A finder on the fake network, with everything it reported. */
function open(node: string, config: Partial<NetConfig> = {}, options: Partial<RoomFinderOptions> = {}) {
  const entered: { session: RoomSession; request: RoomRequest }[] = [];
  const failures: EntryFailure[] = [];
  const stages: string[] = [];
  const finder = new RoomFinder({
    config: { signalUrl: 'ws://fake', game: 'demo', version: 'v1', ...config },
    socket: world.server.factory('lan'),
    links: world.net.factory(node),
    entered: (session, request) => entered.push({ session, request }),
    failed: failure => failures.push(failure),
    ...options,
  });
  finder.onStatus = () => {
    const now = finder.problem && finder.stage === 'offline' ? `offline:${finder.problem}` : finder.stage;
    if (stages.at(-1) !== now) stages.push(now);
  };
  finders.push(finder);
  return { finder, entered, failures, stages };
}

/** Sockets a test drives by hand. */
function manual() {
  const sockets: (SocketLike & { closed: number; sent: string[] })[] = [];
  const factory: SocketFactory = () => {
    const s = { onopen: null, onmessage: null, onclose: null, closed: 0, sent: [] as string[],
      send: (t: string) => void s.sent.push(t), close: () => void s.closed++ } as (typeof sockets)[number];
    sockets.push(s);
    return s;
  };
  return { sockets, factory };
}

const openLinks = (node: string) => [...world.net.links.values()].filter(l => l.node === node && !l.closed).length;
const reasons = (o: { failures: EntryFailure[] }) => o.failures.map(f => f.reason);

describe('room finder: from the list into a room', () => {
  it('lists rooms, joins one, and hands over the one connection it used', async () => {
    const host = open('ann'), guest = open('ben');
    expect(guest.finder.stage).toBe('connecting');
    await tick();
    expect(guest.stages).toEqual(['online']);
    expect(guest.finder.listed).toBe(true);
    expect(guest.finder.rooms).toEqual([]);
    expect(guest.finder.limits).toMatchObject({ maxPlayers: 8 });
    expect(host.finder.create(room)).toBe(true);
    expect(host.finder.pending).toEqual({ kind: 'create', room });
    await tick();
    expect(host.entered).toHaveLength(1);
    expect(guest.finder.rooms).toMatchObject([{ name: 'room', hostName: 'ann' }]);
    guest.finder.join({ room: guest.finder.rooms[0].room }, 'ben');
    await tick(200);
    expect(guest.entered[0].request).toEqual({ kind: 'join', target: { room: guest.finder.rooms[0].room }, name: 'ben', password: undefined });
    expect([...guest.entered[0].session.members.values()].map(m => m.name)).toEqual(['ann', 'ben']);
    expect(world.server.connects).toBe(2);
    expect([host.finder.stage, guest.finder.stage]).toEqual(['closed', 'closed']);
    for (const o of [host, guest]) o.entered[0].session.leave();
  });

  it('closing, cancelling or retrying after the hand-over leaves the room and its signaling connection alone', async () => {
    const { finder, entered } = open('ann');
    await tick();
    finder.create(room);
    await tick();
    const { session } = entered[0], closed = vi.fn();
    session.onClosed = closed;
    finder.close();
    expect(finder.cancel()).toBe(false);
    expect(finder.retry()).toBe(false);
    expect(finder.create(room)).toBe(false);
    await tick(20_000);
    expect(closed).not.toHaveBeenCalled();
    // The connection still serves the room: another peer gets in by its code
    const guest = await world.join('ben', session.code!);
    expect(session.members.size).toBe(2);
    guest.leave();
    session.leave();
    await tick();
    expect(world.server.sockets.size).toBe(0);
  });

  it('starts one attempt at a time: a second quick join changes nothing', async () => {
    const [a, b] = [await world.create('ann'), await world.create('bob')];
    const { finder, entered, failures } = open('cyd');
    await tick();
    expect(finder.join({ code: a.code! }, 'cyd')).toBe(true);
    expect(finder.join({ code: b.code! }, 'cyd')).toBe(false);
    expect(finder.create(room)).toBe(false);
    await tick(200);
    expect(entered).toHaveLength(1);
    expect([a.members.size, b.members.size]).toEqual([2, 1]);
    expect(failures).toEqual([]);
    for (const s of [entered[0].session, a, b]) s.leave();
  });

  it('delivers messages sent on admission to handlers installed in `entered`', async () => {
    const host = await world.create('ann');
    host.onMember = id => host.send(id, 'welcome');
    const got: unknown[] = [];
    const { finder } = open('ben', {}, { entered: session => { session.onMessage = (_from, msg) => got.push(msg); } });
    await tick();
    finder.join({ code: host.code! }, 'ben');
    await tick(200);
    expect(got).toEqual(['welcome']);
    host.leave();
  });
});

describe('room finder: cancelling', () => {
  // Every moment of a join over the fake network, from the request to the admission
  it.each(Array.from({ length: 30 }, (_, ms) => ms))('a join cancelled after %i ms leaves nothing open, and the same room can be joined next', async ms => {
    const host = await world.create('ann');
    const { finder, entered, failures } = open('ben');
    await tick();
    finder.join({ code: host.code! }, 'ben');
    await tick(ms);
    const inTime = finder.cancel();
    if (!inTime) {
      expect(entered).toHaveLength(1);
      entered[0].session.leave();
      return host.leave();
    }
    expect(finder.pending).toBeNull();
    expect(openLinks('ben')).toBe(0);
    // At once, while the host may still be shaking hands with the first attempt
    finder.join({ code: host.code! }, 'ben');
    await tick(300);
    expect(entered).toHaveLength(1);
    expect(failures).toEqual([]);
    expect(host.members.size).toBe(2);
    await tick(60_000);
    expect(world.net.openLinks('ben')).toBe(1);
    expect(world.server.sockets.size).toBe(2);
    entered[0].session.leave();
    host.leave();
  });

  it('a room registered after cancelling is withdrawn, and the lobby goes on', async () => {
    const { finder, entered, failures } = open('ann'), other = open('ben');
    await tick();
    finder.create(room);
    await tick(1);
    expect(finder.cancel()).toBe(true);
    await tick(20_000);
    expect(entered).toEqual([]);
    expect(failures).toEqual([]);
    expect(other.finder.rooms).toEqual([]);
    expect(finder.stage).toBe('online');
    expect(world.server.sockets.size).toBe(2);
  });

  it.each(['cancel', 'close'] as const)('%s right after the service registered the room leaves that late session', async how => {
    const { sockets, factory } = manual();
    const { finder, entered } = open('ann', {}, { socket: factory });
    sockets[0].onopen!();
    finder.create(room);
    await tick();
    // The answer settles the request, but the session is not delivered yet
    sockets[0].onmessage!(JSON.stringify({ t: 'hosted', room: 'r', code: 'AAAAAA' }));
    finder[how]();
    await tick();
    expect(entered).toEqual([]);
    finder.close();
    // A session left open would keep sending heartbeats
    expect(vi.getTimerCount()).toBe(0);
    expect(sockets.every(s => s.closed === 1)).toBe(true);
  });

  it('closing while a join is under way closes its links and connection and reports nothing', async () => {
    const host = await world.create('ann');
    const { finder, entered, failures, stages } = open('ben');
    await tick();
    finder.join({ code: host.code! }, 'ben');
    await tick(4);
    const seen = stages.length;
    finder.close();
    finder.close();
    await tick(60_000);
    expect(entered).toEqual([]);
    expect(failures).toEqual([]);
    expect(stages).toHaveLength(seen);
    expect(openLinks('ben')).toBe(0);
    expect(world.server.sockets.size).toBe(1);
    expect(host.members.size).toBe(1);
    host.leave();
  });

  it('an attempt still waiting for the connection is cancelled without giving up the connection', async () => {
    const { finder, entered } = open('ann');
    finder.create(room);
    expect(finder.cancel()).toBe(true);
    expect(finder.cancel()).toBe(false);
    await tick(200);
    expect(entered).toEqual([]);
    expect(finder.stage).toBe('online');
    expect(world.server.connects).toBe(1);
  });
});

describe('room finder: failures', () => {
  it('reports refusals with their request and tries again on the same connection', async () => {
    const host = await settle(world.create('ann'));
    const { finder, entered, failures } = open('ben');
    await tick();
    const before = world.server.connects;
    finder.join({ code: 'ZZZZZZ' }, 'ben');
    await tick();
    host.setOccupancy(2, 2);
    finder.join({ code: host.code! }, 'ben');
    await tick();
    expect(failures).toMatchObject([
      { reason: 'no-room', request: { target: { code: 'ZZZZZZ' } } },
      { reason: 'full', request: { target: { code: host.code } } },
    ]);
    expect(finder.stage).toBe('online');
    host.setOccupancy(1, 2);
    finder.join({ code: host.code! }, 'ben');
    await tick(200);
    expect(entered).toHaveLength(1);
    expect(world.server.connects).toBe(before);
    entered[0].session.leave();
    host.leave();
  });

  it('a wrong password can be corrected from the failure', async () => {
    const ann = open('ann');
    ann.finder.create({ ...room, password: 'secret' });
    await tick(200);
    const host = ann.entered[0].session;
    const { finder, entered, failures } = open('ben', {}, {});
    finder.join({ code: host.code! }, 'ben', 'wrong');
    await tick(100);
    expect(reasons({ failures })).toEqual(['password']);
    const { request } = failures[0];
    if (request.kind !== 'join') throw new Error('not a join');
    finder.join(request.target, request.name, 'secret');
    await tick(200);
    expect(entered).toHaveLength(1);
    entered[0].session.leave();
    host.leave();
  });

  it('a host that cannot be linked fails as link and moves to a new connection', async () => {
    const host = await world.create('ann');
    world.net.block('ann', 'ben');
    const o = open('ben');
    await tick();
    const before = world.server.connects;
    o.finder.join({ code: host.code! }, 'ben');
    await tick(16_000);
    expect(reasons(o)).toEqual(['link']);
    expect(o.finder.stage).toBe('online');
    expect(world.server.connects).toBe(before + 1);
    expect(world.server.sockets.size).toBe(2);
    expect(openLinks('ben')).toBe(0);
    host.leave();
  });

  it('an unanswered request times out, and its late answer cannot settle the next one', async () => {
    const { sockets, factory } = manual();
    const o = open('ben', {}, { socket: factory });
    sockets[0].onopen!();
    const late = sockets[0].onmessage!;
    o.finder.join({ code: 'AAAAAA' }, 'ben');
    await tick(REQUEST_MS);
    expect(reasons(o)).toEqual(['timeout']);
    expect(sockets[0].closed).toBe(1);
    sockets[1].onopen!();
    o.finder.join({ code: 'BBBBBB' }, 'ben');
    await tick();
    late(JSON.stringify({ t: 'refused', reason: 'full' }));
    await tick();
    expect(o.finder.pending).not.toBeNull();
    sockets[1].onmessage!(JSON.stringify({ t: 'refused', reason: 'no-room' }));
    await tick();
    expect(reasons(o)).toEqual(['timeout', 'no-room']);
  });

  it('the connection dropping fails an unanswered join and spares one that already reached the host', async () => {
    const { sockets, factory } = manual();
    const o = open('ben', {}, { socket: factory });
    sockets[0].onopen!();
    o.finder.join({ code: 'AAAAAA' }, 'ben');
    await tick();
    sockets[0].onclose!();
    await tick();
    expect(reasons(o)).toEqual(['disconnected']);
    expect(o.finder.problem).toBe('disconnected');

    const [host, member] = [await world.create('ann'), open('cyd')];
    await world.join('dan', host.code!);
    await tick();
    member.finder.join({ code: host.code! }, 'cyd');
    // Linked to the host, still linking to the other member
    for (let ms = 0; ms < 100 && !world.net.openLinks('cyd'); ms++) await tick(1);
    expect(world.net.openLinks('cyd')).toBe(1);
    expect(member.entered).toEqual([]);
    [...world.server.sockets.values()][1].kill();
    await tick(5);
    expect(member.finder.stage).toBe('offline');
    expect(member.finder.retry()).toBe(false);
    await tick(300);
    expect(member.failures).toEqual([]);
    expect(member.entered[0].session.members.size).toBe(3);
    member.entered[0].session.leave();
    host.leave();
  });

  it('reports an unexpected exception as error', async () => {
    const host = await world.create('ann');
    const boom = new Error('no WebRTC');
    const o = open('ben', {}, { links: () => { throw boom; } });
    await tick();
    o.finder.join({ code: host.code! }, 'ben');
    await tick();
    expect(o.failures).toMatchObject([{ reason: 'error', error: boom }]);
    host.leave();
  });

  it('can be closed from its own callbacks', async () => {
    const o = open('ben');
    await tick();
    o.finder.join({ code: 'ZZZZZZ' }, 'ben');
    o.finder.onStatus = () => o.finder.close();
    await tick(5000);
    expect(o.failures).toEqual([]);
    expect(world.server.sockets.size).toBe(0);
  });

  it('closing as verification starts asks for no ticket', async () => {
    const { sockets, factory } = manual();
    const getSignalTicket = vi.fn(async () => 'ticket');
    const { finder } = open('ann', { getSignalTicket }, { socket: factory });
    await tick(0);
    sockets[0].onclose!();
    getSignalTicket.mockClear();
    finder.onStatus = () => { if (finder.stage === 'verifying') finder.close(); };
    await tick(2000);
    expect(finder.stage).toBe('closed');
    expect(getSignalTicket).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closing as a retry starts or as the connection opens leaves no socket or heartbeat behind', async () => {
    for (const stage of ['connecting', 'online']) {
      const { sockets, factory } = manual();
      const { finder } = open('ann', {}, { socket: factory });
      sockets[0].onclose!();
      finder.onStatus = () => { if (finder.stage === stage) finder.close(); };
      await tick(2000);
      expect(sockets).toHaveLength(2);
      sockets[1].onopen?.();
      expect(finder.stage).toBe('closed');
      expect(sockets[1].closed).toBe(1);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});

describe('room finder: the connection', () => {
  it('ignores the late end of a socket it dropped', async () => {
    const { sockets, factory } = manual();
    const { finder } = open('ann', {}, { socket: factory });
    sockets[0].onopen!();
    // No answer to the heartbeat
    for (let s = 0; s < 120 && sockets.length < 2; s++) await tick(1000);
    expect(finder.stage).toBe('connecting');
    sockets[0].onclose!();
    expect(finder.stage).toBe('connecting');
  });

  it('reports the first list of a connection as a status change', () => {
    const { sockets, factory } = manual();
    const { finder } = open('ann', {}, { socket: factory });
    const listed: boolean[] = [];
    finder.onStatus = () => listed.push(finder.listed);
    sockets[0].onopen!();
    const rooms = JSON.stringify({ t: 'rooms', list: [] });
    sockets[0].onmessage!(rooms);
    sockets[0].onmessage!(rooms);
    expect(listed).toEqual([false, true]);
  });

  it('an unreachable service is reported at once, retried, and joined to a waiting attempt', async () => {
    world.server.up = false;
    const o = open('ann');
    o.finder.create(room);
    await tick();
    expect(o.stages).toEqual(['connecting', 'offline:unreachable']);
    expect(reasons(o)).toEqual(['unreachable']);
    for (let ms = 0; ms < 1100 && o.finder.stage === 'offline'; ms++) await tick(1);
    expect([o.finder.stage, o.finder.problem]).toEqual(['connecting', 'unreachable']);
    await tick(500);
    expect(o.stages.slice(2, 4)).toEqual(['connecting', 'offline:unreachable']);
    world.server.up = true;
    // Offline: an attempt connects now instead of waiting for the next try
    o.finder.create(room);
    expect(o.finder.stage).toBe('connecting');
    expect(o.finder.problem).toBeNull();
    await tick();
    expect(o.entered).toHaveLength(1);
    o.entered[0].session.leave();
  });

  it('a silent connection is unreachable after connectMs and may still open', async () => {
    const { sockets, factory } = manual();
    const { finder, stages } = open('ann', {}, { socket: factory, connectMs: 3000 });
    await tick(2999);
    expect(finder.stage).toBe('connecting');
    await tick(1);
    expect(stages).toEqual(['offline:unreachable']);
    sockets[0].onopen!();
    expect(finder.stage).toBe('online');
    await tick(5000);
    expect(finder.stage).toBe('online');
  });

  it('retry replaces the connection, and the old one can no longer report anything', async () => {
    const { sockets, factory } = manual();
    const { finder } = open('ann', {}, { socket: factory });
    const old = { ...sockets[0] };
    expect(finder.retry()).toBe(false);
    await tick(10_000);
    expect(finder.retry()).toBe(true);
    expect(finder.retry()).toBe(false);
    expect(sockets[0].closed).toBe(1);
    const report = vi.fn();
    finder.onStatus = finder.onRooms = report;
    old.onopen!();
    old.onmessage!(JSON.stringify({ t: 'rooms', list: [{ room: 'old' }] }));
    old.onclose!();
    expect(report).not.toHaveBeenCalled();
    expect(finder.stage).toBe('connecting');
    expect(finder.rooms).toEqual([]);
    sockets[1].onopen!();
    expect(finder.stage).toBe('online');
    expect(sockets).toHaveLength(2);
  });

  it('keeps the last list while disconnected, marked as not current', async () => {
    const host = await world.create('ann');
    const { finder } = open('ben');
    await tick();
    expect(finder.listed).toBe(true);
    [...world.server.sockets.values()].at(-1)!.kill();
    await tick(5);
    expect([finder.stage, finder.problem, finder.listed, finder.rooms.length]).toEqual(['offline', 'disconnected', false, 1]);
    await tick(1500);
    expect([finder.stage, finder.listed]).toEqual(['online', true]);
    host.leave();
  });

  it('a game the service does not serve is final, whether the service or the id says so', async () => {
    world.server.registered = false;
    const o = open('ann'), bad = open('ben', { game: 'Not valid' });
    expect([bad.finder.stage, bad.finder.problem]).toEqual(['offline', 'game']);
    await tick(20_000);
    expect(o.stages.at(-1)).toBe('offline:game');
    expect(world.server.connects).toBe(1);
    for (const x of [o, bad]) {
      expect(x.finder.create(room)).toBe(true);
      await tick();
      expect(reasons(x)).toEqual(['game']);
    }
    expect(world.server.connects).toBe(1);
    // Asked explicitly, it tries again, and a waiting attempt follows that connection
    world.server.registered = true;
    expect(o.finder.retry()).toBe(true);
    o.finder.create(room);
    await tick();
    expect(o.entered).toHaveLength(1);
    o.entered[0].session.leave();
  });

  it.each([0, -1, NaN, Infinity])('rejects connectMs %s', connectMs => {
    expect(() => open('ann', {}, { connectMs })).toThrow(RangeError);
  });
});

describe('room finder: verification', () => {
  /** Tickets handed out by the test. */
  function tickets() {
    const asked: { resolve(ticket: string): void; reject(error: unknown): void; signal: AbortSignal }[] = [];
    const getSignalTicket = (_endpoint: string, signal: AbortSignal) =>
      new Promise<string>((resolve, reject) => asked.push({ resolve, reject, signal }));
    return { asked, getSignalTicket };
  }

  it('the time a player takes counts neither against the connection nor against a waiting attempt', async () => {
    const { asked, getSignalTicket } = tickets();
    const host = await world.create('ann');
    const o = open('ben', { getSignalTicket });
    expect(o.finder.stage).toBe('verifying');
    o.finder.join({ code: host.code! }, 'ben');
    await tick(80_000);
    expect([o.finder.stage, o.failures.length]).toEqual(['verifying', 0]);
    asked[0].resolve('t');
    await tick(200);
    expect(o.stages).toEqual(['verifying', 'connecting', 'online']);
    expect(o.entered).toHaveLength(1);
    // One verification for the list and the room
    expect(asked).toHaveLength(1);
    o.entered[0].session.leave();
    host.leave();
  });

  it('a verification during a reconnect does not count either', async () => {
    const { asked, getSignalTicket } = tickets();
    const o = open('ben', { getSignalTicket });
    asked[0].resolve('t');
    await tick();
    [...world.server.sockets.values()][0].kill();
    await tick(500);
    // The attempt starts between two connections, before the next verification is asked for
    o.finder.create(room);
    await tick(60_000);
    expect([o.finder.stage, o.failures.length]).toEqual(['verifying', 0]);
    asked.at(-1)!.resolve('t');
    await tick(200);
    expect(o.entered).toHaveLength(1);
    o.entered[0].session.leave();
  });

  it('a failed verification fails the waiting attempt and can be retried', async () => {
    const { asked, getSignalTicket } = tickets();
    const o = open('ben', { getSignalTicket });
    o.finder.create(room);
    asked[0].reject(new Error('no'));
    await tick();
    expect(reasons(o)).toEqual(['verification']);
    expect([o.finder.stage, o.finder.problem]).toEqual(['offline', 'verification']);
    expect(o.finder.retry()).toBe(true);
    expect(o.finder.stage).toBe('verifying');
    asked[1].resolve('t');
    await tick();
    expect(o.finder.stage).toBe('online');
  });

  it('closing during verification aborts it, and a ticket arriving anyway opens nothing', async () => {
    const { asked, getSignalTicket } = tickets();
    const { finder } = open('ben', { getSignalTicket });
    finder.close();
    expect(asked[0].signal.aborted).toBe(true);
    asked[0].resolve('t');
    await tick();
    expect(world.server.connects).toBe(0);
  });

  it('a ticket provider reporting an unknown game ends the search', async () => {
    const o = open('ben', { getSignalTicket: () => Promise.reject(new RefusedError('game')) });
    await tick(20_000);
    expect(o.stages).toEqual(['offline:game']);
  });

  it('after the hand-over the session verifies again by itself', async () => {
    const { asked, getSignalTicket } = tickets();
    const o = open('ann', { getSignalTicket });
    asked[0].resolve('t');
    await tick();
    o.finder.create(room);
    await tick();
    const { session } = o.entered[0], seen = o.stages.length;
    const codes: (string | null)[] = [];
    session.onCode = code => codes.push(code);
    [...world.server.sockets.values()][0].kill();
    await tick(1500);
    asked[1].resolve('t');
    await tick(100);
    expect(codes).toHaveLength(1);
    expect(o.stages).toHaveLength(seen);
    session.leave();
  });
});

describe('joinRoom: aborting', () => {
  it('rejects with cancelled and closes what it was given', async () => {
    const host = await world.create('ann');
    for (const ms of [0, 2, 5, 8]) {
      const abort = new AbortController(), deps = world.deps('ben');
      const joining = joinRoom(deps, { code: host.code! }, 'ben', undefined, abort.signal).catch(e => e);
      await tick(ms);
      abort.abort();
      const error = await settle(joining);
      expect(error).toBeInstanceOf(JoinError);
      expect(error.reason).toBe('cancelled');
      await tick();
      expect(openLinks('ben')).toBe(0);
      expect(world.server.sockets.size).toBe(1);
    }
    await tick(5000);
    expect(host.members.size).toBe(1);
    host.leave();
  });

  it('an already aborted signal never connects', async () => {
    const error = await settle(joinRoom(world.deps('ben'), { code: 'AAAAAA' }, 'ben', undefined, AbortSignal.abort()).catch(e => e));
    expect(error.reason).toBe('cancelled');
    await tick(5000);
    expect(world.server.sockets.size).toBe(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRoom, joinRoom, JoinError, JOIN_MS, REGISTER_RETRY_MS, HANDSHAKE_MS, MAX_MSG_BYTES, PING_MS, PING_MISSES, PLAY_PING_MISSES, type CloseReason, type RoomSession } from '../src/room.js';
import { CLOSE, LIMITS } from '../src/protocol.js';
import { REQUEST_MS, SignalClient } from '../src/signalClient.js';
import { channels } from '../src/channels.js';
import { FakeNet, FakeSignalServer } from './fakes.js';

let server: FakeSignalServer;
let net: FakeNet;

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeSignalServer();
  net = new FakeNet();
});
afterEach(() => {
  vi.useRealTimers();
});

const tick = async (ms = 50): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));

function deps(node: string, opts: { version?: string; signalVersion?: string; net?: string } = {}) {
  const signal = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: opts.signalVersion ?? opts.version ?? 'v1' }, { socket: server.factory(opts.net ?? 'lan') });
  return { signal, links: net.factory(node), version: opts.version ?? 'v1' };
}

/** Record the messages and events a session receives */
function record(s: RoomSession) {
  const log = { msgs: [] as [number, unknown][], members: [] as [number, boolean][], hosts: [] as number[], closed: [] as CloseReason[] };
  s.onMessage = (from, msg) => log.msgs.push([from, msg]);
  s.onMember = (id, joined) => log.members.push([id, joined]);
  s.onHost = id => log.hosts.push(id);
  s.onClosed = r => log.closed.push(r);
  return log;
}

/** The reason code of a failed join or create */
const reasonOf = (e: unknown): string | undefined => (e instanceof JoinError ? e.reason : undefined);

/** Let an async operation complete while advancing fake time */
async function settle<T>(p: Promise<T>, ms = HANDSHAKE_MS * 3): Promise<T> {
  let out: { ok: true; v: T } | { ok: false; e: unknown } | undefined;
  p.then(v => (out = { ok: true, v }), e => (out = { ok: false, e }));
  for (let t = 0; t < ms && !out; t += 50) await tick(50);
  if (!out) throw new Error('not settled');
  if (!out.ok) throw out.e;
  return out.v;
}

async function threeRoom() {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
  const la = record(a);
  const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
  const lb = record(b);
  const c = await settle(joinRoom(deps('C'), { code: a.code! }, 'C'));
  const lc = record(c);
  await tick();
  return { a, b, c, la, lb, lc };
}

describe('creating and joining', () => {
  it.each(['B', 'C'])('delivers direct messages in order when joined reaches %s last', async slow => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    const lb = record(b);
    net.delay = (from, to, text) => from === 'A' && to === slow && JSON.parse(text).t === 'joined' ? 200 : 1;
    b.onMember = (id, joined) => {
      if (joined) for (const n of [1, 2]) b.send(id, n);
    };
    const lc = await settle(joinRoom(deps('C'), { code: a.code! }, 'C').then(c => {
      const log = record(c);
      for (const n of [3, 4]) c.send('all', n);
      return log;
    }));
    await tick(500);
    expect(lc.msgs).toEqual([[1, 1], [1, 2]]);
    expect(lb.msgs).toEqual([[2, 3], [2, 4]]);
  });

  it('does not migrate after leaving from the member callback', async () => {
    const { a, b, lb } = await threeRoom();
    b.onMember = (id, joined) => { if (id === 0 && !joined) b.leave(); };
    a.leave();
    await tick(1000);
    expect(lb.closed).toEqual(['left']);
    expect(lb.hosts).toEqual([]);
  });

  it('the creator is member 0 and host, and gets a room code', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
    expect(a.self).toBe(0);
    expect(a.host).toBe(0);
    expect(a.code).toMatch(/^[A-Z2-9]{6}$/);
    expect([...a.members.keys()]).toEqual([0]);
  });

  it('a joiner links with every member, ids grow in join order, and every member list agrees', async () => {
    const { a, b, c, la } = await threeRoom();
    expect([a.self, b.self, c.self]).toEqual([0, 1, 2]);
    for (const s of [a, b, c]) {
      expect([...s.members.keys()].sort()).toEqual([0, 1, 2]);
      expect(s.members.get(2)!.name).toBe('C');
      expect(s.host).toBe(0);
    }
    expect(la.members).toEqual([
      [1, true],
      [2, true],
    ]);
    expect(net.openLinks('C')).toBe(2);
    expect(net.openLinks('B')).toBe(2);
  });

  it('messages: broadcast and point-to-point, reliable and ordered', async () => {
    const { a, b, c, la, lb, lc } = await threeRoom();
    c.send('all', { n: 1 });
    c.send('all', { n: 2 });
    b.send(0, 'hi host');
    a.send(2, 'hi C');
    await tick();
    expect(la.msgs).toEqual([
      [2, { n: 1 }],
      [2, { n: 2 }],
      [1, 'hi host'],
    ]);
    expect(lb.msgs).toEqual([
      [2, { n: 1 }],
      [2, { n: 2 }],
    ]);
    expect(lc.msgs).toEqual([[0, 'hi C']]);
  });

  it('a message over the size limit throws', async () => {
    const { a } = await threeRoom();
    expect(() => a.send('all', 'x'.repeat(70 * 1024))).toThrow();
  });

  it('failing to link with one member fails the whole join, closes every link it opened, and leaves the others unaffected', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    net.block('B', 'C');
    await expect(settle(joinRoom(deps('C'), { code: a.code! }, 'C'))).rejects.toMatchObject({ reason: 'link', member: 'B' });
    await tick(HANDSHAKE_MS * 2);
    expect(net.openLinks('C')).toBe(0);
    expect([...a.members.keys()]).toEqual([0, 1]);
    expect([...b.members.keys()]).toEqual([0, 1]);
    // Later joiners still get in, and ids are not reused
    const d = await settle(joinRoom(deps('D'), { code: a.code! }, 'D'));
    expect(d.self).toBeGreaterThan(1);
    await tick();
    expect(a.members.has(d.self) && b.members.has(d.self)).toBe(true);
  });

  it('failing to link with the host fails the join', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    net.block('A', 'B');
    await expect(settle(joinRoom(deps('B'), { code: a.code! }, 'B'))).rejects.toMatchObject({ reason: 'link', member: undefined });
  });

  it('refused when full, with a wrong password, or with a different version', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 2, password: 'pw' }));
    await expect(settle(joinRoom(deps('X'), { code: a.code! }, 'X', 'bad'))).rejects.toMatchObject({ reason: 'password' });
    await expect(settle(joinRoom(deps('V', { version: 'v2' }), { code: a.code! }, 'V', 'pw'))).rejects.toMatchObject({ reason: 'version' });
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B', 'pw'));
    await tick();
    await expect(settle(joinRoom(deps('C'), { code: a.code! }, 'C', 'pw'))).rejects.toMatchObject({ reason: 'full' });
    await expect(settle(joinRoom(deps('N'), { code: 'ZZZZZZ' }, 'N'))).rejects.toMatchObject({ reason: 'no-room' });
  });

  it('the host checks version and capacity again itself, without trusting the service', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 2 }));
    // The service sees the same version, but the code version differs
    await expect(settle(joinRoom(deps('V', { signalVersion: 'v1', version: 'v2' }), { code: a.code! }, 'V'))).rejects.toMatchObject({ reason: 'version' });
    // Two join at once: the service lets both through (its count is still 1), the host takes only one
    const results = await Promise.allSettled([
      settle(joinRoom(deps('B'), { code: a.code! }, 'B')),
      settle(joinRoom(deps('C'), { code: a.code! }, 'C')),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(reasonOf(rejected.reason)).toBe('full');
    expect(a.members.size).toBe(2);
  });
});

describe('leaving and host changes', () => {
  it('a member leaves: every other peer gets the leave event and the room count updates', async () => {
    const { a, b, c, la, lb, lc } = await threeRoom();
    c.leave();
    await tick();
    expect(la.members).toContainEqual([2, false]);
    expect(lb.members).toContainEqual([2, false]);
    expect(lc.closed).toHaveLength(1);
    expect([...a.members.keys()]).toEqual([0, 1]);
    expect([...b.members.keys()]).toEqual([0, 1]);
    const room = [...server.core['conns'].values()].find(s => s.room)!.room!;
    expect(room.players).toBe(2);
  });

  it('after the host leaves the smallest id becomes host and registers the room again (the code changes)', async () => {
    const { a, b, c, lb, lc } = await threeRoom();
    const oldCode = a.code;
    const codes: (string | null)[] = [];
    b.onCode = code => codes.push(code);
    a.leave();
    await tick(500);
    expect(lb.hosts).toEqual([1]);
    expect(lc.hosts).toEqual([1]);
    expect(b.host).toBe(1);
    expect(c.host).toBe(1);
    expect([...c.members.keys()]).toEqual([1, 2]);
    expect(codes).toHaveLength(1);
    expect(b.code).toBe(codes[0]);
    expect(b.code).not.toBe(oldCode);
    // The new host accepts new members as usual
    const d = await settle(joinRoom(deps('D'), { code: b.code! }, 'D'));
    await tick();
    expect(d.host).toBe(1);
    expect([...d.members.keys()].sort()).toEqual([1, 2, 3]);
    expect(c.members.has(3)).toBe(true);
  });

  it('missed heartbeats count as a lost link; losing the host this way also changes the host', async () => {
    const { b, c, lb, lc } = await threeRoom();
    await tick(PING_MS * 3);
    expect(b.members.get(2)!.rtt).toBeGreaterThanOrEqual(0);
    net.cut('A');
    await tick(PING_MS * (PING_MISSES + 3));
    expect(lb.members).toContainEqual([0, false]);
    expect(lc.members).toContainEqual([0, false]);
    expect(b.host).toBe(1);
    expect(c.host).toBe(1);
  });
});

describe('signaling service', () => {
  it('devices on the same network list the room; joining by code works from any network', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    const lists: number[] = [];
    watcher.onRooms = l => lists.push(l.length);
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    await tick();
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0]).toMatchObject({ name: 'room', hostName: 'A', players: 1, max: 8, locked: false });
    const far = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('far') });
    await settle(far.ready());
    far.watch();
    await tick();
    expect(far.rooms).toHaveLength(0);
    const b = await settle(joinRoom({ ...deps('B'), signal: far }, { code: a.code! }, 'B'));
    await tick();
    expect(b.members.size).toBe(2);
    expect(watcher.rooms[0].players).toBe(2);
  });

  it('established links keep working after the signaling service disconnects', async () => {
    const { a, c, la, lc } = await threeRoom();
    server.stop();
    await tick(100);
    c.send(0, 'still here');
    a.send('all', 'me too');
    await tick();
    expect(la.msgs).toContainEqual([2, 'still here']);
    expect(lc.msgs).toContainEqual([0, 'me too']);
  });

  it('entering the match removes the room from the list without affecting links', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b, c, lb } = await threeRoom();
    await tick();
    expect(watcher.rooms).toHaveLength(1);
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    expect(watcher.rooms).toHaveLength(0);
    a.send(1, 'go');
    await tick();
    expect(lb.msgs).toContainEqual([0, 'go']);
  });

  it('the room is withdrawn when the host disconnects, and a joiner still handshaking is told and fails', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    net.block('A', 'B');
    const p = joinRoom(deps('B'), { code: a.code! }, 'B');
    let err: unknown;
    p.catch(e => (err = e));
    await tick(200);
    a.leave();
    await tick(200);
    expect(reasonOf(err)).toBe('no-room');
  });
});

describe('match phase', () => {
  /** Break both ends of the link between B and C at once */
  function breakLink(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('a broken link between members removes nobody (awaiting the ruling) until drop; a broken link to the host removes as usual', async () => {
    const { a, b, c, la, lb, lc } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    lb.members.length = 0;
    breakLink('B', 'C');
    await tick(200);
    expect(b.members.has(2)).toBe(true);
    expect(c.members.has(1)).toBe(true);
    expect(lb.members).toEqual([]);
    b.drop(2);
    expect(b.members.has(2)).toBe(false);
    expect(lb.members).toEqual([[2, false]]);
    breakLink('A', 'C');
    await tick(200);
    expect(a.members.has(2)).toBe(false);
    expect(la.members).toContainEqual([2, false]);
    // The end that lost the host migrates as usual
    expect(lc.hosts).toEqual([1]);
  });

  it('in a match the heartbeat timeout is relaxed: the room-phase timeout does not count, only the match limit does', async () => {
    const { a, c, la } = await threeRoom();
    for (const s of [a, c]) s.enterMatch();
    net.cut('C');
    await tick(PING_MS * (PING_MISSES + 2));
    expect(a.members.has(2)).toBe(true);
    await tick(PING_MS * (PLAY_PING_MISSES - PING_MISSES + 2));
    expect(la.members).toContainEqual([2, false]);
  });

  it('no link is judged lost while the timeout is overridden (building the world), and judging resumes after restoring it', async () => {
    const { a, b, c, la } = await threeRoom();
    for (const s of [a, b, c]) {
      s.enterMatch();
      s.setLinkTimeout(60_000);
    }
    net.cut('C');
    await tick(PING_MS * (PLAY_PING_MISSES + 5));
    expect(a.members.has(2)).toBe(true);
    a.setLinkTimeout(null);
    await tick(PING_MS * 2);
    expect(la.members).toContainEqual([2, false]);
  });

  it('the host drops another member; a member dropping the host migrates', async () => {
    const { a, b, lb } = await threeRoom();
    a.drop(2);
    await tick(200);
    expect([...a.members.keys()]).toEqual([0, 1]);
    b.drop(0);
    expect(lb.hosts).toEqual([1]);
  });

  it('back to the room: the host registers again with the new signaling client (the code changes), and the list shows the reported seats', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b, c } = await threeRoom();
    const old = a.code;
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    expect(watcher.rooms).toHaveLength(0);
    const codes: (string | null)[] = [];
    a.onCode = code => codes.push(code);
    for (const [s, node] of [[a, 'lan'], [b, 'lan'], [c, 'lan']] as const) s.backToRoom(new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory(node) }));
    await tick(300);
    // The old code is void as registering starts (null), then the new one arrives
    expect(codes).toEqual([null, a.code]);
    expect(a.code).not.toBe(old);
    expect(watcher.rooms).toHaveLength(1);
    a.setOccupancy(4, 6);
    await tick(100);
    expect(watcher.rooms[0]).toMatchObject({ players: 4, max: 6, state: 'lobby' });
    // Joining works again after going back to the room
    const d = await settle(joinRoom(deps('D'), { code: a.code! }, 'D'));
    expect(d.host).toBe(0);
  });
});

async function fullRoom(n: number) {
  const a = await settle(createRoom(deps('N0'), { name: 'room', hostName: 'H0', max: 8 }), HANDSHAKE_MS * 3);
  const sessions: RoomSession[] = [a];
  for (let i = 1; i < n; i++) sessions.push(await settle(joinRoom(deps(`N${i}`), { code: a.code! }, `H${i}`)));
  await tick();
  return sessions;
}

describe('room size limit', () => {
  it('at most 8: 8 members fully linked (7 links each), the 9th is refused and the room is unaffected', async () => {
    const s = await fullRoom(8);
    for (const m of s) expect(m.members.size).toBe(8);
    for (let i = 0; i < 8; i++) expect(net.openLinks(`N${i}`)).toBe(7);
    await expect(settle(joinRoom(deps('N8'), { code: s[0].code! }, 'H8'))).rejects.toMatchObject({ reason: 'full' });
    await tick(HANDSHAKE_MS);
    for (const m of s) expect(m.members.size).toBe(8);
    expect(net.openLinks('N8')).toBe(0);
  });

  it('the listed count follows joins and leaves, and a full room shows as full', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 2 }));
    await tick();
    expect(watcher.rooms[0]).toMatchObject({ players: 1, max: 2 });
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    await tick();
    expect(watcher.rooms[0]).toMatchObject({ players: 2, max: 2 });
    b.leave();
    await tick();
    expect(watcher.rooms[0]).toMatchObject({ players: 1, max: 2 });
  });
});

describe('a failed join leaves no half member', () => {
  it('when a join fails on one member, existing members see no join or leave event, and neither the member list nor the listed count changes', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    const lb = record(b);
    await tick();
    la.members.length = 0;
    net.block('B', 'C');
    await expect(settle(joinRoom(deps('C'), { code: a.code! }, 'C'))).rejects.toMatchObject({ reason: 'link', member: 'B' });
    await tick(HANDSHAKE_MS * 2);
    expect(la.members).toEqual([]);
    expect(lb.members).toEqual([]);
    expect(a.members.size).toBe(2);
    expect(b.members.size).toBe(2);
    expect(watcher.rooms[0].players).toBe(2);
    expect(net.openLinks('C')).toBe(0);
    expect(net.openLinks('A')).toBe(1);
    expect(net.openLinks('B')).toBe(1);
  });

  it('a joiner giving up mid-handshake (its link to the host closes) is rolled back too, and the room is unaffected', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    const p = joinRoom(deps('B'), { code: a.code! }, 'B');
    let err: unknown;
    p.catch(e => (err = e));
    // Wait until the host has opened a link for it (handshake not finished)
    for (let t = 0; t < 500 && ![...net.links.values()].some(l => l.node === 'A'); t += 1) await tick(1);
    for (const l of [...net.links.values()]) {
      if (l.node !== 'A') continue;
      const x = l as unknown as { fail(): void; peer: { fail(): void } | null };
      x.fail();
      x.peer?.fail();
    }
    await tick(HANDSHAKE_MS * 2);
    expect(['host-left', 'link']).toContain(reasonOf(err));
    expect(a.members.size).toBe(1);
    expect(la.members).toEqual([]);
  });
});

describe('leaving', () => {
  it('a lone host leaving withdraws the room (list empty), the session is told it closed, and a second leave does not notify again', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    await tick();
    expect(watcher.rooms).toHaveLength(1);
    a.leave();
    a.leave();
    await tick();
    expect(la.closed).toHaveLength(1);
    expect(watcher.rooms).toHaveLength(0);
  });

  it('after leaving the session neither sends nor receives: send does not throw and sends nothing', async () => {
    const { a, b, lb } = await threeRoom();
    b.leave();
    await tick();
    lb.msgs.length = 0;
    expect(() => b.send('all', 'x')).not.toThrow();
    a.send(1, 'to gone member');
    await tick();
    expect(lb.msgs).toEqual([]);
  });

  it('after migration the service lists the new host: the host name changes and the old code is void', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b } = await threeRoom();
    await tick();
    expect(watcher.rooms[0].hostName).toBe('A');
    const old = a.code!;
    a.leave();
    await tick(500);
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0].hostName).toBe('B');
    expect(watcher.rooms[0].players).toBe(2);
    await expect(settle(joinRoom(deps('X'), { code: old }, 'X'))).rejects.toMatchObject({ reason: 'no-room' });
    const x = await settle(joinRoom(deps('X'), { code: b.code! }, 'X'));
    expect(x.host).toBe(1);
  });

  it('hosts leaving one after another: the smallest id takes over each time', async () => {
    const { a, b, c, lc } = await threeRoom();
    a.leave();
    await tick(500);
    expect(c.host).toBe(1);
    b.leave();
    await tick(500);
    expect(c.host).toBe(2);
    expect(lc.hosts).toEqual([1, 2]);
    expect([...c.members.keys()]).toEqual([2]);
    expect(c.code).toBeTruthy();
  });

  it('in a match a member saying goodbye is removed at once; the host leaving migrates at once', async () => {
    const { a, b, c, la, lb } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    c.leave();
    await tick(200);
    expect(la.members).toContainEqual([2, false]);
    expect(lb.members).toContainEqual([2, false]);
    expect(b.members.has(2)).toBe(false);
    a.leave();
    await tick(200);
    expect(lb.hosts).toEqual([1]);
    expect(b.host).toBe(1);
  });

  it('a new host in the match phase does not register with the service (the room does not reappear in the list)', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b, c } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    a.leave();
    await tick(500);
    expect(b.host).toBe(1);
    expect(b.code).toBeNull();
    expect(watcher.rooms).toHaveLength(0);
  });
});

describe('after the match starts', () => {
  it('a room in a match cannot be joined by code either', async () => {
    const { a, b, c } = await threeRoom();
    const code = a.code!;
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    await expect(settle(joinRoom(deps('D'), { code }, 'D'))).rejects.toThrow();
    expect(a.members.size).toBe(3);
  });

  it('once the host started the match it refuses joins itself (playing) even if the service lets them through', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    // The host entered the match but its signaling connection is still up (the service has not processed the state yet): join through a session on the host's signaling client
    const sig = deps('B');
    const p = joinRoom(sig, { code: a.code! }, 'B');
    p.catch(() => {});
    a.enterMatch();
    await tick(HANDSHAKE_MS * 2);
    await expect(p).rejects.toThrow();
    expect(a.members.size).toBe(1);
  });
});

describe('message size', () => {
  it('the limit counts encoded bytes: a message near the limit is sent, one pushed over it by multi-byte characters throws', async () => {
    const { a, c, lc } = await threeRoom();
    expect(() => a.send(2, 'x'.repeat(60 * 1024))).not.toThrow();
    await tick();
    expect(lc.msgs.at(-1)![1]).toHaveLength(60 * 1024);
    expect(() => a.send(2, '\u6c49'.repeat(30_000))).toThrow();
    expect(() => c.send('all', 'y'.repeat(MAX_MSG_BYTES))).toThrow();
  });
});

describe('disconnecting from the service on entering the match', () => {
  it('every member (not only the host) closes its signaling connection, and links stay', async () => {
    const { a, b, c } = await threeRoom();
    expect(server.core.size).toBe(3);
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    expect(server.core.size).toBe(0);
    expect(net.openLinks('A')).toBe(2);
    expect(net.openLinks('B')).toBe(2);
    expect(net.openLinks('C')).toBe(2);
  });
});

describe('concurrent joins (the host handles one at a time)', () => {
  /** Start several joins at once and wait for all of them */
  async function together(code: string, names: string[]): Promise<RoomSession[]> {
    const ps = names.map(n => joinRoom(deps(n), { code }, n));
    return settle(Promise.all(ps), HANDSHAKE_MS * 6);
  }

  const ids = (s: RoomSession): number[] => [...s.members.keys()].sort((x, y) => x - y);

  it('two join at once: every member list agrees and every pair is linked', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    const [c, d] = await together(a.code!, ['C', 'D']);
    await tick(200);
    for (const s of [a, b, c, d]) expect(ids(s)).toEqual([0, 1, 2, 3]);
    for (const n of ['A', 'B', 'C', 'D']) expect(net.openLinks(n)).toBe(3);
    // C and D can message each other directly
    const got: unknown[] = [];
    d.onMessage = (_f, m) => got.push(m);
    c.send(d.self, 'hi');
    await tick();
    expect(got).toEqual(['hi']);
  });

  it('three join at once: fully linked as well', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const ss = await together(a.code!, ['B', 'C', 'D']);
    await tick(200);
    for (const s of [a, ...ss]) expect(ids(s)).toEqual([0, 1, 2, 3]);
    for (const n of ['A', 'B', 'C', 'D']) expect(net.openLinks(n)).toBe(3);
  });

  it('a queued joiner giving up affects neither the one before nor the one after, and every member list agrees', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const pb = joinRoom(deps('B'), { code: a.code! }, 'B');
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    let cErr: unknown;
    pc.catch(e => (cErr = e));
    const pd = joinRoom(deps('D'), { code: a.code! }, 'D');
    // Wait for C's link (queued), then break it
    for (let t = 0; t < 500 && ![...net.links.values()].some(l => l.node === 'C' && l.open); t += 1) await tick(1);
    for (const l of [...net.links.values()]) {
      if (l.node !== 'C') continue;
      const x = l as unknown as { fail(): void; peer: { fail(): void } | null };
      x.fail();
      x.peer?.fail();
    }
    const [b, d] = await settle(Promise.all([pb, pd]), HANDSHAKE_MS * 6);
    await tick(HANDSHAKE_MS);
    expect(cErr).toBeTruthy();
    for (const s of [a, b, d]) expect(ids(s)).toEqual([0, b.self, d.self].sort((x, y) => x - y));
    expect(net.openLinks('B')).toBe(2);
    expect(net.openLinks('D')).toBe(2);
  });
});

describe('link rulings in the room phase', () => {
  function breakLink(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('a link between two members breaks: the host removes the later joiner, every member list agrees, and the removed one gets the reason', async () => {
    const { a, b, c, la, lb, lc } = await threeRoom();
    for (const l of [la, lb]) l.members.length = 0;
    breakLink('B', 'C');
    await tick(1500);
    for (const s of [a, b]) expect([...s.members.keys()]).toEqual([0, 1]);
    expect(la.members).toEqual([[2, false]]);
    expect(lb.members).toEqual([[2, false]]);
    expect(lc.closed).toEqual(['link']);
    void c;
  });
});

describe('a new host reporting occupancy before registering', () => {
  it('reporting seats right in the host-change callback: the service does not disconnect it, and the list shows the reported count once registered', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b } = await threeRoom();
    b.onHost = id => {
      if (id === b.self) b.setOccupancy(5, 7);
    };
    a.leave();
    await tick(800);
    expect(b.host).toBe(1);
    expect(b.code).toBeTruthy();
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0]).toMatchObject({ players: 5, max: 7, hostName: 'B' });
  });
});

describe('join reasons and time limits', () => {
  it('the host cancels a join (the joiner never gets ready): the joiner sees cancelled, not host-left', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    void b;
    // C cannot link with B, and C's own limit runs later than the host's cancel: stall C's handshake without letting it time out first
    net.block('C', 'B');
    const p = joinRoom(deps('C'), { code: a.code! }, 'C');
    let err: unknown;
    p.catch(e => (err = e));
    await tick(HANDSHAKE_MS * 4);
    expect(['link', 'cancelled']).toContain(reasonOf(err));
    expect(reasonOf(err)).not.toBe('host-left');
  });

  it('the service stays unreachable: the join fails within the limit with timeout', async () => {
    server.up = false;
    const p = joinRoom(deps('B'), { code: 'ABCDEF' }, 'B');
    let err: unknown;
    p.catch(e => (err = e));
    await tick(REQUEST_MS + 500);
    expect(err).toBeInstanceOf(JoinError);
    expect(reasonOf(err)).toBe('timeout');
  });
});

describe('members vanishing silently in the room phase', () => {
  it('a member closes the page or goes offline (no goodbye): the host removes it and announces it, and every member list agrees', async () => {
    const { a, b, la, lb } = await threeRoom();
    for (const l of [la, lb]) l.members.length = 0;
    net.cut('C');
    await tick(PING_MS * (PING_MISSES + 4));
    expect([...a.members.keys()]).toEqual([0, 1]);
    expect([...b.members.keys()]).toEqual([0, 1]);
    expect(la.members).toEqual([[2, false]]);
    expect(lb.members).toEqual([[2, false]]);
  });

  it('the host notices the loss first and a member reports it later: the host answers the reporter with the removal', async () => {
    const { a, b, c } = await threeRoom();
    // Break only A–C: the host removes C first; then break B–C, so C is already gone on the host's side when B's report arrives
    for (const l of net.links.values()) {
      const x = l as unknown as { node: string; peer: { node: string; fail(): void } | null; fail(): void };
      if (x.node === 'A' && x.peer?.node === 'C') {
        x.fail();
        x.peer.fail();
      }
    }
    await tick(200);
    expect(a.members.has(2)).toBe(false);
    for (const l of net.links.values()) {
      const x = l as unknown as { node: string; peer: { node: string; fail(): void } | null; fail(): void };
      if (x.node === 'B' && x.peer?.node === 'C') {
        x.fail();
        x.peer.fail();
      }
    }
    await tick(500);
    expect(b.members.has(2)).toBe(false);
    void c;
  });
});

describe('join queue and match start', () => {
  it('a queued joiner is not timed by the link-to-host limit: the one before stalls over 15 s and the one after still joins', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    net.block('C', 'B');
    // C and D start together: C is handled first and cannot link with B until it times out, D queues behind it
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    pc.catch(() => {});
    const d = await settle(joinRoom(deps('D'), { code: a.code! }, 'D'), JOIN_MS + HANDSHAKE_MS);
    expect([...d.members.keys()].sort()).toEqual([0, 1, d.self].sort());
  });

  it('joins still handshaking or queued when the match starts are void: the joiner sees playing and the host never announces it', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    la.members.length = 0;
    net.block('C', 'B');
    const errs: unknown[] = [];
    joinRoom(deps('C'), { code: a.code! }, 'C').catch(e => errs.push(e));
    await tick(300);
    joinRoom(deps('D'), { code: a.code! }, 'D').catch(e => errs.push(e));
    await tick(300);
    a.enterMatch();
    await tick(HANDSHAKE_MS * 3);
    expect(errs).toHaveLength(2);
    for (const e of errs) expect(reasonOf(e)).toBe('playing');
    expect(la.members).toEqual([]);
    expect([...a.members.keys()]).toEqual([0, 1]);
  });
});

describe('retrying a failed registration', () => {
  it('the service does not answer a new host registering (timeout): it retries later and the room reappears in the list', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b } = await threeRoom();
    // Swallow B's first registration
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let swallowed = 0;
    core.message = (id, t) => (t.includes('"t":"host"') && swallowed++ === 0 ? [] : orig(id, t));
    a.leave();
    await tick(REQUEST_MS + REGISTER_RETRY_MS + 1000);
    core.message = orig;
    expect(swallowed).toBeGreaterThanOrEqual(2);
    expect(b.code).toBeTruthy();
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0].hostName).toBe('B');
  });
});

describe('reasons for a failed create', () => {
  it.each(['disconnected', 'timeout'])('withdraws a failed registration on %s and keeps the client usable', async reason => {
    const d = deps('A');
    const apply = server.apply.bind(server);
    let first = true;
    server.apply = effects => {
      for (const e of effects) {
        if (first && 'msg' in e && e.msg.t === 'hosted') {
          first = false;
          if (reason === 'disconnected') server.sockets.get(e.to)?.kill();
        } else apply([e]);
      }
    };
    const opts = { name: 'room', hostName: 'A', max: 4 };
    await expect(settle(createRoom(d, opts))).rejects.toMatchObject({ reason });
    await tick(3000);
    const watcher = deps('watch').signal;
    watcher.watch();
    await tick();
    expect(watcher.rooms).toHaveLength(0);
    expect(d.signal.rehosting).toBe(false);
    const retry = await settle(createRoom(d, opts));
    expect(retry.code).toBeTruthy();
    retry.leave();
    watcher.close();
  });

  it('a refused create rejects with the refusal reason as a JoinError', async () => {
    for (let i = 0; i < 8; i++) await settle(createRoom(deps(`H${i}`), { name: `r${i}`, hostName: 'h', max: 4 }));
    const e = await settle(createRoom(deps('X'), { name: 'x', hostName: 'x', max: 4 })).catch(x => x);
    expect(e).toBeInstanceOf(JoinError);
    expect(reasonOf(e)).toBe('rooms');
  });
});

describe('all own links breaking in the room phase', () => {
  function cutPair(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('link to a member breaks first, then to the host: this peer leaves (link) instead of electing a member it cannot reach', async () => {
    const { c, lc } = await threeRoom();
    cutPair('C', 'B');
    await tick(1);
    cutPair('C', 'A');
    await tick(PING_MS * 20);
    expect(lc.closed).toEqual(['link']);
    expect(lc.hosts).toEqual([]);
    void c;
  });

  it('link to the host breaks first, then to a member: it never gets stuck with an unreachable host — it either leaves or is alone', async () => {
    const { c, lc } = await threeRoom();
    cutPair('C', 'A');
    await tick(1);
    cutPair('C', 'B');
    await tick(PING_MS * 20);
    const stuck = lc.closed.length === 0 && c.host !== c.self;
    expect(stuck).toBe(false);
    if (!lc.closed.length) expect([...c.members.keys()]).toEqual([c.self]);
  });
});

describe('registering again only once', () => {
  it('the service disconnects for longer than the retry interval after a registration was sent: it registers once after reconnecting (the code changes once)', async () => {
    const { a, b } = await threeRoom();
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let hosts = 0, first = true;
    core.message = (id, t) => {
      if (t.includes('"t":"host"')) {
        hosts++;
        if (first) {
          first = false;
          // The whole service stops as the registration arrives
          setTimeout(() => server.stop(), 0);
          return [];
        }
      }
      return orig(id, t);
    };
    const codes: (string | null)[] = [];
    b.onCode = code => codes.push(code);
    a.leave();
    await tick(REGISTER_RETRY_MS + 3000);
    hosts = 0;
    server.up = true;
    await tick(30_000);
    core.message = orig;
    expect(hosts).toBe(1);
    expect(codes).toHaveLength(1);
  });
});

describe('create and join failures on a closed signaling client', () => {
  it('with the signaling client closed, create and join fail with closed rather than a raw Error', async () => {
    const d1 = deps('X');
    d1.signal.close();
    const e1 = await settle(createRoom(d1, { name: 'r', hostName: 'x', max: 4 })).catch(x => x);
    expect(reasonOf(e1)).toBe('closed');
    const d2 = deps('Y');
    d2.signal.close();
    const e2 = await settle(joinRoom(d2, { code: 'ABCDEF' }, 'y')).catch(x => x);
    expect(reasonOf(e2)).toBe('closed');
  });
});

describe('room-phase migration does not split the room', () => {
  function cutPair(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('the link to the next host is down and the host vanishes before ruling: this peer leaves instead of skipping it and founding a second room', async () => {
    const [, b, c, d] = await fullRoom(4);
    const lc = record(c);
    // C (2) and B (1) lost their link; before C's report is handled, host 0 vanishes silently
    cutPair('N2', 'N1');
    net.cut('N0');
    await tick(PING_MS * (PING_MISSES + 4));
    expect(lc.closed).toEqual(['link']);
    expect(lc.hosts).toEqual([]);
    // The others accept B as host and no longer list C
    for (const s of [b, d]) {
      expect(s.host).toBe(1);
      expect(s.members.has(2)).toBe(false);
    }
  });
});

describe('reporting links broken in the match after going back to the room', () => {
  function cutPair(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('a link between two members breaks in a match (both still linked to the host): back in the room it is reported, the larger id is removed, and every member list agrees', async () => {
    const { a, b, c, lc } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    cutPair('B', 'C');
    await tick(200);
    expect(b.members.has(2)).toBe(true);
    for (const s of [a, b, c]) s.backToRoom(new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') }));
    await tick(2000);
    for (const s of [a, b]) expect([...s.members.keys()]).toEqual([0, 1]);
    expect(lc.closed).toEqual(['link']);
  });
});

/** Break both ends of the link between two devices at once (as real WebRTC: both sides see it close) */
function severLink(x: string, y: string): void {
  for (const l of net.links.values()) {
    const f = l as unknown as { node: string; peer: { node: string; fail(): void } | null; fail(): void };
    if (f.node === x && f.peer?.node === y) {
      f.fail();
      f.peer.fail();
    }
  }
}

/** Wait until the condition holds (at most maxMs of fake time, 1 ms at a time) */
async function until(cond: () => boolean, maxMs = 2000): Promise<void> {
  for (let t = 0; t < maxMs && !cond(); t++) await tick(1);
  if (!cond()) throw new Error('condition not met');
}

describe('join queue: refusals, migration, limits', () => {
  it('a queued joiner is checked only on its turn: a wrong version is refused without affecting the joiner behind it', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    net.block('C', 'B');
    const errs: Record<string, unknown> = {};
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    pc.catch(e => (errs.C = e));
    const pd = joinRoom(deps('D', { signalVersion: 'v1', version: 'v2' }), { code: a.code! }, 'D');
    pd.catch(e => (errs.D = e));
    const pe = joinRoom(deps('E'), { code: a.code! }, 'E');
    const e = await settle(pe, JOIN_MS + HANDSHAKE_MS);
    await tick(200);
    expect(reasonOf(errs.D)).toBe('version');
    expect(errs.C).toMatchObject({ reason: 'link', member: 'B' });
    expect([...a.members.keys()].sort()).toEqual([0, 1, e.self].sort());
    expect(net.openLinks('E')).toBe(2);
  });

  it('the host leaves while one joiner handshakes and one queues: both get host-left, the new host starts with an empty queue and accepts new members as usual', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    await tick();
    net.block('C', 'B');
    const errs: unknown[] = [];
    joinRoom(deps('C'), { code: a.code! }, 'C').catch(e => errs.push(e));
    joinRoom(deps('D'), { code: a.code! }, 'D').catch(e => errs.push(e));
    await tick(2000);
    a.leave();
    await tick(2000);
    expect(errs).toHaveLength(2);
    for (const e of errs) expect(['host-left', 'no-room']).toContain(reasonOf(e));
    expect(b.host).toBe(1);
    expect([...b.members.keys()]).toEqual([1]);
    const x = await settle(joinRoom(deps('X'), { code: b.code! }, 'X'));
    await tick(200);
    expect([...x.members.keys()].sort()).toEqual([1, x.self].sort());
    expect(net.openLinks('B')).toBe(1);
  });

  it('after the queued notice a joiner is no longer timed by the 15 s link-to-host limit, only by the overall 45 s limit', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    // Four joiners that cannot link with B queue first, 15 s each, so the last one, F, queues past the overall limit
    for (const n of ['C', 'D', 'E', 'G']) net.block(n, 'B');
    const t0 = Date.now();
    for (const n of ['C', 'D', 'E', 'G']) joinRoom(deps(n), { code: a.code! }, n).catch(() => {});
    let at = 0;
    let err: unknown;
    joinRoom(deps('F'), { code: a.code! }, 'F').catch(e => {
      err = e;
      at = Date.now() - t0;
    });
    await tick(JOIN_MS + 2000);
    expect(reasonOf(err)).toBe('join-timeout');
    expect(at).toBeGreaterThanOrEqual(JOIN_MS - 1000);
    expect(at).toBeLessThanOrEqual(JOIN_MS + 1500);
    await tick(HANDSHAKE_MS * 5);
    // All rolled back: the room still holds only the original two
    expect([...a.members.keys()]).toEqual([0, 1]);
    expect(net.openLinks('A')).toBe(1);
  });

  it('the whole join times out: rolled back, existing members unaffected, later joiners get in as usual', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    await tick();
    la.members.length = 0;
    // C's ready never gets out: every handshake succeeded but the host never announces it
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    let err: unknown;
    pc.catch(e => (err = e));
    await until(() => [...net.links.values()].some(l => l.node === 'C'));
    for (const l of net.links.values()) {
      if (l.node !== 'C') continue;
      const orig = l.send.bind(l);
      l.send = (t: string) => (t.includes('"ready"') ? undefined : orig(t));
    }
    await tick(JOIN_MS + 2000);
    expect(err).toBeInstanceOf(JoinError);
    expect(la.members).toEqual([]);
    expect([...a.members.keys()]).toEqual([0, 1]);
    expect([...b.members.keys()]).toEqual([0, 1]);
    expect(net.openLinks('C')).toBe(0);
    const d = await settle(joinRoom(deps('D'), { code: a.code! }, 'D'));
    expect(d.members.size).toBe(3);
  });

  it('the host cancels after waiting 30 s for ready: the joiner sees cancelled, not another reason', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    let err: unknown;
    pc.catch(e => (err = e));
    await until(() => [...net.links.values()].some(l => l.node === 'C'));
    for (const l of net.links.values()) {
      if (l.node !== 'C') continue;
      const orig = l.send.bind(l);
      l.send = (t: string) => (t.includes('"ready"') ? undefined : orig(t));
    }
    await tick(HANDSHAKE_MS * 2 + 2000);
    expect(err).toBeInstanceOf(JoinError);
    expect(reasonOf(err)).toBe('cancelled');
    expect(la.members).toEqual([]);
    expect([...a.members.keys()]).toEqual([0]);
  });

  it('a late ready from a joiner handshaking when the match started does not make it a member', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const la = record(a);
    await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
    await tick();
    la.members.length = 0;
    net.block('C', 'B');
    const pc = joinRoom(deps('C'), { code: a.code! }, 'C');
    let err: unknown;
    pc.catch(e => (err = e));
    await until(() => [...net.links.values()].some(l => l.node === 'A' && (l as unknown as { peer: { node: string } | null }).peer?.node === 'C'));
    await tick(300);
    a.enterMatch();
    // A ready sent before the match started that arrives after it
    const hostSide = [...net.links.values()].find(l => l.node === 'A' && (l as unknown as { peer: { node: string } | null }).peer?.node === 'C')!;
    hostSide.onmessage?.(JSON.stringify({ t: 'ready' }));
    await tick(HANDSHAKE_MS * 2);
    expect(reasonOf(err)).toBe('playing');
    expect(la.members).toEqual([]);
    expect([...a.members.keys()]).toEqual([0, 1]);
    a.send('all', 'still ok');
  });
});

describe('unreachable service and repeated attempts by the same joiner', () => {
  it('creating while the service stays unreachable fails within 12 s with timeout', async () => {
    server.up = false;
    const p = createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 });
    let err: unknown;
    p.catch(e => (err = e));
    await tick(REQUEST_MS - 500);
    expect(err).toBeUndefined();
    await tick(1000);
    expect(err).toBeInstanceOf(JoinError);
    expect(reasonOf(err)).toBe('timeout');
  });

  it('a second request from the same joiner drops the previous link and timer, leaving no dangling timer', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const sig = (a as unknown as { deps: { signal: SignalClient } }).deps.signal;
    await tick();
    const base = vi.getTimerCount();
    sig.onPeer!('same-peer');
    await tick(5);
    const one = vi.getTimerCount();
    expect(one).toBeGreaterThan(base);
    sig.onPeer!('same-peer');
    await tick(5);
    expect(vi.getTimerCount()).toBe(one);
    const mine = [...net.links.values()].filter(l => l.node === 'A');
    expect(mine).toHaveLength(2);
    expect(mine[0].closed).toBe(true);
    expect(mine[1].closed).toBe(false);
    // The last one is cleared too when the handshake limit runs out
    await tick(HANDSHAKE_MS + 500);
    expect(mine[1].closed).toBe(true);
  });
});

describe('a new host first rules on members it knows it lost', () => {
  it('a link between members breaks and the host vanishes before handling the report: the new host removes the member, tells the others, and the removed one leaves', async () => {
    const [, b, c, d] = await fullRoom(4);
    const lc = record(c);
    const ld = record(d);
    // D and B lost their link (B marked it and reported it), then host N0 vanishes silently
    net.cut('N0');
    severLink('N3', 'N1');
    await tick(PING_MS * (PING_MISSES + 5));
    expect(b.host).toBe(1);
    expect([...b.members.keys()]).toEqual([1, 2]);
    expect([...c.members.keys()]).toEqual([1, 2]);
    expect(lc.hosts).toEqual([1]);
    expect(ld.closed).toEqual(['link']);
  });
});

/** Make the service refuse every registration with `reason` until `stop()`; counts the attempts. */
function refuseHosting(reason = 'rooms') {
  const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
  const orig = core.message.bind(core);
  const r = { attempts: 0, stop: () => void (core.message = orig) };
  core.message = (id, t) => {
    if (t.includes('"t":"host"')) {
      r.attempts++;
      return [{ to: id, msg: { t: 'refused', reason } }];
    }
    return orig(id, t);
  };
  return r;
}

describe('registration refused by the service', () => {
  it('a new host whose name is too long for the service reports text once and never retries (nothing is sent)', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const longName = 'B'.repeat(LIMITS.textLen + 1);
    const db = deps('B');
    const b = await settle(joinRoom(db, { code: a.code! }, longName));
    const hostCalls = vi.spyOn(db.signal, 'host');
    await tick();
    const failures: string[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    let hosts = 0;
    core.message = (id, t) => (t.includes('"t":"host"') && hosts++, orig(id, t));
    a.leave();
    await tick(REGISTER_RETRY_MS * 3 + 500);
    expect(b.host).toBe(b.self);
    expect(failures).toEqual(['text']);
    // Tried once, refused locally by the signaling client, never retried
    expect(hostCalls).toHaveBeenCalledTimes(1);
    expect(hosts).toBe(0);
    expect(b.code).toBeNull();
    core.message = orig;
  });

  it('a re-registration the signaling client sends itself after a reconnect is refused: reported, retried, and listed again once it clears', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    await tick();
    expect(watcher.rooms).toHaveLength(1);
    const failures: string[] = [];
    const codes: (string | null)[] = [];
    a.onRegisterFailed = reason => failures.push(reason);
    a.onCode = code => codes.push(code);
    const refuse = refuseHosting();
    // Every signaling connection drops; the clients reconnect and A's client registers the room again by itself
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(refuse.attempts).toBe(1);
    expect(failures).toEqual(['rooms']);
    expect(a.code).toBeNull();
    // The game is told the code is gone
    expect(codes).toEqual([null]);
    expect(watcher.rooms).toHaveLength(0);
    // Retried every REGISTER_RETRY_MS by the session, reported once
    await tick(REGISTER_RETRY_MS);
    expect(refuse.attempts).toBe(2);
    expect(failures).toEqual(['rooms']);
    refuse.stop();
    await tick(REGISTER_RETRY_MS);
    expect(a.code).toBeTruthy();
    expect(codes).toEqual([null, a.code]);
    expect(watcher.rooms).toHaveLength(1);
    a.leave();
    watcher.close();
  });

  it('a re-registration after a reconnect refused for a reason that cannot clear up is reported and not retried', async () => {
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const failures: string[] = [];
    a.onRegisterFailed = reason => failures.push(reason);
    const refuse = refuseHosting('limits');
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000 + REGISTER_RETRY_MS * 3);
    expect(refuse.attempts).toBe(1);
    expect(failures).toEqual(['limits']);
    expect(a.code).toBeNull();
    refuse.stop();
    a.leave();
  });

  it('a new host whose registration is refused (too many rooms) reports it once, retries, and gets a code when the refusal clears', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    const codes: (string | null)[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    b.onCode = code => codes.push(code);
    const refuse = refuseHosting();
    a.leave();
    await tick(REGISTER_RETRY_MS * 3 + 500);
    expect(b.host).toBe(1);
    expect(b.code).toBeNull();
    // Retried every REGISTER_RETRY_MS, reported once (the reason did not change)
    expect(refuse.attempts).toBe(4);
    expect(failures).toEqual(['rooms']);
    // While unregistered, occupancy is only remembered: no update reaches the service for a connection with no room
    b.setOccupancy(2, 4);
    await tick(200);
    expect(b.members.size).toBe(2);
    expect(watcher.rooms).toHaveLength(0);
    refuse.stop();
    await tick(REGISTER_RETRY_MS);
    expect(b.code).toBeTruthy();
    expect(codes).toEqual([b.code]);
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0]).toMatchObject({ hostName: 'B', players: 2, max: 4 });
    expect(failures).toEqual(['rooms']);
  });

  it('a host whose registration after backToRoom is refused reports it and retries; the event reaches channels', async () => {
    const { a, b, c } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    await tick();
    const failures: string[] = [];
    channels(a).channel('x').onRegisterFailed = reason => failures.push(reason);
    const refuse = refuseHosting();
    a.backToRoom(new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') }));
    await tick(REGISTER_RETRY_MS + 500);
    expect(failures).toEqual(['rooms']);
    expect(refuse.attempts).toBe(2);
    refuse.stop();
    await tick(REGISTER_RETRY_MS);
    expect(a.code).toBeTruthy();
  });

  it('a refusal that cannot clear up (room size outside the game limits) is reported and not retried', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    const refuse = refuseHosting('limits');
    a.leave();
    await tick(REGISTER_RETRY_MS * 3);
    expect(refuse.attempts).toBe(1);
    expect(failures).toEqual(['limits']);
    expect(b.code).toBeNull();
    refuse.stop();
  });

  it('retrying stops on entering the match and on leaving', async () => {
    const { a, b, c } = await threeRoom();
    const refuse = refuseHosting();
    a.leave();
    await tick(500);
    expect(refuse.attempts).toBe(1);
    for (const s of [b, c]) s.enterMatch();
    await tick(REGISTER_RETRY_MS * 3);
    expect(refuse.attempts).toBe(1);
    // Back in the room it registers again (and keeps retrying) until it leaves
    b.backToRoom(new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') }));
    await tick(500);
    expect(refuse.attempts).toBe(2);
    b.leave();
    await tick(REGISTER_RETRY_MS * 3);
    expect(refuse.attempts).toBe(2);
    refuse.stop();
  });
});

describe('which registration failures are reported', () => {
  it('two failures in a row with different reasons are both reported (rooms, then timeout)', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    const refuse = refuseHosting();
    a.leave();
    await tick(500);
    expect(failures).toEqual(['rooms']);
    refuse.stop();
    // From now on the service never answers a registration: the retry times out
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    core.message = (id, t) => (t.includes('"t":"host"') ? [] : orig(id, t));
    await tick(REGISTER_RETRY_MS + REQUEST_MS + 500);
    expect(failures).toEqual(['rooms', 'timeout']);
    core.message = orig;
  });

  it('a failure after a success is reported again, even with the same reason as before', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    const codes: (string | null)[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    b.onCode = code => codes.push(code);
    let refuse = refuseHosting();
    a.leave();
    await tick(500);
    expect(failures).toEqual(['rooms']);
    refuse.stop();
    await tick(REGISTER_RETRY_MS);
    expect(codes).toHaveLength(1);
    expect(b.code).toBe(codes[0]);
    // The signaling connection drops and the client's own re-registration is refused for the same reason
    refuse = refuseHosting();
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(2000);
    expect(failures).toEqual(['rooms', 'rooms']);
    expect(b.code).toBeNull();
    refuse.stop();
  });
});

describe('the retry timer and the signaling client\'s own re-registration', () => {
  it('a retry falling due while the client\'s re-registration after a reconnect awaits its answer waits for it: registered once, onCode once', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    const codes: (string | null)[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    b.onCode = code => codes.push(code);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    const held: [string, string][] = [];
    core.message = (id, t) => (t.includes('"t":"host"') ? (held.push([id, t]), []) : orig(id, t));
    a.leave();
    // B's registration gets no answer: timeout, retry scheduled REGISTER_RETRY_MS later; the client keeps the room
    await tick(REQUEST_MS + 500);
    expect(failures).toEqual(['timeout']);
    // Before the retry is due the connection drops; on reconnecting the client registers the room itself
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(1500);
    expect(held).toHaveLength(2);
    // The retry falls due while that registration is still unanswered
    await tick(REGISTER_RETRY_MS);
    expect(held).toHaveLength(2);
    core.message = orig;
    for (const [id, t] of held.splice(0)) server.apply(orig(id, t) as Parameters<typeof server.apply>[0]);
    await tick(REGISTER_RETRY_MS * 2);
    expect(codes).toHaveLength(1);
    expect(b.code).toBe(codes[0]);
    expect(failures).toEqual(['timeout']);
  });
});

describe('the service stops serving the game (CLOSE.game) while hosting', () => {
  /** Close every signaling connection with CLOSE.game, and refuse later connections the same way */
  function stopServingGame(): void {
    server.registered = false;
    for (const s of [...server.sockets.values()]) s.kill(CLOSE.game);
  }

  it('a registered host loses its code and reports game once; members report nothing and a later host reports game once', async () => {
    const { a, b, c } = await threeRoom();
    const failures: [string, string][] = [];
    const codes: (string | null)[] = [];
    a.onRegisterFailed = reason => failures.push(['A', reason]);
    b.onRegisterFailed = reason => failures.push(['B', reason]);
    c.onRegisterFailed = reason => failures.push(['C', reason]);
    a.onCode = code => codes.push(code);
    expect(a.code).toBeTruthy();
    stopServingGame();
    await tick(REGISTER_RETRY_MS * 3);
    expect(a.code).toBeNull();
    expect(codes).toEqual([null]);
    expect(failures).toEqual([['A', 'game']]);
    // The session keeps working; a new host tries to register, fails with game and does not retry
    a.leave();
    await tick(REGISTER_RETRY_MS * 3);
    expect(b.host).toBe(1);
    expect(b.code).toBeNull();
    expect(failures).toEqual([['A', 'game'], ['B', 'game']]);
    b.leave();
    c.leave();
  });

  it('a retry that waited for the client\'s own re-registration reports game when the service closes the connection instead of answering', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    const held: string[] = [];
    core.message = (id, t) => (t.includes('"t":"host"') ? (held.push(t), []) : orig(id, t));
    a.leave();
    // B's registration gets no answer: timeout, retry scheduled
    await tick(REQUEST_MS + 500);
    expect(failures).toEqual(['timeout']);
    // The connection drops; on reconnecting the client registers the room itself, still unanswered when the retry
    // falls due (so the retry is skipped)
    for (const s of [...server.sockets.values()]) s.kill();
    await tick(1500);
    await tick(REGISTER_RETRY_MS);
    expect(held).toHaveLength(2);
    stopServingGame();
    await tick(REGISTER_RETRY_MS * 3);
    expect(failures).toEqual(['timeout', 'game']);
    expect(b.code).toBeNull();
    core.message = orig;
  });

  it('createRoom failing with game leaves the caller\'s own onGameRefused handler on the client', async () => {
    const d = deps('A');
    let lobbyHeard = 0;
    d.signal.onGameRefused = () => lobbyHeard++;
    await settle(d.signal.ready());
    const created = createRoom(d, { name: 'room', hostName: 'A', max: 8 });
    // The service stops serving the game while the registration is under way
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    core.message = (id, t) => (t.includes('"t":"host"') ? [] : orig(id, t));
    await tick(100);
    stopServingGame();
    await expect(settle(created)).rejects.toSatisfy(e => reasonOf(e) === 'game');
    expect(lobbyHeard).toBe(1);
    expect(d.signal.gameRefused).toBe(true);
    core.message = orig;
  });

  it('a host() request pending when the connection is closed with game is reported once', async () => {
    const { a, b } = await threeRoom();
    const failures: string[] = [];
    b.onRegisterFailed = reason => failures.push(reason);
    const core = server.core as unknown as { message: (id: string, t: string) => unknown[] };
    const orig = core.message.bind(core);
    core.message = (id, t) => (t.includes('"t":"host"') ? [] : orig(id, t));
    a.leave();
    await tick(500);
    expect(failures).toEqual([]);
    stopServingGame();
    await tick(REQUEST_MS + REGISTER_RETRY_MS * 3);
    expect(failures).toEqual(['game']);
    core.message = orig;
  });
});

describe('occupancy', () => {
  it('values the service would treat as malformed throw a RangeError and are not sent', async () => {
    const watcher = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    await settle(watcher.ready());
    watcher.watch();
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
    await tick();
    const code = a.code;
    for (const [players, capacity] of [[0, 2], [1, 0], [3, 2], [2, 5], [5, 5], [1.5, 2], [1, Number.NaN]]) {
      expect(() => a.setOccupancy(players, capacity)).toThrow(RangeError);
    }
    await tick(2000);
    // The connection was not closed by the service: same registration, same code, listed as before
    expect(a.code).toBe(code);
    expect(watcher.rooms).toHaveLength(1);
    expect(watcher.rooms[0]).toMatchObject({ players: 1, max: 4 });
    a.setOccupancy(4, 4);
    await tick(100);
    expect(watcher.rooms[0]).toMatchObject({ players: 4, max: 4 });
  });

  it("the host's own join check counts the occupancy: a joiner the service let through gets full when no seat is left", async () => {
    // One human and one computer seat out of three: the game updates the occupancy as members join
    const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 8 }));
    const seated = (): void => a.setOccupancy(a.members.size + 1, 3);
    seated();
    a.onMember = () => seated();
    await tick();
    // Both are let through by the service (its count is 2 of 3); the host takes B and then has no seat for C
    const results = await Promise.allSettled([
      settle(joinRoom(deps('B'), { code: a.code! }, 'B')),
      settle(joinRoom(deps('C'), { code: a.code! }, 'C')),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(r => r.status === 'rejected') as PromiseRejectedResult;
    expect(reasonOf(rejected.reason)).toBe('full');
    expect(a.members.size).toBe(2);
  });
});

describe('members going back to the room before the host', () => {
  function cutPair(x: string, y: string): void {
    for (const l of net.links.values()) {
      const p = (l as unknown as { peer: { node: string; fail(): void } | null; node: string; fail(): void }).peer;
      if (l.node === x && p?.node === y) {
        (l as unknown as { fail(): void }).fail();
        p.fail();
      }
    }
  }

  it('a link between two members breaks in a match and both go back before the host: the report is held and ruled when the host goes back, and every member list agrees', async () => {
    const { a, b, c, lc } = await threeRoom();
    for (const s of [a, b, c]) s.enterMatch();
    cutPair('B', 'C');
    await tick(200);
    const sig = (): SignalClient => new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: server.factory('lan') });
    b.backToRoom(sig());
    c.backToRoom(sig());
    await tick(1500);
    // The host is still in the match phase: no ruling yet
    expect(lc.closed).toEqual([]);
    expect(a.members.has(2)).toBe(true);
    a.backToRoom(sig());
    await tick(2000);
    for (const s of [a, b]) expect([...s.members.keys()]).toEqual([0, 1]);
    expect(lc.closed).toEqual(['link']);
  });
});

it('limits early app data to the joining link without closing the lobby', async () => {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
  const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
  const lb = record(b);
  net.delay = (from, to, text) => from === 'A' && to === 'B' && JSON.parse(text).t === 'joined' ? 200 : 1;
  await settle(joinRoom(deps('C'), { code: a.code! }, 'C').then(c => {
    for (let i = 0; i < 65; i++) c.send(b.self, i);
  }));
  await tick(500);
  expect(lb.closed).toEqual([]);
  expect(lb.msgs).toEqual([]);
  expect([...a.members.keys()]).toEqual([0, 1]);
  expect([...b.members.keys()]).toEqual([0, 1]);
});

it('waits for local open when the host admits a peer first', async () => {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
  const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
  net.openDelay = 100;
  b.onMember = (id, joined) => { if (joined) b.send(id, 'hello'); };
  const log = await settle(joinRoom(deps('C'), { code: a.code! }, 'C').then(record));
  await tick(500);
  expect(log.closed).toEqual([]);
  expect(log.msgs).toEqual([[1, 'hello']]);
});

it('preserves early data when a goodbye also precedes the admission notice', async () => {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
  const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
  const log = record(b);
  net.delay = (from, to) => from === 'A' && to === 'B' ? 200 : 1;
  await settle(joinRoom(deps('C'), { code: a.code! }, 'C').then(c => {
    c.send(b.self, 'hello');
    c.leave();
  }));
  await tick(600);
  expect(log.members).toEqual([[2, true], [2, false]]);
  expect(log.msgs).toEqual([[2, 'hello']]);
});

it('withdraws an initial registration superseded by a join on the same client', async () => {
  const d = deps('A');
  await tick();
  const create = createRoom(d, { name: 'room', hostName: 'A', max: 4 });
  const join = d.signal.join({ code: 'ZZZZZZ' });
  const result = await settle(Promise.allSettled([create, join]));
  expect(result).toMatchObject([{ reason: { reason: 'closed' } }, { reason: { reason: 'no-room' } }]);
  const watcher = deps('watch').signal;
  watcher.watch();
  await tick(2000);
  expect(watcher.rooms).toHaveLength(0);
});

it('retains an admitted peer across host migration before its local open event', async () => {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
  const b = await settle(joinRoom(deps('B'), { code: a.code! }, 'B'));
  net.openDelay = 100;
  const c = await settle(joinRoom(deps('C'), { code: a.code! }, 'C'));
  a.leave();
  await tick(500);
  expect(b.host).toBe(1);
  expect(c.host).toBe(1);
  for (const peer of [b, c]) expect([...peer.members.keys()].sort()).toEqual([1, 2]);
});

it.each(['host', 'join'])('isolates a new registration from a pending %s and remembers it on disconnect', async previous => {
  const d = deps('A');
  const opts = { name: 'room', hostName: 'A', max: 4 };
  await tick();
  const first = previous === 'host' ? createRoom(d, opts) : d.signal.join({ code: 'ZZZZZZ' });
  const second = createRoom(d, opts);
  const result = await settle(Promise.allSettled([first, second]));
  expect(result.map(r => r.status)).toEqual(['rejected', 'fulfilled']);
  expect(d.signal.rehosting).toBe(true);
  for (const s of server.sockets.values()) s.kill();
  const watcher = deps('watch').signal;
  watcher.watch();
  await tick(2000);
  expect(watcher.rooms).toHaveLength(1);
});

it('starts the heartbeat grace period at admission after a slow handshake', async () => {
  const a = await settle(createRoom(deps('A'), { name: 'room', hostName: 'A', max: 4 }));
  const d = deps('B');
  const links = d.links;
  d.links = initiator => {
    const link = links(initiator);
    if (!initiator) {
      const signal = link.signal.bind(link);
      link.signal = data => { setTimeout(() => signal(data), 5300); };
    }
    return link;
  };
  const b = await settle(joinRoom(d, { code: a.code! }, 'B'));
  net.openDelay = 1000;
  const c = await settle(joinRoom(deps('C'), { code: a.code! }, 'C'));
  const log = record(c);
  await tick(2000);
  expect(log.closed).toEqual([]);
  expect([...b.members.keys()]).toEqual([0, 1, 2]);
});

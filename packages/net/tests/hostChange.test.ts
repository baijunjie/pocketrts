/**
 * Host changes in the room phase that cross other departures or unruled broken links: the successor leaving together
 * with the host, and broken links reported to a host that leaves before ruling on them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PING_MISSES, PING_MS, PLAY_PING_MISSES, createRoom, joinRoom, type CloseReason, type RoomSession } from '../src/room.js';
import { SignalClient } from '../src/signalClient.js';
import { World, settle, tick } from './harness.js';

let w: World;

beforeEach(() => {
  vi.useFakeTimers();
  w = new World();
});
afterEach(() => {
  vi.useRealTimers();
});

interface Peer {
  node: string;
  s: RoomSession;
  hosts: number[];
  closed: CloseReason[];
}

/** A room of n peers named P0…P(n-1) (member ids 0…n-1), recording host changes and closes. */
async function room(n: number): Promise<Peer[]> {
  const host = await w.create('P0');
  const sessions = [host];
  for (let i = 1; i < n; i++) sessions.push(await w.join(`P${i}`, host.code!));
  await tick();
  return sessions.map((s, i) => {
    const p: Peer = { node: `P${i}`, s, hosts: [], closed: [] };
    s.onHost = id => p.hosts.push(id);
    s.onClosed = r => p.closed.push(r);
    return p;
  });
}

const sever = (x: string, y: string): void => w.sever(x, y);

/**
 * A device vanishes without a goodbye (page closed): its links to every member except the host close at once. The
 * host is about to leave too and never sees it (its own leaving closes that link), so it never rules on it.
 */
function vanish(node: string, peers: Peer[]): void {
  for (const p of peers) if (p.node !== node && p.node !== 'P0') sever(node, p.node);
}

/** The peers still in the room agree on the host and the member list, and the host is one of them. */
function expectAgreement(alive: Peer[], host: number, members: number[]): void {
  for (const p of alive) {
    expect(p.closed).toEqual([]);
    expect(p.s.host).toBe(host);
    expect([...p.s.members.keys()]).toEqual(members);
  }
  expect(alive.filter(p => p.s.self === p.s.host)).toHaveLength(1);
}

const signal = (): SignalClient => new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: w.server.factory('lan') });

describe('the host and its successor leave together (room phase)', () => {
  it('the successor vanishes just before the host says goodbye: the next member takes over and the room stays', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    vanish('P1', [p0, p1, p2, p3, p4]);
    p0.s.leave();
    await tick(2000);
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
    for (const p of [p2, p3, p4]) expect(p.hosts).toEqual([2]);
    // The new host registered the room again
    expect(p2.s.code).not.toBeNull();
  });

  it('the host says goodbye first and the successor vanishes right after: the next member takes over', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    p0.s.leave();
    vanish('P1', [p0, p1, p2, p3, p4]);
    await tick(2000);
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
  });

  it('both say goodbye in the same instant: the next member takes over', async () => {
    const [p0, p1, p2, p3] = await room(4);
    p1.s.leave();
    p0.s.leave();
    await tick(2000);
    expectAgreement([p2, p3], 2, [2, 3]);
  });

  it('some members lose the successor before the host and others after: they still agree', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    sever('P1', 'P3');
    p0.s.leave();
    // The goodbye has arrived everywhere; P1 took over for an instant and vanishes before its first ruling arrives
    await tick(1);
    sever('P1', 'P2');
    sever('P1', 'P4');
    await tick(2000);
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
  });

  it('the host vanishes silently (heartbeat timeout) after the successor vanished: the next member takes over', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    vanish('P1', [p0, p1, p2, p3, p4]);
    w.net.cut('P0');
    await tick(PING_MS * (PING_MISSES + 4));
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
  });

  it('the host and the next two vanish: the fourth member takes over', async () => {
    const [p0, p1, p2, p3, p4, p5] = await room(6);
    vanish('P2', [p0, p1, p2, p3, p4, p5]);
    vanish('P1', [p0, p1, p2, p3, p4, p5]);
    p0.s.leave();
    await tick(2000);
    expectAgreement([p3, p4, p5], 3, [3, 4, 5]);
  });

  it('a member whose only other link is down when the host leaves leaves, and the successor keeps the room', async () => {
    const [p0, p1, p2] = await room(3);
    sever('P2', 'P1');
    p0.s.leave();
    await tick(2000);
    // P2 lost its link to P1 and P0 left: it has no open link left, so it leaves
    expect(p2.closed).toEqual(['link']);
    expect(p2.hosts).toEqual([]);
    expectAgreement([p1], 1, [1]);
  });

  it('the successor is alive and only one member lost its link to it: that member is ruled out, nobody else elects a second host', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    sever('P2', 'P1');
    p0.s.leave();
    await tick(PING_MS * (PING_MISSES + 4));
    expect(p2.closed).toEqual(['link']);
    expect(p2.hosts).toEqual([]);
    expectAgreement([p1, p3, p4], 1, [1, 3, 4]);
  });

  it('a broken link between two remaining members is ruled by the new host: the larger id leaves', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    sever('P3', 'P4');
    vanish('P1', [p0, p1, p2, p3, p4]);
    p0.s.leave();
    await tick(3000);
    expect(p4.closed).toEqual(['link']);
    expectAgreement([p2, p3], 2, [2, 3]);
  });

  it('a joiner handshaking with the old host fails, and a later joiner gets into the new host\'s room', async () => {
    const [p0, p1, p2, p3] = await room(4);
    // The joiner is still handshaking (P3 never answers its handshake) when the host and its successor leave
    w.net.block('J', 'P3');
    const join = settle(joinRoom(w.deps('J'), { code: p0.s.code! }, 'J')).catch(e => e as Error);
    await tick(300);
    vanish('P1', [p0, p1, p2, p3]);
    p0.s.leave();
    expect(await join).toBeInstanceOf(Error);
    await tick(2000);
    expectAgreement([p2, p3], 2, [2, 3]);
    const k = await w.join('K', p2.s.code!);
    await tick(500);
    expect([...k.members.keys()]).toEqual([2, 3, 4]);
    for (const p of [p2, p3]) expect([...p.s.members.keys()]).toEqual([2, 3, 4]);
  });

  it('a partition where two members cannot reach the successor and one can: two rooms, each with one host and consistent members', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    sever('P1', 'P2');
    sever('P1', 'P3');
    p0.s.leave();
    await tick(3000);
    expectAgreement([p1, p4], 1, [1, 4]);
    expectAgreement([p2, p3], 2, [2, 3]);
  });
});

describe('a member waiting on an unreachable successor', () => {
  /**
   * P3's link to P1 breaks and P1 goes silent (its messages are dropped) as the host leaves: P1 takes over but its
   * rulings never arrive, P3 waits on it, and P2 and P4 still reach P1 until their heartbeat timeout.
   */
  async function waiting(timeout = 2000) {
    const peers = await room(5);
    const [p0, , p2, , p4] = peers;
    for (const p of [p2, p4]) p.s.setLinkTimeout(timeout);
    sever('P1', 'P3');
    w.net.cut('P1');
    p0.s.leave();
    await tick(500);
    return peers;
  }

  it('a member that removes the successor later tells the members that asked about it', async () => {
    const [, , p2, p3, p4] = await waiting();
    expect(p3.hosts).toEqual([]);
    // P2 and P4 drop P1 by heartbeat after about 2 s; the answer reaches P3 before it would ask again (at 5 s)
    await tick(2500);
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
  });

  it('a member that already removed the successor answers when asked, also when it is not host', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    // Only P4 may answer P3: P2's messages to it carrying `gone` are dropped
    w.filter('P2', 'P3', t => t.includes('"t":"gone"'));
    sever('P1', 'P3');
    p0.s.leave();
    await tick(1);
    sever('P1', 'P2');
    sever('P1', 'P4');
    await tick(1000);
    for (const p of [p2, p3, p4]) expect(p.s.host).toBe(2);
    expect([...p3.s.members.keys()]).toEqual([2, 3, 4]);
    void p1;
  });

  it('it asks again: an answer lost the first time arrives on the next ask', async () => {
    const [, , p2, p3, p4] = await waiting(30_000);
    // P2 and P4 drop P1 only after 6 s (P1 is cut); until then nobody can answer, and the asks at 0 s and 5 s are not
    // answered. Drop every `gone` to P3 until 9 s so that only the ask at 10 s can be answered
    const until = Date.now() + 8500;
    for (const n of ['P2', 'P4']) w.filter(n, 'P3', t => t.includes('"t":"gone"') && Date.now() < until);
    for (const p of [p2, p4]) p.s.setLinkTimeout(6000);
    await tick(9000);
    expect(p3.hosts).toEqual([]);
    await tick(2000);
    expectAgreement([p2, p3, p4], 2, [2, 3, 4]);
  });

  it('it gives up and leaves with link after about 30 s without an answer', async () => {
    const [p0, p1, p2, p3, p4] = await room(5);
    // P1 takes over and rules P3 out, but its rulings never reach P2 and P4: nobody ever answers P3
    for (const n of ['P2', 'P4']) w.filter('P1', n, t => t.includes('"t":"gone"'));
    sever('P1', 'P3');
    p0.s.leave();
    await tick(25_000);
    expect(p3.closed).toEqual([]);
    expect(p3.hosts).toEqual([]);
    await tick(6000);
    expect(p3.closed).toEqual(['link']);
    void [p1, p2, p4];
  });

  it('entering the match while waiting applies the match rule: the successor becomes host at once', async () => {
    const [, , , p3] = await waiting(60_000);
    p3.s.enterMatch();
    expect(p3.s.host).toBe(1);
    expect(p3.hosts).toEqual([1]);
    await tick(31_000);
    expect(p3.closed).toEqual([]);
  });
});

describe('broken links reported to a host that leaves before ruling', () => {
  it('room phase: the host leaves right after two members lost their link; the new host removes the larger id', async () => {
    const [p0, p1, p2, p3] = await room(4);
    sever('P2', 'P3');
    p0.s.leave();
    await tick(3000);
    expect(p3.closed).toEqual(['link']);
    expectAgreement([p1, p2], 1, [1, 2]);
  });

  it('members go back to the room first and report to the host, which leaves while still in the match: the new host (already back) rules', async () => {
    const [p0, p1, p2, p3] = await room(4);
    for (const p of [p0, p1, p2, p3]) p.s.enterMatch();
    sever('P2', 'P3');
    await tick(200);
    for (const p of [p1, p2, p3]) p.s.backToRoom(signal());
    await tick(1500);
    // The host holds the reports while in the match
    expect(p3.closed).toEqual([]);
    p0.s.leave();
    await tick(3000);
    expect(p3.closed).toEqual(['link']);
    expectAgreement([p1, p2], 1, [1, 2]);
  });

  it('a member reports to the next host before that one noticed the host change: it rules once it takes over', async () => {
    const [p0, p1, p2, p3] = await room(4);
    // P0 goes silent; P2 and P3 drop it by heartbeat long before P1, which keeps P0 as host meanwhile
    p1.s.setLinkTimeout(20_000);
    w.net.cut('P0');
    w.mute('P0', 'P1');
    await tick(PING_MS * (PING_MISSES + 2));
    expect(p1.s.host).toBe(0);
    // P2 and P3 already follow P1 and report their broken link to it
    sever('P2', 'P3');
    await tick(30_000);
    expect(p3.closed).toEqual(['link']);
    expectAgreement([p1, p2], 1, [1, 2]);
  });

  it('the successor itself has a link broken in the match and takes over still in the match: it removes that member when it goes back', async () => {
    const [p0, p1, p2, p3] = await room(4);
    for (const p of [p0, p1, p2, p3]) p.s.enterMatch();
    sever('P1', 'P2');
    await tick(200);
    for (const p of [p2, p3]) p.s.backToRoom(signal());
    await tick(1500);
    p0.s.leave();
    await tick(1500);
    p1.s.backToRoom(signal());
    await tick(3000);
    expect(p2.closed).toEqual(['link']);
    expectAgreement([p1, p3], 1, [1, 3]);
  });

  it('a held report naming a member the new host can no longer reach removes that member, not the reporter', async () => {
    const [p0, p1, p2, p3] = await room(4);
    for (const p of [p0, p1, p2, p3]) p.s.enterMatch();
    sever('P1', 'P2');
    await tick(200);
    for (const p of [p2, p3]) p.s.backToRoom(signal());
    await tick(1500);
    p0.s.leave();
    // P1 stays in the match: P2 gives up waiting on it, and P3 reports its link to P2 closing to P1, which holds it
    await tick(40_000);
    expect(p2.closed).toEqual(['link']);
    p1.s.backToRoom(signal());
    await tick(3000);
    expectAgreement([p1, p3], 1, [1, 3]);
  });

  it('the new host is itself still in the match: it holds the reports and rules when it goes back', async () => {
    const [p0, p1, p2, p3] = await room(4);
    for (const p of [p0, p1, p2, p3]) p.s.enterMatch();
    sever('P2', 'P3');
    await tick(200);
    for (const p of [p2, p3]) p.s.backToRoom(signal());
    await tick(1500);
    p0.s.leave();
    await tick(1500);
    expect(p3.closed).toEqual([]);
    expect(p1.s.host).toBe(1);
    p1.s.backToRoom(signal());
    await tick(3000);
    expect(p3.closed).toEqual(['link']);
    expectAgreement([p1, p2], 1, [1, 2]);
  });
});

describe('the room size limit', () => {
  it('every member reads the max given when hosting, also after a host change, and can set a capacity up to it', async () => {
    const host = await settle(createRoom(w.deps('A'), { name: 'room', hostName: 'A', max: 6 }));
    const b = await w.join('B', host.code!);
    const c = await w.join('C', host.code!);
    await tick();
    for (const s of [host, b, c]) expect(s.max).toBe(6);
    host.setOccupancy(3, host.max);
    host.leave();
    await tick(1500);
    expect(b.host).toBe(b.self);
    expect(b.max).toBe(6);
    expect(() => b.setOccupancy(2, b.max)).not.toThrow();
    expect(() => b.setOccupancy(2, b.max + 1)).toThrow(RangeError);
  });
});

describe('members back in the room before a host still in the match', () => {
  /** Three peers finish a match; P1 and P2 go back to the room, the host P0 stays on its results screen. */
  async function afterMatch() {
    const peers = await room(3);
    for (const p of peers) p.s.enterMatch();
    await tick(500);
    for (const p of peers.slice(1)) p.s.backToRoom(signal());
    return peers;
  }

  it('a host whose page stalls for 7 s before going back keeps the room: its link is judged by the match limit', async () => {
    const [p0, p1, p2] = await afterMatch();
    // Nothing the host sends gets out for 7 s (a frozen page): longer than the room limit, shorter than the match limit
    const until = Date.now() + 7000;
    for (const n of ['P1', 'P2']) w.filter('P0', n, () => Date.now() < until);
    await tick(9000);
    p0.s.backToRoom(signal());
    await tick(3000);
    expectAgreement([p0, p1, p2], 0, [0, 1, 2]);
  });

  it('a host that vanished in the match is still replaced, once the match limit has passed', async () => {
    const [p0, p1, p2] = await afterMatch();
    w.net.cut('P0');
    await tick(PING_MS * (PING_MISSES + 1));
    expect(p1.s.host).toBe(0);
    await tick(PING_MS * (PLAY_PING_MISSES - PING_MISSES + 2));
    expectAgreement([p1, p2], 1, [1, 2]);
    void p0;
  });

  it('once the host says it is back, its link is judged by the room limit again', async () => {
    const [p0, p1, p2] = await afterMatch();
    p0.s.backToRoom(signal());
    await tick(1000);
    w.net.cut('P0');
    await tick(PING_MS * (PING_MISSES + 2));
    expectAgreement([p1, p2], 1, [1, 2]);
    void p0;
  });
});

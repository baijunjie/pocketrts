import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { createLobby, type Lobby } from '../src/lobby.js';
import { connectSeats, type SeatEvent } from '../src/lobbyKit.js';
import { MATCH_LEASE_MS } from '../src/protocol.js';
import { resumeMatch, type RoomSession } from '../src/room.js';
import { World, settle, tick } from './harness.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const isData = (v: unknown): v is number[] => Array.isArray(v) && v.every(Number.isInteger);

async function start(barred = new Set<number>()) {
  const world = new World();
  const a = await world.create('a'), b = await world.join('b', a.code!), c = await world.join('c', a.code!);
  // Two seats and a spectator
  const setup: Lobby<null> = { ...createLobby({ capacity: 2, settings: null, isSettings: (v): v is null => v === null }, [0, 1, 2]), phase: 'playing' };
  function attach(session: RoomSession) {
    const peer = { session, copy: [] as number[], skew: 0, events: [] as SeatEvent[] };
    const seats = connectSeats<number[], number>(channels(session).channel('seats'), setup, {
      initial: [0, 0], isData,
      reduce: (data, member, add) => (add > 0 ? data.map((n, i) => (i === member ? n + add : n)) : null),
      apply: data => { peer.copy = data.map(n => n + peer.skew); },
      checksum: () => peer.copy.reduce((h, n) => h * 31 + n, 7),
    }, { mayReturn: id => !barred.has(id) });
    seats.onEvent = e => void peer.events.push(e);
    return Object.assign(peer, { seats });
  }
  const peers = [a, b, c].map(attach);
  const tickets = await settle(Promise.all([a, b, c].map(s => s.enterResumableMatch())));
  await tick();
  const resume = async (id: number, node: string, skew = 0) => {
    const session = await settle(resumeMatch(world.deps(node), tickets[id]));
    const peer = attach(session);
    peer.skew = skew;
    return peer;
  };
  return { world, setup, peers, resume };
}

it('covers a lost seat and returns it only after the rebuilt game matched', async () => {
  const { peers: [a, b, c], resume } = await start();
  expect(b.seats.request(5)).toBe(true);
  await tick();
  expect([a, b, c].map(p => p.copy)).toEqual([[0, 5], [0, 5], [0, 5]]);
  expect(c.seats.request(5)).toBe(false);
  b.session.leave();
  await tick();
  expect(a.seats.status(1)).toBe('offline');
  a.seats.update((data, away) => data.map((n, i) => (away.includes(i) ? n + 1 : n)));
  await tick();
  expect(c.copy).toEqual([0, 6]);

  const confirm = vi.spyOn(a.session, 'confirmReturn');
  const back = await resume(1, 'b2');
  expect(back.seats.status(1)).toBe('verifying');
  expect(back.seats.request(1)).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  await tick();
  expect(a.events.slice(-2)).toEqual([expect.objectContaining({ type: 'checked', matches: true }), { type: 'returned', member: 1 }]);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(back.seats.canAct).toBe(true);
  expect(back.seats.request(1)).toBe(true);
  await tick();
  expect([a, back, c].map(p => p.copy)).toEqual([[0, 7], [0, 7], [0, 7]]);
});

it('keeps the seat covered on a mismatch or a refusal, until a retry succeeds', async () => {
  const barred = new Set<number>();
  const { peers: [a, b, c], resume } = await start(barred);
  b.session.leave();
  await tick();
  const confirm = vi.spyOn(a.session, 'confirmReturn');
  const back = await resume(1, 'b2', 1);
  // The host refuses even a peer that acts without asking its Kit
  back.session.send(0, { c: 'seats', m: { t: 'req', n: 1, r: 100 } });
  // Deliver the spectator's refusal after the claim was sent but before the host answers.
  const checked = vi.fn((event: SeatEvent) => {
    if (event.type === 'checked') back.session.onMessage(c.session.self, { c: 'seats', m: { t: 'refused', reason: 'denied' } });
  });
  a.seats.onEvent = checked;
  await tick();
  expect(checked).toHaveBeenCalledWith(expect.objectContaining({ type: 'checked', matches: false }));
  expect(back.events).toEqual([{ type: 'refused', reason: 'mismatch' }]);
  expect(a.seats.state).toMatchObject({ away: [1], data: [0, 0] });
  // More broadcasts do not claim the seat again on their own
  a.seats.update(data => data.map(n => n + 1));
  await tick();
  expect(back.events).toHaveLength(1);
  back.skew = 0;
  barred.add(1);
  back.seats.retry();
  await tick();
  expect(back.events.at(-1)).toEqual({ type: 'refused', reason: 'denied' });
  expect(confirm).not.toHaveBeenCalled();
  barred.clear();
  back.seats.retry();
  await tick();
  expect(back.seats.status(1)).toBe('active');
  expect(confirm).toHaveBeenCalledTimes(1);
});

it('lists a member whose links broke as offline on every peer', async () => {
  const { world, peers: [a, , c], resume } = await start();
  world.sever('a', 'b');
  world.sever('b', 'c');
  await tick();
  expect([a, c].map(p => p.seats.status(1))).toEqual(['offline', 'offline']);
  // The link failure closed the old session, so the seat is free
  await tick(MATCH_LEASE_MS);
  await resume(1, 'b2');
  await tick();
  expect([a, c].map(p => p.seats.status(1))).toEqual(['active', 'active']);
});

it('survives the last rulings of a host whose own links fail one after the other', async () => {
  const { world, peers: [a, b, c] } = await start();
  const ruled: SeatEvent[] = [];
  c.seats.onEvent = e => void ruled.push(e);
  // The old host still tells c that b is gone before it loses c as well. Its signaling failed too, so the service never hears that
  [...world.server.sockets.values()][0].kill();
  world.sever('a', 'b');
  await tick(MATCH_LEASE_MS + 2000);
  expect(ruled[0]).toEqual({ type: 'away', member: 1 });
  expect(a.session.members.size).not.toBe(3);
  const host = [b, c].find(p => p.seats.isHost)!;
  expect(host.seats.state!.away).toEqual([0]);
  expect([b, c].map(p => [p.session.members.size, p.seats.status(1), p.seats.status(2)]))
    .toEqual([[2, 'active', 'active'], [2, 'active', 'active']]);
  expect([b.seats.canAct, host.seats.update(() => [1, 1])]).toEqual([true, true]);
  await tick();
  expect([b.copy, c.copy]).toEqual([[1, 1], [1, 1]]);
});

it('checks the host lease when an in-flight player action arrives', async () => {
  const { peers: [a, b] } = await start();
  expect(b.seats.request(42)).toBe(true);
  const authority = vi.spyOn(a.session, 'canAdvance').mockReturnValue(false);
  await tick();
  expect(a.copy).toEqual([0, 0]);
  authority.mockRestore();
  expect(b.seats.request(1)).toBe(true);
  await tick();
  expect(b.copy).toEqual([0, 1]);
});

it('keeps the seat covered if the game revokes eligibility during the check', async () => {
  const barred = new Set<number>();
  const { peers: [a, b], resume } = await start(barred);
  b.session.leave();
  await tick();
  const confirm = vi.spyOn(a.session, 'confirmReturn');
  a.seats.onEvent = e => { if (e.type === 'checked') barred.add(e.member); };
  const back = await resume(1, 'b2');
  await tick();
  expect(confirm).not.toHaveBeenCalled();
  expect(back.events).toEqual([{ type: 'refused', reason: 'denied' }]);
  expect(back.seats.canAct).toBe(false);
  barred.clear();
  a.seats.onEvent = () => {};
  back.seats.retry();
  await tick();
  expect(back.seats.canAct).toBe(true);
});

it('does nothing while the host has no authority', async () => {
  const { peers: [a, b], resume } = await start();
  b.session.leave();
  await tick();
  const authority = vi.spyOn(a.session, 'canAdvance').mockReturnValue(false);
  expect([a.seats.canAct, a.seats.request(1), a.seats.update(() => [1, 1])]).toEqual([false, false, false]);
  const back = await resume(1, 'b2');
  await tick();
  expect(back.events).toEqual([{ type: 'refused', reason: 'unavailable' }]);
  expect(a.seats.state).toMatchObject({ data: [0, 0], away: [1], connected: [1] });
  authority.mockRestore();
  back.seats.retry();
  await tick();
  expect(back.seats.status(1)).toBe('active');
});

it('gives a new host its own seat when the old host failed right after confirming it', async () => {
  const { world, peers: [a, b, c], resume } = await start();
  // The only successor left
  c.session.leave();
  b.session.leave();
  await tick();
  const back = await resume(1, 'b2');
  // The service learns of the return, but the broadcast that ends the check is lost
  world.filter('a', 'b2', text => text.includes('"away":[2]'));
  await tick();
  expect([a, back].map(p => p.seats.status(1))).toEqual(['active', 'verifying']);
  a.session.leave();
  await tick(MATCH_LEASE_MS + 2000);
  expect(back.seats.isHost).toBe(true);
  expect(back.seats.state!.away.sort()).toEqual([0, 2]);
  expect(back.seats.canAct).toBe(true);
});

it('checks a returned member again when a failing host lists it once more', async () => {
  const { world, peers: [a, b, c], resume } = await start();
  c.session.leave();
  await tick();
  const back = await resume(2, 'c2');
  await tick();
  expect(back.seats.status(2)).toBe('active');
  [...world.server.sockets.values()][0].kill();
  world.sever('a', 'c2');
  await tick(MATCH_LEASE_MS + 2000);
  expect(a.session.members.size).not.toBe(3);
  expect(b.events).toContainEqual({ type: 'away', member: 2 });
  expect(b.seats.isHost).toBe(true);
  expect(b.events.at(-1)).toEqual({ type: 'returned', member: 2 });
  expect(back.seats.status(2)).toBe('active');
});

it('keeps covering every absent seat across a host change and lets the old host return', async () => {
  const { peers: [a, b, c], resume } = await start();
  a.seats.update(() => [3, 4]);
  await tick();
  a.session.leave();
  await tick(1000);
  // Nobody has authority during the election
  expect([b, c].map(p => p.seats.update(d => d) || p.seats.canAct)).toEqual([false, false]);
  await tick(MATCH_LEASE_MS + 2000);
  const host = [b, c].find(p => p.seats.isHost)!;
  expect(host.seats.state).toMatchObject({ data: [3, 4], away: [0] });
  const back = await resume(0, 'a2');
  await tick();
  expect(back.seats.isHost).toBe(false);
  expect(back.seats.status(0)).toBe('active');
  expect(host.events.at(-2)).toMatchObject({ type: 'checked', member: 0, matches: true });
});

it('answers a claim for an expired revision with a fresh state, and ignores forged messages', async () => {
  const { peers: [a, b, c], resume } = await start();
  b.session.leave();
  await tick();
  // A member cannot claim an active seat, nor refuse on the host's behalf
  const forged = channels(c.session);
  forged.session.send(0, { c: 'seats', m: { t: 'claim', revision: 1, sum: 0 } });
  const back = await resume(1, 'b2');
  forged.session.send(1, { c: 'seats', m: { t: 'refused', reason: 'denied' } });
  // Many revisions pass before the claim arrives
  for (let i = 0; i < 200; i++) a.seats.update(data => [data[0] + 1, data[1]]);
  await tick(200);
  expect(back.events.filter(e => e.type === 'refused')).toEqual([]);
  expect(back.seats.status(1)).toBe('active');
  expect(a.seats.state!.away).toEqual([]);
});

it('stops with its channel and leaves the session to the game', async () => {
  const { setup, peers: [a, b] } = await start();
  b.seats.dispose();
  a.seats.update(() => [9, 9]);
  await tick();
  expect(b.copy).toEqual([0, 0]);
  expect(b.seats.canAct).toBe(false);
  expect(b.session.members.size).toBe(3);
  expect(() => connectSeats(channels(b.session).channel('x'), { ...setup, phase: 'room' }, {} as never)).toThrow('playing');
});

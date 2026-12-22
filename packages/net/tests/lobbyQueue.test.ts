import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { createLobby, reduceLobby, seatOf, type LobbyRules } from '../src/lobby.js';
import { connectLobby, type LobbyEdit, type LobbyReceipt } from '../src/lobbyKit.js';
import { World, tick } from './harness.js';

const rules: LobbyRules<number> = {
  capacity: 4, settings: 1, isSettings: (v): v is number => Number.isInteger(v),
};
const team = (patch: { color?: number; alliance?: number }): LobbyEdit<number> => (state, self) => {
  const index = seatOf(state, self), seat = state.seats[index];
  return seat?.kind === 'human' ? { type: 'team', index, color: seat.color, alliance: seat.alliance, ...patch } : null;
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

async function room() {
  const w = new World();
  const a = await w.create('A');
  const host = connectLobby(channels(a).channel('room'), rules);
  const b = await w.join('B', a.code!);
  const guest = connectLobby(channels(b).channel('room'), rules);
  await tick();
  const results: LobbyReceipt[] = [];
  guest.onReceipt = result => results.push(result);
  return { w, a, b, host, guest, results };
}

it.each([0, 2])('completes a queued alliance from the confirmed seat after requesting color %i', async color => {
  const { host, guest, results } = await room();
  const first = guest.request(team({ color }));
  const second = guest.request(team({ alliance: 3 }));
  expect(guest.pending).toBe(2);
  guest.request({ type: 'ready', ready: true });
  expect(results[0]).toMatchObject({ status: 'rejected', reason: 'busy' });
  await tick();
  expect(results.slice(1)).toEqual([
    color ? { id: first, status: 'accepted' } : { id: first, status: 'rejected', reason: 'denied' },
    { id: second, status: 'accepted' },
  ]);
  expect(guest.pending).toBe(0);
  expect(guest.state).toEqual(host.state);
  expect(host.state!.seats[1]).toMatchObject({ color: color || 1, alliance: 3, ready: false });
});

it('waits through unrelated state, rejects stale readiness and never accepts deferred ready', async () => {
  const { host, guest, results } = await room();
  guest.request({ type: 'ready', ready: true });
  guest.request((() => ({ type: 'ready', ready: true })) as unknown as LobbyEdit<number>);
  guest.request(team({ alliance: 3 }));
  host.request({ type: 'settings', settings: 7 });
  await tick(1);
  expect(guest.pending).toBe(3);
  await tick();
  expect(results.map(r => r.status)).toEqual(['rejected', 'rejected', 'accepted']);
  expect(host.state!.seats[1]).toMatchObject({ alliance: 3, ready: false });
  guest.request({ type: 'ready', ready: true });
  await tick();
  expect(host.state!.seats[1]).toMatchObject({ ready: true });
});

it('cancels old edits and blocks new requests until the elected host supplies a valid roster', async () => {
  const { w, a, b, guest } = await room();
  const c = await w.join('C', a.code!);
  const peer = connectLobby(channels(c).channel('room'), rules);
  await tick();
  const results: LobbyReceipt[] = [];
  peer.onReceipt = result => results.push(result);
  w.mute('C', 'A');
  peer.request({ type: 'ready', ready: true });
  peer.request(team({ alliance: 3 }));
  const send = vi.spyOn(c, 'send');
  a.leave();
  await tick(1);
  expect(peer.awaitingHost).toBe(true);
  expect(peer.canEdit).toBe(false);
  expect(peer.pending).toBe(0);
  peer.request(team({ color: 3 }));
  b.send(c.self, { c: 'room', m: { t: 'state', s: {} } });
  await tick();
  expect(results.map(r => r.status === 'rejected' && r.reason)).toEqual(['host-changed', 'host-changed', 'syncing']);
  expect(peer.canEdit).toBe(true);
  expect(send.mock.calls.some(([, msg]) => (msg as { m: { t: string } }).m.t === 'req')).toBe(false);
  expect(guest.state!.seats[2]).toMatchObject({ ready: false, alliance: 2 });
  peer.request(team({ color: 3 }));
  await tick();
  expect(guest.state!.seats[2]).toMatchObject({ color: 3 });
});

it('separates opting out from overflow and excludes departing peers during reconciliation and migration', async () => {
  const policy = { ...rules, capacity: 2, allowSpectate: false };
  const state = createLobby(policy, [0, 1, 2]);
  expect(state.spectators).toEqual([2]);
  expect(reduceLobby(state, 0, 1, { type: 'spectate' }, policy)).toBeNull();
  const w = new World(), a = await w.create('A');
  const excluded = new Set<number>();
  const attach = (s: typeof a) => connectLobby(channels(s).channel('room'), policy, { eligible: id => !excluded.has(id) });
  const host = attach(a);
  const b = await w.join('B', a.code!), guest = attach(b);
  const c = await w.join('C', a.code!), peer = attach(c);
  await tick();
  expect(host.state!.spectators).toEqual([c.self]);
  guest.request({ type: 'spectate' });
  peer.request({ type: 'team', index: 1, color: 1, alliance: 3 });
  await tick();
  expect(host.state!.seats[1]).toMatchObject({ member: 1, alliance: 1 });
  excluded.add(c.self);
  host.resync();
  await tick();
  expect(host.state!.spectators).toEqual([]);
  a.leave();
  await tick();
  expect(guest.state!.seats[0].kind).toBe('open');
  c.send(b.self, { c: 'room', m: { t: 'req', n: 99,
    r: { type: 'seat', index: 0, host: b.self, revision: guest.state!.revision } } });
  await tick();
  expect(guest.state!.seats[0].kind).toBe('open');
});

it('keeps local results until each player returns, then opens the first turn channel again', async () => {
  const w = new World(), a = await w.create('A');
  const first = vi.fn();
  const attach = (s: typeof a) => {
    const mux = channels(s);
    let turns: ReturnType<typeof mux.channel>;
    const enter = vi.fn(() => {
      turns = mux.channel('turns');
      turns.onMessage = first;
      if (s === a) turns.send('all', 'first');
    });
    const lobby = connectLobby(mux.channel('room'), rules, { match: { return: 'individual', enter } });
    const back = () => {
      turns.close();
      expect(lobby.backToRoom(w.deps('new').signal)).toBe(true);
    };
    return { lobby, enter, back };
  };
  const host = attach(a);
  const b = await w.join('B', a.code!), peer = attach(b);
  await tick();
  const start = async () => {
    peer.lobby.request({ type: 'ready', ready: true });
    await tick();
    host.lobby.request({ type: 'start' });
    await tick();
  };
  await start();
  const setup = peer.lobby.started;
  host.lobby.request({ type: 'finish' });
  host.back();
  await tick();
  expect(peer.lobby.state?.phase).toBe('room');
  expect(peer.lobby.canEdit).toBe(false);
  expect(peer.lobby.started).toBe(setup);
  peer.lobby.request({ type: 'ready', ready: true });
  await tick();
  expect(host.lobby.state!.seats[1]).toMatchObject({ ready: false });
  peer.back();
  expect(peer.lobby.started).toBeNull();
  expect(peer.lobby.canEdit).toBe(true);
  await start();
  expect(peer.enter).toHaveBeenCalledTimes(2);
  expect(first).toHaveBeenCalledTimes(2);
});

it('finishes and clears readiness once when an early returner takes over the match', async () => {
  const w = new World(), a = await w.create('A');
  const attach = (s: typeof a) => connectLobby(channels(s).channel('room'), rules,
    { match: { return: 'individual', enter: vi.fn() } });
  const host = attach(a);
  const b = await w.join('B', a.code!), peer = attach(b);
  const c = await w.join('C', a.code!), last = attach(c);
  await tick();
  peer.request({ type: 'ready', ready: true });
  last.request({ type: 'ready', ready: true });
  await tick();
  host.request({ type: 'start' });
  await tick();
  peer.backToRoom(w.deps('new').signal);
  await tick();
  expect(peer.waitingForRoom).toBe(true);
  expect(peer.started).toBeNull();
  expect(peer.canEdit).toBe(false);
  a.leave();
  await tick();
  expect(peer.waitingForRoom).toBe(false);
  expect(peer.canEdit).toBe(true);
  expect(last.started?.seats[2]).toMatchObject({ ready: true });
  expect(peer.state!.seats[2]).toMatchObject({ ready: false });
  last.backToRoom(w.deps('last').signal);
  last.request({ type: 'ready', ready: true });
  await tick();
  peer.resync();
  expect(peer.state!.seats[2]).toMatchObject({ ready: true });
});

it('rejects forged and malformed receipts and settles outstanding edits on disposal', async () => {
  const { w, a, b, guest, results } = await room();
  const c = await w.join('C', a.code!);
  await tick();
  w.mute('B', 'A');
  const id = guest.request(team({ alliance: 3 }));
  c.send(b.self, { c: 'room', m: { t: 'ack', n: 1 } });
  a.send(b.self, { c: 'room', m: { t: 'state', s: {}, a: [[b.self, 1]] } });
  await tick();
  expect(guest.pending).toBe(1);
  expect(results).toEqual([]);
  guest.dispose();
  expect(results).toEqual([{ status: 'rejected', reason: 'closed', id }]);
  expect(guest.pending).toBe(0);
});

it('does not strand a queue on an oversized request', async () => {
  const { guest, host } = await room();
  expect(() => guest.request({ type: 'ai', profile: 'x'.repeat(65536), index: 3 })).toThrow(RangeError);
  expect(guest.pending).toBe(0);
  guest.request(team({ alliance: 3 }));
  await tick();
  expect(host.state!.seats[1]).toMatchObject({ alliance: 3 });
});

it('rejects an excluded sender before reconciliation and waits for removal before starting', async () => {
  const w = new World(), a = await w.create('A');
  const excluded = new Set<number>();
  const host = connectLobby(channels(a).channel('room'), rules, { eligible: id => !excluded.has(id) });
  const b = await w.join('B', a.code!);
  const guest = connectLobby(channels(b).channel('room'), rules);
  await tick();
  const denied = vi.fn();
  guest.onReceipt = denied;
  guest.request(team({ alliance: 3 }));
  excluded.add(b.self);
  await tick();
  expect(denied).toHaveBeenCalledWith({ id: 1, status: 'rejected', reason: 'denied' });
  expect(host.state!.seats[1]).toMatchObject({ alliance: 1 });
  host.resync();
  expect(host.state!.seats[1].kind).toBe('open');
  host.request({ type: 'start' });
  expect(host.state!.phase).toBe('room');
  b.leave();
  await tick();
  host.request({ type: 'start' });
  expect(host.state!.phase).toBe('playing');
});

it('rejects obsolete builders without blocking later edits and cancels work on session close', async () => {
  const { b, guest, results } = await room();
  guest.request(team({ color: 2 }));
  guest.request(() => null);
  guest.request(() => { throw new Error('seat unavailable'); });
  guest.request(team({ alliance: 3 }));
  await tick();
  expect(results.map(r => r.status === 'accepted' ? r.status : r.reason)).toEqual(['accepted', 'invalid', 'invalid', 'accepted']);
  expect(guest.state!.seats[1]).toMatchObject({ color: 2, alliance: 3 });
  guest.request(team({ color: 1 }));
  guest.request(team({ alliance: 1 }));
  b.leave();
  expect(guest.pending).toBe(0);
  expect(results.slice(-2)).toEqual([5, 6].map(id => ({ id, status: 'rejected', reason: 'closed' })));
});

it('waits for an unseated spectator to leave results before opening the next match', async () => {
  const w = new World(), a = await w.create('A');
  const attach = (s: typeof a) => connectLobby(channels(s).channel('room'), { ...rules, capacity: 1 },
    { match: { return: 'individual', enter: vi.fn() } });
  const host = attach(a);
  const b = await w.join('B', a.code!), spectator = attach(b);
  await tick();
  host.request({ type: 'start' });
  await tick();
  const first = spectator.started;
  expect(first!.spectators).toEqual([1]);
  host.backToRoom(w.deps('new').signal);
  await tick();
  host.request({ type: 'start' });
  expect(host.state!.phase).toBe('room');
  expect(spectator.started).toBe(first);
  spectator.backToRoom(w.deps('watch').signal);
  await tick();
  host.request({ type: 'start' });
  await tick();
  expect(spectator.started!.revision).toBeGreaterThan(first!.revision);
});

it.each(['results', 'room'])('keeps the local match and signal when the host cannot enter %s', async blocked => {
  const w = new World(), a = await w.create('A');
  let deny = false;
  const lobby = connectLobby(channels(a).channel('room'), {
    ...rules, validate: s => !deny || s.phase !== blocked,
  }, { match: { return: 'individual', enter: vi.fn() } });
  const back = vi.spyOn(a, 'backToRoom');
  lobby.request({ type: 'start' });
  const signal = w.deps('new').signal;
  deny = true;
  expect(lobby.backToRoom(signal)).toBe(false);
  expect(back).not.toHaveBeenCalled();
  expect(lobby.started?.phase).toBe('playing');
  expect(lobby.waitingForRoom).toBe(false);
  deny = false;
  expect(lobby.backToRoom(signal)).toBe(true);
  expect(back).toHaveBeenCalledExactlyOnceWith(signal);
  expect(lobby.state?.phase).toBe('room');
});

it('requires the spectator to acknowledge the new host even if the host changed during results', async () => {
  const w = new World(), a = await w.create('A');
  const attach = (s: typeof a) => connectLobby(channels(s).channel('room'), { ...rules, capacity: 2 },
    { match: { return: 'individual', enter: vi.fn() } });
  const host = attach(a);
  const b = await w.join('B', a.code!), next = attach(b);
  const c = await w.join('C', a.code!), spectator = attach(c);
  await tick();
  next.request({ type: 'ready', ready: true });
  await tick();
  host.request({ type: 'start' });
  await tick();
  next.backToRoom(w.deps('new').signal);
  host.backToRoom(w.deps('old').signal);
  await tick();
  a.leave();
  await tick();
  expect(next.waitingForSpectators).toBe(true);
  next.request({ type: 'start' });
  expect(next.state!.phase).toBe('room');
  spectator.backToRoom(w.deps('watch').signal);
  await tick();
  expect(next.waitingForSpectators).toBe(false);
  next.request({ type: 'start' });
  await tick();
  expect(spectator.started).toEqual(next.started);
});

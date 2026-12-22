import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resumeMatch, type RoomSession } from '../src/room.js';
import { MATCH_LEASE_MS } from '../src/protocol.js';
import { World, settle, tick } from './harness.js';

let w: World;
beforeEach(() => { vi.useFakeTimers(); w = new World(); });
afterEach(() => { vi.useRealTimers(); });

async function setup(three = false) {
  const a = await w.create('a');
  const b = await w.join('b', a.code!);
  const peers = [a, b];
  if (three) peers.push(await w.join('c', a.code!));
  const code = a.code!;
  const tickets = await settle(Promise.all(peers.map(p => p.enterResumableMatch())));
  return { a, b, c: peers[2], tickets, code };
}

it('withdraws the code, refuses forged or occupied seats and rebuilds every link under the original id', async () => {
  const { a, b, c, tickets, code } = await setup(true);
  await expect(w.join('other', code)).rejects.toMatchObject({ reason: 'no-room' });
  const ticket = tickets[1];
  await expect(settle(resumeMatch(w.deps('bad'), { ...ticket, self: 2 }))).rejects.toMatchObject({ reason: 'expired' });
  await expect(settle(resumeMatch(w.deps('duplicate'), ticket))).rejects.toMatchObject({ reason: 'duplicate' });
  b.leave();
  await tick();
  const r = await settle(resumeMatch(w.deps('new'), JSON.parse(JSON.stringify(ticket))));
  expect(r.self).toBe(1);
  for (const p of [a, c, r]) expect([...p.members.keys()]).toEqual([0, 1, 2]);
  expect(c.members.get(1)?.name).toBe('b');
  const seen: number[] = [];
  a.onMessage = c.onMessage = from => seen.push(from);
  r.send('all', 42);
  await tick();
  expect(seen).toEqual([1, 1]);
  a.confirmReturn(1);
  await tick();
  a.leave();
  await tick(MATCH_LEASE_MS + 1500);
  expect(r.host).toBe(c.host);
  expect([1, 2]).toContain(r.host);
  expect(r.canAdvance() && c.canAdvance()).toBe(true);
});

it('keeps only the leased host on a two-peer partition and lets the other reconnect', async () => {
  const { a, b, tickets } = await setup();
  const host = vi.fn(), closed = vi.fn();
  b.onHost = host;
  b.onClosed = closed;
  w.sever('a', 'b');
  expect(b.canAdvance()).toBe(false);
  await tick(MATCH_LEASE_MS * 2);
  expect(host).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledWith('link');
  expect(a.canAdvance()).toBe(true);
  const r = await settle(resumeMatch(w.deps('b2'), tickets[1]));
  expect(r.host).toBe(0);
});

it('elects after expiry, accepts the old host as a member and expires after everyone leaves', async () => {
  const { a, b, tickets } = await setup();
  a.leave();
  await tick(1000);
  expect(b.canAdvance()).toBe(false);
  expect(b.host).toBe(0);
  await tick(MATCH_LEASE_MS);
  expect(b.host).toBe(1);
  expect(b.canAdvance()).toBe(true);
  const r = await settle(resumeMatch(w.deps('a2'), tickets[0]));
  expect([r.self, r.host]).toEqual([0, 1]);
  r.leave();
  b.leave();
  await tick();
  await expect(settle(resumeMatch(w.deps('expired'), tickets[0]))).rejects.toMatchObject({ reason: 'expired' });
});

it('cancels a blocked handshake and releases the reservation for a retry', async () => {
  const { b, tickets } = await setup();
  b.leave();
  await tick();
  w.net.block('retry', 'a');
  const abort = new AbortController();
  const pending = resumeMatch(w.deps('retry'), tickets[1], abort.signal);
  await tick();
  abort.abort();
  await expect(pending).rejects.toMatchObject({ reason: 'cancelled' });
  await tick();
  const r: RoomSession = await settle(resumeMatch(w.deps('fresh'), tickets[1]));
  expect(r.self).toBe(1);
});

it('replaces an unconfirmed peer on the entire mesh even if its goodbye was lost', async () => {
  const { a, b, c, tickets } = await setup(true);
  b.leave();
  await tick();
  const first = await settle(resumeMatch(w.deps('retry'), tickets[1]));
  w.sever('retry', 'a');
  await tick();
  expect(first.canAdvance()).toBe(false);
  const second = await settle(resumeMatch(w.deps('again'), tickets[1]));
  const received = vi.fn();
  c.onMessage = received;
  second.send('all', 'second');
  await tick();
  expect(received).toHaveBeenCalledWith(1, 'second');
  a.confirmReturn(1);
});

it('fails closed on backToRoom during arbitration and reports an unknown game permanently', async () => {
  const { b, tickets } = await setup();
  w.sever('a', 'b');
  const closed = vi.fn();
  b.onClosed = closed;
  b.backToRoom(w.deps('lobby').signal);
  expect(closed).toHaveBeenCalledWith('link');
  w.server.registered = false;
  await expect(settle(resumeMatch(w.deps('other'), tickets[1]))).rejects.toMatchObject({ reason: 'game' });
});

it('stops a disconnected host even if its wall clock moved backwards', async () => {
  const { a } = await setup();
  const signal = [...w.server.sockets.values()][0];
  signal.send = () => {};
  vi.setSystemTime(Date.now() - 60_000);
  await tick(MATCH_LEASE_MS);
  expect(a.canAdvance()).toBe(false);
});

it('does not strand an unconfirmed seat when the peer with its stale link becomes host', async () => {
  const { a, b, c, tickets } = await setup(true);
  b.leave();
  await tick();
  await settle(resumeMatch(w.deps('retry'), tickets[1]));
  w.sever('retry', 'a');
  await tick();
  a.leave();
  await tick(MATCH_LEASE_MS + 1500);
  expect(c.host).toBe(c.self);
  const r = await settle(resumeMatch(w.deps('again'), tickets[1]));
  expect(r.host).toBe(c.self);
  expect([...r.members.keys()]).toEqual([1, 2]);
});

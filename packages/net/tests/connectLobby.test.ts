import { afterEach, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { applyControl, ChatGate, createLobby, isLobby, matchHooks, reconcileLobby, reduceLobby,
  type LobbyRules, type Lobby, type MatchControl } from '../src/lobby.js';
import { connectLobby } from '../src/lobbyKit.js';
import { resumeMatch } from '../src/room.js';
import type { ResumeTicket } from '../src/protocol.js';
import { World, tick, settle } from './harness.js';

type Division = { branch: 'armor' | 'air' };
const rules: LobbyRules<number, Division> = {
  capacity: 5, settings: 2,
  isSettings: (v): v is number => v === 2 || v === 4 || v === 5,
  seatData: {
    initial: () => ({ branch: 'armor' }),
    valid: (d): d is Division => !!d && typeof d === 'object' && 'branch' in d && (d.branch === 'armor' || d.branch === 'air'),
  },
  fitSettings: (size, count) => count > size ? (count <= 4 ? 4 : 5) : size,
  validate: state => state.seats.filter(s => 'color' in s).length <= state.settings,
  invalidate: (a, b, reason) => a.settings !== b.settings || reason === 'ai' ? 'all' : 'changed',
};
afterEach(() => { vi.useRealTimers(); });

it('keeps one typed roster, clears just changed seats until the map grows, and checks every identity', () => {
  let s = createLobby(rules, [0, 4]);
  const ready = () => reduceLobby(s, 0, 4, { type: 'ready', ready: true, host: 0, revision: s.revision }, rules)!;
  s = ready();
  s = reconcileLobby(s, [4, 9], rules);
  expect(s.seats[1]).toMatchObject({ member: 4, ready: true });
  s = reconcileLobby(s, [4, 9, 0], rules);
  expect(s.settings).toBe(4);
  expect(s.seats[1]).toMatchObject({ ready: false });
  expect(reduceLobby(s, 9, 4, { type: 'data', index: 2, data: { branch: 'air' } }, rules)).toBeNull();
  s = reduceLobby(s, 9, 4, { type: 'data', index: 1, data: { branch: 'air' } }, rules)!;
  s = ready();
  s = reduceLobby(s, 9, 4, { type: 'seat', index: 3 }, rules)!;
  expect(s.seats[3]).toMatchObject({ member: 4, data: { branch: 'air' }, ready: false });
  expect(reduceLobby(s, 9, 9, { type: 'settings', settings: 2 }, rules)).toBeNull();
  expect(isLobby(s, rules)).toBe(true);
  for (const member of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const bad = structuredClone(s);
    Object.assign(bad.seats[3], { member });
    expect(isLobby(bad, rules)).toBe(false);
  }
  for (const kind of ['open', 'closed', 'ai']) {
    const bad = structuredClone(s);
    Object.assign(bad.seats[1], { kind, member: 0 });
    expect(isLobby(bad, rules)).toBe(false);
  }
  Object.assign(s.seats[0], { data: { branch: 'forged' } });
  expect(isLobby(s, rules)).toBe(false);
});

it('binds every edit to sender, authority and revision and starts and returns exactly once across migration', async () => {
  vi.useFakeTimers();
  const world = new World();
  const a = await world.create('A');
  const enterA = vi.fn(), enterB = vi.fn();
  const host = connectLobby(channels(a).channel('lobby'), rules,
    { match: { enter: enterA, signal: () => world.deps('A').signal } });
  const b = await world.join('B', a.code!);
  const ch = channels(b).channel('lobby');
  const signal = vi.fn(() => world.deps('B').signal);
  const peer = connectLobby(ch, rules, { match: { enter: enterB, signal } });
  await tick();
  peer.request({ type: 'data', index: 1, data: { branch: 'air' } });
  host.request({ type: 'close', index: 4 });
  await tick();
  expect(peer.state!.seats[1]).toMatchObject({ data: { branch: 'armor' } });
  peer.request({ type: 'ai', index: 2, profile: 'fast' });
  peer.request({ type: 'data', index: 0, data: { branch: 'air' } });
  await tick();
  expect(host.state!.seats[0]).toMatchObject({ data: { branch: 'armor' } });
  expect(host.state!.seats[2].kind).toBe('open');
  peer.request({ type: 'ready', ready: true });
  await tick();
  host.request({ type: 'start' });
  expect(enterA).toHaveBeenCalledOnce();
  await tick();
  const setup: Lobby<number, Division> = enterB.mock.calls[0][0];
  expect(setup).toEqual(host.state);
  peer.resync();
  await tick();
  a.leave();
  await tick();
  expect(peer.isHost).toBe(true);
  expect(enterB).toHaveBeenCalledOnce();
  expect(peer.state!.seats[0]).toMatchObject({ member: 0 });
  peer.request({ type: 'finish' });
  peer.request({ type: 'back' });
  await tick();
  expect(signal).toHaveBeenCalledOnce();
  expect(peer.state!.seats[0].kind).toBe('open');
  expect(peer.state!.seats[1]).toMatchObject({ ready: false });
  expect(setup.seats[1]).toMatchObject({ ready: true });
  peer.dispose();
  expect(ch.closed).toBe(true);
});

it('maps occupied positions across gaps for orders, takeover, verified return and pause', () => {
  const s = createLobby(rules, [0, 3]);
  const moved = reduceLobby(s, 0, 3, { type: 'seat', index: 4 }, rules)!;
  const withAI = reduceLobby(moved, 0, 0, { type: 'ai', index: 2, profile: 'guard' }, rules)!;
  const ready = reduceLobby(withAI, 0, 3, { type: 'ready', ready: true, host: 0, revision: withAI.revision }, rules)!;
  const playing = reduceLobby(ready, 0, 0, { type: 'start' }, rules)!;
  const confirm = vi.fn(), delegate = vi.fn();
  const hooks = matchHooks(playing, e => JSON.stringify(e), data => data === 'drive' ? 2 : null, confirm, 'occupied');
  expect(hooks.authorize(3, 'drive')).toBe(true);
  expect(hooks.authorize(0, 'drive')).toBe(false);
  const control: MatchControl = { paused: false, delegated: [] };
  const apply = (data: string) => applyControl(control, JSON.parse(data), delegate);
  apply(hooks.dropCommands(3)[0]);
  apply(hooks.dropCommands(3)[0]);
  apply(hooks.pause(0, 0, true)!);
  expect(control).toEqual({ paused: true, delegated: [2] });
  expect(confirm).not.toHaveBeenCalled();
  apply(hooks.returnCommands(3)[0]);
  hooks.returned(3);
  expect(confirm).toHaveBeenCalledWith(3);
  expect(delegate.mock.calls).toEqual([[2, true], [2, false]]);
});

it('deduplicates ordered chat per sender even after the rate window rolls over', () => {
  const gate = new ChatGate(1, 1000, 40);
  expect(gate.accept(0, 'go', 1, 0)).toBe(true);
  expect(gate.accept(0, 'go', 2, 1)).toBe(false);
  expect(gate.accept(0, 'go', 1002, 0)).toBe(false);
  expect(gate.accept(0, 'go', 1002, 2)).toBe(true);
  expect(gate.accept(1, 'go', 1002, 0)).toBe(true);
});

it('validates ready and phase changes just like broadcasts and retains the original request union', () => {
  const compatible: 'data' extends import('../src/lobby.js').LobbyRequest<number>['type'] ? false : true = true;
  expect(compatible).toBe(true);
  const restricted = { ...rules, validate: (s: Lobby<number, Division>) =>
    s.phase === 'room' && !s.seats.some(seat => seat.kind === 'human' && seat.ready) };
  const s = createLobby(restricted, [0]);
  expect(reduceLobby(s, 0, 0, { type: 'ready', ready: true, host: 0, revision: s.revision }, restricted)).toBeNull();
  expect(reduceLobby(s, 0, 0, { type: 'start' }, restricted)).toBeNull();
});

it('never delivers stale changes after synchronous transitions', async () => {
  vi.useFakeTimers();
  const world = new World();
  const session = await world.create('host');
  const lobby = connectLobby(channels(session).channel('room'), rules, { match: {
    enter() { lobby.request({ type: 'finish' }); },
    signal: () => world.deps('host').signal,
  } });
  const seen: string[] = [];
  lobby.onChange = s => seen.push(s.phase);
  lobby.request({ type: 'start' });
  expect(seen).toEqual(['results']);
  lobby.dispose();
  lobby.resync();
  expect(seen).toEqual(['results']);
});

it('opens match channels before tickets arrive and does not restart a recovered session', async () => {
  vi.useFakeTimers();
  const world = new World();
  const a = await world.create('A');
  const tickets: Promise<ResumeTicket>[] = [];
  const received = vi.fn();
  const attach = (session: typeof a, resume?: Lobby<number, Division>) =>
    connectLobby(channels(session).channel('lobby'), rules, { resume, match: {
      resumable: true,
      enter(_, ticket) {
        tickets.push(ticket!);
        const turns = channels(session).channel('turns');
        turns.onMessage = received;
        if (session.self === 0) turns.send('all', 'first');
      },
      signal: () => world.deps('room').signal,
    } });
  const host = attach(a);
  const b = await world.join('B', a.code!);
  const peer = attach(b);
  await tick();
  peer.request({ type: 'ready', ready: true });
  await tick();
  host.request({ type: 'start' });
  expect(tickets).toHaveLength(1);
  await tick();
  expect(received).toHaveBeenCalledWith(0, 'first');
  const [, ticket] = await settle(Promise.all(tickets));
  const setup = peer.state!;
  b.leave();
  await tick();
  const returning = await settle(resumeMatch(world.deps('return'), ticket));
  const fresh = attach(returning, setup);
  await tick();
  expect(fresh.state).toEqual(setup);
  expect(tickets).toHaveLength(2);
});

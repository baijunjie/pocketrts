import { expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { applyControl, ChatGate, createLobby, lobbyStore, matchHooks, reconcileLobby, reduceLobby,
  seatOf, startBlocker, type LobbyRules, type LobbyRequest, type MatchControl } from '../src/lobby.js';
import { World, tick } from './harness.js';

const rules: LobbyRules<number> = {
  capacity: 3, settings: 11, isSettings: (s): s is number => Number.isInteger(s),
  isProfile: p => p === 'easy',
  canStart: s => new Set(s.seats.flatMap(t => 'alliance' in t ? [t.alliance] : [])).size > 1,
};

it('enforces ownership, color uniqueness, readiness and injected start rules', () => {
  let s = createLobby(rules, [0, 2]);
  const request = (from: number, r: LobbyRequest<number>) => reduceLobby(s, 0, from, r, rules);
  expect(request(2, { type: 'ai', index: 2, profile: 'easy' })).toBeNull();
  expect(request(0, { type: 'ai', index: 2, profile: 'bad' })).toBeNull();
  expect(request(2, { type: 'team', index: 0, alliance: 2, color: 2 })).toBeNull();
  expect(request(2, { type: 'team', index: 1, alliance: 0, color: 0 })).toBeNull();
  expect(request(0, { type: 'settings', settings: NaN })).toBeNull();
  s = request(2, { type: 'team', index: 1, alliance: 0, color: 1 })!;
  s = request(2, { type: 'ready', ready: true, host: 0, revision: s.revision })!;
  expect(startBlocker(s, 0, rules)).toBe('game-rules');
  expect(request(2, { type: 'team', index: 1, alliance: 0, color: 1 })).toBeNull();
  s = request(0, { type: 'ai', index: 2, profile: 'easy' })!;
  expect(startBlocker(s, 0, rules)).toBe('not-ready');
  s = request(2, { type: 'ready', ready: true, host: 0, revision: s.revision })!;
  expect(request(2, { type: 'start' })).toBeNull();
  s = request(0, { type: 'settings', settings: 9 })!;
  expect(request(0, { type: 'start' })).toBeNull();
  s = request(2, { type: 'spectate' })!;
  s = request(0, { type: 'start' })!;
  expect(request(2, { type: 'seat', index: 1 })).toBeNull();
  expect(request(2, { type: 'finish' })).toBeNull();
  s = request(0, { type: 'finish' })!;
  expect(request(0, { type: 'back' })?.phase).toBe('room');
});

it('keeps the roster through recovery, only delegates on ordered events and confirms separately', () => {
  const setup = createLobby({ ...rules, capacity: 2 }, [4, 8, 12]);
  setup.phase = 'playing';
  const confirm = vi.fn(), delegate = vi.fn();
  const hooks = matchHooks(reconcileLobby(setup, [4, 12]), e => JSON.stringify(e), d => d === 'move' ? 1 : null, confirm);
  expect(hooks.authorize(8, 'move')).toBe(true);
  expect(hooks.authorize(12, 'move')).toBe(false);
  expect(hooks.dropCommands(12)).toEqual([]);
  expect(hooks.pause(8, 4, true)).toBeNull();
  const state: MatchControl = { paused: false, delegated: [] };
  applyControl(state, JSON.parse(hooks.pause(4, 4, true)!), delegate);
  expect(state.paused).toBe(true);
  const [drop] = hooks.dropCommands(8);
  expect(hooks.authorize(8, drop)).toBe(false);
  applyControl(state, JSON.parse(drop), delegate);
  const restored = structuredClone(state);
  applyControl(restored, JSON.parse(drop), delegate);
  const [back] = hooks.returnCommands(8);
  expect(confirm).not.toHaveBeenCalled();
  applyControl(restored, JSON.parse(back), delegate);
  expect(delegate.mock.calls).toEqual([[1, true], [1, false]]);
  hooks.returned(8);
  expect(confirm).toHaveBeenCalledWith(8);
  applyControl(restored, JSON.parse(hooks.pause(4, 4, false)!), delegate);
  expect(restored).toEqual({ paused: false, delegated: [] });
});

it('uses channel membership and the elected host after migration', async () => {
  vi.useFakeTimers();
  try {
    const w = new World();
    const a = await w.create('A');
    const store = lobbyStore(channels(a).channel('seats'), rules);
    const b = await w.join('B', a.code!);
    const peer = lobbyStore(channels(b).channel('seats'), rules);
    await tick();
    expect(seatOf(store.state!, b.self)).toBe(1);
    peer.request({ type: 'settings', settings: 12 });
    await tick();
    expect(peer.state?.settings).toBe(11);
    peer.request({ type: 'ready', ready: true, host: b.host, revision: peer.state!.revision });
    store.request({ type: 'settings', settings: 13 });
    await tick();
    expect(startBlocker(store.state!, a.self, rules)).toBe('not-ready');
    peer.request({ type: 'ready', ready: true, host: b.host, revision: peer.state!.revision });
    await tick();
    expect(startBlocker(store.state!, a.self, rules)).toBeNull();
    a.leave();
    await tick();
    expect(peer.isHost).toBe(true);
    expect(seatOf(peer.state!, a.self)).toBe(-1);
    peer.request({ type: 'settings', settings: 12 });
    expect(peer.state?.settings).toBe(12);
  } finally { vi.useRealTimers(); }
});

it('limits and mutes senders independently', () => {
  const chat = new ChatGate(1, 100, 5);
  expect(chat.accept(1, 'hello', 0)).toBe(true);
  expect(chat.accept(1, 'hello', 99)).toBe(false);
  expect(chat.accept(2, 'hello', 99)).toBe(true);
  chat.mute(1, true);
  expect(chat.accept(1, 'hello', 100)).toBe(false);
  chat.mute(1, false);
  expect(chat.accept(1, 'hello', 100)).toBe(true);
});

it('rejects a replayed ready request if the next host missed the final settings broadcast', async () => {
  vi.useFakeTimers();
  try {
    const w = new World();
    const a = await w.create('A'), sa = lobbyStore(channels(a).channel('seats'), rules);
    const b = await w.join('B', a.code!), sb = lobbyStore(channels(b).channel('seats'), rules);
    const c = await w.join('C', a.code!), sc = lobbyStore(channels(c).channel('seats'), rules);
    await tick();
    w.filter('A', 'B', text => text.includes('settings'));
    sa.request({ type: 'settings', settings: 22 });
    await tick();
    expect(sb.state!.settings).toBe(11);
    expect(sc.state!.settings).toBe(22);
    const revision = sc.state!.revision;
    w.filter('C', 'A', text => text.includes('ready'));
    sc.request({ type: 'ready', ready: true, host: c.host, revision });
    a.leave();
    await tick(500);
    expect(sb.isHost).toBe(true);
    expect(sb.state!.revision).toBe(revision);
    expect(startBlocker(sb.state!, b.self, rules)).toBe('not-ready');
    sc.request({ type: 'ready', ready: true, host: c.host, revision: sc.state!.revision });
    await tick();
    expect(startBlocker(sb.state!, b.self, rules)).toBeNull();
  } finally { vi.useRealTimers(); }
});

it('restarts the returning sender’s chat sequence without lifting any rate limits or mutes', () => {
  const chat = new ChatGate(1, 100, 20);
  for (const id of [1, 2]) expect(chat.accept(id, 'before', 0, 5)).toBe(true);
  chat.restartSequence(1);
  expect(chat.accept(1, 'too soon', 1, 0)).toBe(false);
  expect(chat.accept(2, 'replay', 110, 5)).toBe(false);
  expect(chat.accept(1, 'after', 110, 1)).toBe(true);
  chat.mute(1, true);
  chat.restartSequence(1);
  expect(chat.accept(1, 'muted', 220, 0)).toBe(false);
});

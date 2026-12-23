import { describe, expect, it, vi } from 'vitest';
import { Lab } from '../../../apps/lockstep-demo/src/lab.js';
import { Network } from '../../../apps/lockstep-demo/src/network.js';
import { connectAsyncMatch, connectMatch, type MatchEvent, type MatchSimulation } from '../src/kit.js';

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

async function run(lab: Lab, ms: number) {
  for (let t = 0; t < ms; t += 20) {
    lab.advance(20);
    if (lab.clients.some(c => c.match.stage === 'restoring' || c.match.stage === 'connecting')) await settle();
  }
}

function record(lab: Lab, id: number) {
  const { match } = lab.clients[id], log: MatchEvent[] = [], report = match.onEvent;
  match.onEvent = event => { log.push(event); report(event); };
  return log;
}

async function reconnect(lab: Lab, id: number) {
  const attached = lab.reconnect(id);
  await run(lab, 60);
  await attached;
  expect(lab.clients[id].match.connected).toBe(true);
  expect(lab.move(id, 0, 0)).toBe(false);
  await run(lab, 5000);
}

describe('a synchronous host and two asynchronous simulations', () => {
  it('replays retained state and hands back once, then recovers the old host from the new worker', async () => {
    const lab = new Lab(3, [1, 2]);
    await run(lab, 2000);
    lab.cut(2);
    await run(lab, 3000);
    expect(lab.controller(2)).toBe('computer');
    const guest = record(lab, 2), host = record(lab, 0);
    await reconnect(lab, 2);
    expect(guest[0]).toEqual({ type: 'connected', from: 'retained' });
    expect(guest.filter(e => e.type === 'returned')).toEqual([{ type: 'returned', member: 2 }]);
    const first = host.find(e => 'member' in e && e.member === 2);
    expect(first).toMatchObject({ type: 'checked', matches: true });
    expect(lab.controller(2)).toBe('player');
    lab.cut(0);
    await run(lab, 3000);
    expect(lab.net.host).toBe(1);
    const save = vi.spyOn(lab.clients[1].simulation!, 'save');
    await reconnect(lab, 0);
    expect(save).toHaveBeenCalledOnce();
    expect(lab.controller(0)).toBe('player');
    expect(lab.clients[0].check?.matches).toBe(true);
    expect(lab.clients[2].check?.matches).toBe(true);
  });

  it('keeps an ineligible or diverged seat delegated, then restores from an authoritative snapshot', async () => {
    const lab = new Lab(3, [1, 2]);
    await run(lab, 2000);
    lab.cut(1);
    await run(lab, 3000);
    const own = record(lab, 1);
    lab.setBarred(1, true);
    await reconnect(lab, 1);
    expect(own.at(-1)).toEqual({ type: 'resume-failed', reason: 'unavailable' });
    lab.setBarred(1, false);
    lab.corrupt(1);
    await reconnect(lab, 1);
    expect(own.at(-1)).toEqual({ type: 'resume-failed', reason: 'desync' });
    expect(lab.controller(1)).toBe('computer');
    expect(own.some(e => e.type === 'returned')).toBe(false);
    const restore = vi.spyOn(lab.clients[1].simulation!, 'restore');
    await reconnect(lab, 1);
    expect(restore).toHaveBeenCalledOnce();
    expect(lab.clients[1].match.slot).toBe(lab.clients[1].world.slot);
    expect(lab.clients[1].check?.matches).toBe(true);
    expect(lab.controller(1)).toBe('player');
  });
});

const rules = { encode: (s: string) => s, decode: (s: string) => s, authorize: () => true };
const timing = { turnMs: 60, turnTicks: 2, checkTurns: 1 };
const options = { members: [0], now: () => 0, lockstep: timing };

/** Hold the replies separately so that execution, acknowledgment and checksum delivery can be interleaved. */
function fixture() {
  const channel = new Network(1).open()[0];
  const checks: [number, number][] = [];
  const match = connectAsyncMatch(channel, {
    ...rules, onChecksum: (turn, value) => { checks.push([turn, value]); },
  }, options);
  const labels: number[] = [];
  const sim = {
    frame: 0, busy: false, failure: null as Error | null, onChecksum: null as MatchSimulation['onChecksum'],
    step: () => match.take() !== null,
    checkpoint: (label: number) => { labels.push(label); },
    flush: vi.fn((stopOnPause: false) => { expect(stopOnPause).toBe(false); sim.busy = true; }),
  };
  match.ready(sim);
  return { match, channel, sim, checks, labels };
}

describe('batched slots', () => {
  it('flushes once, caps time debt while busy and routes late checks by turn exactly once', () => {
    const { match, sim, labels, checks } = fixture();
    expect(match.take()).toBeNull();
    expect(match.frame(120)).toBe(4);
    expect(match.slot).toBe(0);
    expect(match.scheduler!.slot).toBe(4);
    expect(match.frame(900)).toBe(0);
    expect(match.scheduler!.slot).toBe(4);
    expect(match.accMs).toBe(30);
    expect(sim.flush).toHaveBeenCalledOnce();
    sim.frame = 4;
    sim.busy = false;
    expect(match.slot).toBe(4);
    expect(match.frame(0)).toBe(1);
    sim.onChecksum!(labels[1], 12);
    sim.onChecksum!(labels[0], 9);
    sim.onChecksum!(labels[0], 0);
    expect(checks).toEqual([[1, 12], [0, 9]]);
    const late = sim.onChecksum!;
    match.dispose();
    expect(sim.onChecksum).toBeNull();
    late(labels[1], 0);
    expect(checks).toHaveLength(2);
  });

  it('matches every synchronous checkpoint through ordered pauses and multi-turn batches', () => {
    const net = new Network(2), [a, b] = net.open();
    const config = { ...options, members: [0, 1], now: () => net.now };
    const world = () => ({
      paused: false, tick: 0, slot: 0,
      step(commands: string[]) {
        for (const command of commands) this.paused = command === 'pause';
        if (!this.paused) this.tick++;
        this.slot++;
      },
      digest() { return this.slot * 10000 + this.tick; },
    });
    const host = world(), guest = world();
    const expected: number[] = [], actual: number[] = [];
    const sync = connectMatch(a, {
      ...rules, step: commands => host.step(commands),
      checksum() { expected.push(host.digest()); return host.digest(); },
    }, config);
    const match = connectAsyncMatch(b, { ...rules, onChecksum: (turn, value) => { actual[turn] = value; } }, config);
    const slots: { commands: string[]; label?: number }[] = [];
    const sim: MatchSimulation = {
      get frame() { return guest.slot; }, busy: false, onChecksum: null,
      step() {
        const commands = match.take();
        if (!commands) return false;
        slots.push({ commands });
        return true;
      },
      checkpoint(label) { slots.at(-1)!.label = label; },
      flush(stopOnPause) {
        expect(stopOnPause).toBe(false);
        for (const { commands, label } of slots.splice(0)) {
          guest.step(commands);
          if (label !== undefined) this.onChecksum!(label, guest.digest());
        }
      },
    };
    sync.ready();
    match.ready(sim);
    for (let i = 0; i < 16; i++) {
      net.advance(120);
      sync.frame(120);
      if (i === 2) sync.submit('pause');
      if (i === 8) sync.submit('resume');
      match.frame(120);
    }
    expect(guest.tick).toBeLessThan(guest.slot);
    expect(guest.paused).toBe(false);
    expect(actual.length).toBeGreaterThan(20);
    expect(actual).toEqual(expected.slice(0, actual.length));
  });

  it.each(['step', 'checkpoint', 'flush', 'reply'] as const)('cleans up a failed %s without trusting partial work', async failure => {
    const { match, sim, channel } = fixture(), leave = vi.spyOn(channel.session, 'leave');
    const error = new Error('worker failed');
    if (failure === 'reply') {
      match.frame(120);
      sim.failure = error;
    } else sim[failure] = (() => { throw error; }) as never;
    expect(() => match.frame(120)).toThrow(error);
    expect(match.retained).toBe(false);
    expect(match.stage).toBe('offline');
    expect(sim.onChecksum).toBeNull();
    expect(match.frame(120)).toBe(0);
    expect(leave).toHaveBeenCalledOnce();
    expect(await match.reconnect(async () => new Network(2).open()[1])).toBe(false);
  });

  it.each(['offline', 'opening'])('rejects a simulation that stops while %s', async when => {
    const { match, sim } = fixture();
    match.disconnect();
    const next = new Network(2).open()[1];
    const close = vi.spyOn(next, 'close'), leave = vi.spyOn(next.session, 'leave'), send = vi.spyOn(next, 'send');
    const open = vi.fn(async () => next);
    if (when === 'offline') sim.failure = new Error('worker failed');
    const result = match.reconnect(open);
    Object.assign(sim, { alive: false });
    expect(await result).toBe(false);
    expect(match.stage).toBe('offline');
    expect(match.retained).toBe(false);
    expect(send).not.toHaveBeenCalled();
    const calls = when === 'opening' ? 1 : 0;
    for (const fn of [open, close, leave]) expect(fn).toHaveBeenCalledTimes(calls);
  });

  it('cancels a pending connection when the simulation fails before a retry', async () => {
    const { match, sim } = fixture();
    match.disconnect();
    const next = new Network(2).open()[1];
    const close = vi.spyOn(next, 'close'), leave = vi.spyOn(next.session, 'leave');
    const cancel = vi.fn(), retry = vi.fn(async () => next);
    let resolve!: (channel: typeof next) => void;
    const pending = match.reconnect(() => new Promise(done => { resolve = done; }), cancel);
    sim.failure = new Error('worker failed');
    expect(await match.reconnect(retry)).toBe(false);
    expect(match.stage).toBe('offline');
    expect(cancel).toHaveBeenCalledOnce();
    expect(retry).not.toHaveBeenCalled();
    resolve(next);
    expect(await pending).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(leave).toHaveBeenCalledOnce();
  });

  it('waits for startup on a cold connection and ignores a stale restore after disposal', async () => {
    const channel = new Network(2).open()[1], send = vi.spyOn(channel, 'send');
    let done!: () => void;
    const restored = new Promise<void>(resolve => { done = resolve; });
    const restore = vi.fn(() => restored);
    const match = connectAsyncMatch(channel, {
      ...rules, snapshot: { save: () => { throw new Error('not host'); }, restore },
    }, { ...options, members: [0, 1], resume: true });
    channel.onMessage(0, { k: 'go' });
    expect(match.frame(60)).toBe(0);
    expect(send).not.toHaveBeenCalled();
    match.ready({ busy: false, frame: 0, onChecksum: null, step: () => false, checkpoint() {}, flush() {} });
    expect(send).toHaveBeenCalledWith(0, { k: 'resume', slot: undefined, snapshot: true });
    channel.onMessage(0, { k: 'snapshot', slot: 90, bytes: 1 });
    channel.onMessage(0, { k: 'chunk', offset: 0, data: 'AQ==' });
    await settle();
    expect(restore).toHaveBeenCalledWith(Uint8Array.of(1), 90);
    match.dispose();
    done();
    await settle();
    expect(match.slot).toBe(0);
    expect(send).not.toHaveBeenCalledWith(0, { k: 'pull', offset: 1 });
  });
});

it('preserves the synchronous API for games with unrelated control and snapshot fields', () => {
  const [channel] = new Network(2).open();
  const game = {
    ...rules, step: vi.fn(), checksum: () => 0, control: { mode: 'local' }, snapshot: 'display',
    authorize: vi.fn(() => true),
  };
  const match = connectMatch(channel, game, { ...options, members: [0, 1] });
  match.ready();
  channel.onMessage(1, { k: 'loaded' });
  channel.onMessage(1, { k: 'cmd', s: 1, d: 'move' });
  expect(match.frame(60)).toBeUndefined();
  expect(game.authorize).toHaveBeenCalledWith(1, 'move');
  expect(game.step).toHaveBeenCalledWith(['move']);
});

it('pairs a save with the captured slot even when another batch finishes before the bytes arrive', async () => {
  const [channel] = new Network(2).open(), send = vi.spyOn(channel, 'send');
  let release!: () => void;
  const compressing = new Promise<void>(resolve => { release = resolve; });
  let applied = 0;
  const match = connectAsyncMatch(channel, {
    ...rules,
    snapshot: {
      async save() {
        const slot = applied;
        await compressing;
        return { slot, data: Uint8Array.of(slot) };
      },
      restore() {},
    },
  }, { ...options, members: [0, 1] });
  const sim = {
    frame: 0, busy: false, onChecksum: null, step: () => match.take() !== null,
    checkpoint() {}, flush() { this.busy = true; },
  };
  match.ready(sim);
  channel.onMessage(1, { k: 'loaded' });
  match.scheduler!.drop(1, 'left');
  expect(match.frame(120)).toBe(4);
  applied = 2;
  expect(match.slot).toBe(0);
  channel.onMessage(1, { k: 'resume', snapshot: true });
  sim.frame = applied = 4;
  sim.busy = false;
  release();
  await settle();
  expect(send).toHaveBeenCalledWith(1, { k: 'snapshot', slot: 2, bytes: 1 });
  channel.onMessage(1, { k: 'pull', offset: 0 });
  expect(send).toHaveBeenCalledWith(1, { k: 'chunk', offset: 0, data: 'Ag==' });
});

it('replaces unacknowledged work and rejects both the old listener and a late label on the new connection', async () => {
  const [, channel] = new Network(2).open();
  const checks: [number, number][] = [], labels: number[] = [];
  const match = connectAsyncMatch(channel, {
    ...rules, onChecksum: (turn, value) => { checks.push([turn, value]); },
    snapshot: { save: () => { throw new Error('not host'); }, restore() {} },
  }, { ...options, members: [0, 1] });
  const sim = {
    frame: 0, busy: false, onChecksum: null as MatchSimulation['onChecksum'],
    step: () => match.take() !== null, checkpoint(label: number) { labels.push(label); },
    flush() { this.busy = true; },
  };
  match.ready(sim);
  const old = sim.onChecksum!;
  const turn = { n: 0, c: [] };
  channel.onMessage(0, { k: 'turn', t: turn });
  expect(match.frame(60)).toBe(2);
  channel.onClosed('link');
  expect(match.retained).toBe(false);
  expect(match.slot).toBe(0);
  const [, next] = new Network(2).open(), send = vi.spyOn(next, 'send');
  await match.reconnect(async () => next);
  expect(send).toHaveBeenCalledWith(0, { k: 'resume', snapshot: true, slot: undefined });
  sim.frame = 2;
  sim.busy = false;
  next.onMessage(0, { k: 'snapshot', slot: 0, bytes: 1 });
  next.onMessage(0, { k: 'chunk', offset: 0, data: 'AA==' });
  await settle();
  next.onMessage(0, { k: 'replay', slot: 0 });
  next.onMessage(0, { k: 'live', next: 0, seen: [], members: [0], seq: 0 });
  next.onMessage(0, { k: 'turn', t: turn });
  expect(match.frame(60)).toBe(2);
  expect(match.slot).toBe(0);
  old(labels[1], 100);
  sim.onChecksum!(labels[0], 101);
  sim.frame += 2;
  sim.busy = false;
  sim.onChecksum!(labels[1], 102);
  expect(checks).toEqual([[0, 102]]);
  expect(send.mock.calls.filter(([, m]) => (m as { k: string }).k === 'sum')).toEqual([[0, { k: 'sum', n: 0, v: 102 }]]);
  expect(match.slot).toBe(2);
  expect(match.submit('move')).toBe(false);
  next.onClosed('link');
  expect(match.stage).toBe('offline');
  const [, last] = new Network(2).open(), resume = vi.spyOn(last, 'send');
  await match.reconnect(async () => last);
  expect(resume).toHaveBeenCalledWith(0, { k: 'resume', slot: 2, snapshot: true });
});

it('never flushes a partial batch when reporting progress closes the connection synchronously', async () => {
  const [, channel] = new Network(2).open();
  const match = connectAsyncMatch(channel, rules, { ...options, members: [0, 1] });
  const sim = {
    frame: 0, busy: false, onChecksum: null,
    step: () => match.take() !== null, checkpoint: vi.fn(), flush: vi.fn(),
  };
  match.ready(sim);
  channel.onMessage(0, { k: 'turn', t: { n: 0, c: [] } });
  channel.send = () => channel.onClosed('link');
  expect(match.frame(60)).toBe(0);
  expect(match.stage).toBe('offline');
  expect(match.retained).toBe(false);
  expect(sim.checkpoint).not.toHaveBeenCalled();
  expect(sim.flush).not.toHaveBeenCalled();
  expect(await match.reconnect(async () => new Network(2).open()[1])).toBe(false);
});

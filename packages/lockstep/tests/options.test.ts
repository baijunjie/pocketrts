/**
 * Tests of the game-agnostic interface added over the Pocket War scheduler: options, the drop hook, reason codes.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCKSTEP_OPTIONS, DROP_REASONS, Lockstep, catchupSlots, frameSteps, lockstepOptions,
  type DropReason, type LockstepConfig, type LockstepHooks, type LockstepMsg,
} from '../src/lockstep.js';

const hooks = (over: Partial<LockstepHooks> = {}): LockstepHooks => ({
  send: () => {}, dropped: () => {}, selfDropped: () => {}, dropHost: () => {}, status: () => {}, ...over,
});

describe('LockstepOptions', () => {
  it('defaults equal the Pocket War constants', () => {
    expect(DEFAULT_LOCKSTEP_OPTIONS).toEqual({
      turnTicks: 3, turnMs: 100, lead: 2, keepTurns: 600, lagTurns: 8, waitShowMs: 600, waitKeepMs: 1500, waitBeatMs: 500,
      stallMs: 10_000, silentMs: 10_000, staleMs: 1500, migrateMs: 5000, checkTurns: 10, frozenMs: 2000, freezeMarginMs: 2000,
      loadMs: 60_000, loadBeatMs: 500, turnBytes: 40_000, entryBytes: 32, maxFrameSteps: 24,
    });
    expect(Object.isFrozen(DEFAULT_LOCKSTEP_OPTIONS)).toBe(true);
    expect(catchupSlots()).toBe((2 + 1) * 3);
  });

  it('partial options override defaults; undefined keeps the default', () => {
    const o = lockstepOptions({ turnTicks: 2, lead: undefined });
    expect(o.turnTicks).toBe(2);
    expect(o.lead).toBe(2);
    const ls = new Lockstep({ self: 0, host: 0, members: [0], authorize: () => true, now: () => 0, options: { checkTurns: 4 } }, hooks());
    expect(ls.options.checkTurns).toBe(4);
    expect([...Array(12).keys()].filter(n => ls.isCheckTurn(n))).toEqual([3, 7, 11]);
  });

  it('rejects invalid options with RangeError', () => {
    for (const k of ['turnTicks', 'turnMs', 'lead', 'keepTurns', 'lagTurns', 'checkTurns', 'maxFrameSteps', 'turnBytes'] as const) {
      for (const v of [0, -1, 1.5, NaN, Infinity]) expect(() => lockstepOptions({ [k]: v }), `${k}=${v}`).toThrow(RangeError);
    }
    for (const k of ['waitShowMs', 'waitKeepMs', 'waitBeatMs', 'stallMs', 'silentMs', 'staleMs', 'migrateMs', 'frozenMs',
      'freezeMarginMs', 'loadMs', 'loadBeatMs', 'entryBytes'] as const) {
      for (const v of [-1, NaN, Infinity]) expect(() => lockstepOptions({ [k]: v }), `${k}=${v}`).toThrow(RangeError);
      expect(lockstepOptions({ [k]: 0 })[k]).toBe(0);
      expect(lockstepOptions({ [k]: 2.5 })[k]).toBe(2.5);
    }
    expect(() => lockstepOptions({ turnMs: '100' as unknown as number })).toThrow(RangeError);
    expect(() => lockstepOptions({ keepTurns: 2 })).toThrow(RangeError);
    expect(() => lockstepOptions({ keepTurns: 5, lead: 5 })).toThrow(RangeError);
    expect(lockstepOptions({ keepTurns: 6, lead: 5 }).keepTurns).toBe(6);
    expect(() => new Lockstep({ self: 0, host: 0, members: [0], authorize: () => true, now: () => 0, options: { turnMs: 0 } }, hooks()))
      .toThrow(RangeError);
  });

  it('custom turnTicks, lead and turnMs drive the schedule', () => {
    let now = 0;
    const turns: number[] = [];
    const ls = new Lockstep(
      { self: 0, host: 0, members: [0], authorize: () => true, now: () => now, options: { turnTicks: 5, lead: 1, turnMs: 50 } },
      hooks({ send: (_to, m) => void (m.k === 'turn' && turns.push(m.t.n)) }),
    );
    ls.ready();
    ls.update();
    // Opening turns 0..lead
    expect(turns).toEqual([0, 1]);
    expect(ls.available()).toBe(2 * 5);
    now += 50;
    ls.update();
    expect(turns).toEqual([0, 1, 2]);
    for (let k = 0; k < 4; k++) expect(ls.take()).toEqual([]);
    expect(ls.stepped()).toBeNull();
    expect(ls.take()).toEqual([]);
    expect(ls.stepped()).toBe(0);
    expect(ls.turn).toBe(1);
  });

  it('frameSteps honours custom lead, turnTicks and maxFrameSteps', () => {
    const dt = 1 / 30;
    const o = { lead: 0, turnTicks: 2, maxFrameSteps: 5 };
    expect(catchupSlots(o)).toBe(2);
    expect(frameSteps(dt, dt, 2 + 4, o).steps).toBe(1 + 2);
    expect(frameSteps(dt, dt, 1000, o).steps).toBe(5);
  });
});

describe('dropCommands hook', () => {
  /** A minimal network of peers delivering in order after one tick of the clock. */
  function net(n: number, dropCommands: LockstepConfig['dropCommands']) {
    let now = 0;
    const queue: { from: number; to: number; m: LockstepMsg }[] = [];
    const logs = new Map<number, string[]>();
    const peers = new Map<number, Lockstep>();
    const ids = [...Array(n).keys()];
    for (const id of ids) {
      logs.set(id, []);
      peers.set(id, new Lockstep(
        { self: id, host: 0, members: ids, authorize: () => true, dropCommands, now: () => now },
        hooks({
          send: (to, m) => {
            for (const t of to === 'all' ? ids.filter(k => k !== id) : [to]) queue.push({ from: id, to: t, m: JSON.parse(JSON.stringify(m)) });
          },
        }),
      ));
    }
    const dead = new Set<number>();
    const run = (ms: number): void => {
      for (let k = 0; k < ms / 10; k++) {
        now += 10;
        for (const q of queue.splice(0)) if (!dead.has(q.from) && !dead.has(q.to)) peers.get(q.to)!.receive(q.from, q.m);
        for (const [id, ls] of peers) {
          if (dead.has(id)) continue;
          ls.update();
          for (let c = ls.take(); c; c = ls.take()) {
            logs.get(id)!.push(...c);
            ls.stepped();
          }
        }
      }
    };
    return { peers, logs, dead, run };
  }

  it('the host inserts every returned command, in order, in the turn that announces the drop', () => {
    const calls: [number, DropReason][] = [];
    const { peers, logs, dead, run } = net(3, (id, reason) => {
      calls.push([id, reason]);
      return [`a:${id}`, `b:${id}`];
    });
    for (const ls of peers.values()) ls.ready();
    run(200);
    dead.add(2);
    peers.get(0)!.memberLost(2);
    peers.get(1)!.memberLost(2);
    run(300);
    expect(calls).toEqual([[2, 'left']]);
    expect(logs.get(0)).toEqual(['a:2', 'b:2']);
    expect(logs.get(1)).toEqual(['a:2', 'b:2']);
  });

  it('the host being replaced calls the hook on the new host with (old host, left); members never call it', () => {
    const calls: [number, DropReason][] = [];
    const { peers, logs, dead, run } = net(3, (id, reason) => {
      calls.push([id, reason]);
      return [`ai:${id}`];
    });
    for (const ls of peers.values()) ls.ready();
    run(200);
    expect(calls).toEqual([]);
    dead.add(0);
    peers.get(1)!.hostChanged(1);
    peers.get(2)!.hostChanged(1);
    run(500);
    expect(calls).toEqual([[0, 'left']]);
    expect(logs.get(1)).toEqual(['ai:0']);
    expect(logs.get(2)).toEqual(['ai:0']);
  });

  it('without the hook, drops are announced with no commands', () => {
    const { peers, logs, dead, run } = net(3, undefined);
    for (const ls of peers.values()) ls.ready();
    run(200);
    dead.add(2);
    peers.get(0)!.memberLost(2);
    run(300);
    expect(logs.get(1)).toEqual([]);
    expect(peers.get(1)!.members.has(2)).toBe(false);
  });

  it('prepared commands are all withdrawn when the drop turns out to be announced already (several commands per drop)', () => {
    // Pocket War's "announcement reached only some members" case, with two commands per drop
    const { peers, logs, dead, run } = net(4, id => [`a:${id}`, `b:${id}`]);
    for (const ls of peers.values()) ls.ready();
    run(200);
    dead.add(3);
    for (const id of [1, 2]) peers.get(id)!.memberLost(3);
    // Host 0 announces 3, but only 2 receives the turn; then 0 is gone
    const host = peers.get(0)!;
    const send = (host as unknown as { hooks: LockstepHooks }).hooks.send;
    (host as unknown as { hooks: LockstepHooks }).hooks.send = (to, m) => send(to === 'all' ? 2 : to, m);
    host.memberLost(3);
    run(100);
    dead.add(0);
    for (const id of [1, 2]) peers.get(id)!.hostChanged(1);
    run(800);
    for (const id of [1, 2]) {
      const log = logs.get(id)!;
      expect(log.filter(c => c === 'a:3')).toHaveLength(1);
      expect(log.filter(c => c === 'b:3')).toHaveLength(1);
      expect(log.filter(c => c === 'a:0')).toHaveLength(1);
      expect(log.filter(c => c === 'b:0')).toHaveLength(1);
    }
    expect(logs.get(1)).toEqual(logs.get(2));
  });
});

describe('Reason codes', () => {
  it('DROP_REASONS lists every DropReason', () => {
    expect([...DROP_REASONS]).toEqual(['left', 'desync', 'stall', 'load']);
  });

  it('an unknown drop reason in a turn reaches hooks.dropped and selfDropped as left', () => {
    const dropped: [number, DropReason][] = [];
    const self: string[] = [];
    const ls = new Lockstep(
      { self: 1, host: 0, members: [0, 1, 2, 3], authorize: () => true, now: () => 0 },
      hooks({ dropped: (id, r) => void dropped.push([id, r]), selfDropped: r => void self.push(r) }),
    );
    ls.receive(0, { k: 'go' });
    ls.receive(0, { k: 'turn', t: { n: 0, c: [], drop: [[2, 'weird' as never], [3, 'stall']] } });
    expect(dropped).toEqual([[2, 'left'], [3, 'stall']]);
    ls.receive(0, { k: 'turn', t: { n: 1, c: [], drop: [[1, 'weird' as never]] } });
    expect(self).toEqual(['left']);
  });

  it('selfDropped is called once and closes the scheduler', () => {
    const self: string[] = [];
    const ls = new Lockstep(
      { self: 1, host: 0, members: [0, 1], authorize: () => true, now: () => 0 },
      hooks({ selfDropped: r => void self.push(r) }),
    );
    ls.receive(0, { k: 'kicked', reason: 'desync' });
    ls.receive(0, { k: 'kicked', reason: 'stall' });
    expect(self).toEqual(['desync']);
    ls.receive(0, { k: 'go' });
    expect(ls.phase).toBe('loading');
  });
});

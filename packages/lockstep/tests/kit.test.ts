/**
 * The Kit on the simulated room of apps/lockstep-demo: a virtual clock and explicit faults, so every run repeats.
 * Each expectation reads what a player sees: who steers the seat in the running match and whether the worlds agree.
 */
import { describe, expect, it, vi } from 'vitest';
// The demo's network and world, imported by path: tests are not published, so this adds no package dependency
import { Lab } from '../../../apps/lockstep-demo/src/lab.js';
import { readFileSync } from 'node:fs';
import { findNondeterminism } from '../../determinism/src/guard.js';
import { Network } from '../../../apps/lockstep-demo/src/network.js';
import { connectMatch, type MatchEvent } from '../src/kit.js';

const flush = () => new Promise<void>(resolve => setImmediate(resolve));

async function run(lab: Lab, ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 20) {
    lab.advance(20);
    // Snapshots and new channels settle in promises between two frames
    if (lab.clients.some(c => ['connecting', 'restoring'].includes(c.match.stage))) await flush();
  }
}

/** Every world that reached the same slot must be identical. */
function expectInStep(lab: Lab, ids: number[]): void {
  const bySlot = new Map<number, number>();
  for (const id of ids) {
    const { world } = lab.clients[id];
    const seen = bySlot.get(world.slot);
    if (seen !== undefined) expect(world.checksum()).toBe(seen);
    bySlot.set(world.slot, world.checksum());
  }
}

function events(lab: Lab, id: number): MatchEvent[] {
  const seen: MatchEvent[] = [], { match } = lab.clients[id], report = match.onEvent;
  match.onEvent = e => { seen.push(e); report(e); };
  return seen;
}

async function reconnect(lab: Lab, id: number): Promise<void> {
  const done = lab.reconnect(id);
  for (let i = 0; i < 100 && lab.clients[id].match.stage === 'connecting'; i++) await run(lab, 20);
  await done;
}

async function offline(lab: Lab, id: number): Promise<void> {
  lab.cut(id);
  await run(lab, 3000);
  expect(lab.clients[id].match.stage).toBe('offline');
  expect(lab.controller(id)).toBe('computer');
}

describe('returning to a seat', () => {
  it('gives control back only after a live checksum matched, and separates it from being connected', async () => {
    const lab = new Lab();
    await run(lab, 3000);
    await offline(lab, 2);
    const kept = lab.clients[2].match.slot;
    await run(lab, 4000);
    expect(lab.clients[2].match.slot).toBe(kept);

    const host = events(lab, 0), own = events(lab, 2);
    await reconnect(lab, 2);
    expect(lab.clients[2].match.connected).toBe(true);
    expect(lab.clients[2].match.stage).not.toBe('playing');
    expect(lab.controller(2)).toBe('computer');
    expect(lab.move(2, 50, 50)).toBe(false);
    await run(lab, 6000);

    expect(own[0]).toEqual({ type: 'connected', from: 'retained' });
    const settled = host.filter(e => 'member' in e && e.member === 2).map(e => e.type);
    expect(settled.indexOf('checked')).toBeGreaterThanOrEqual(0);
    expect(settled.indexOf('checked')).toBeLessThan(settled.indexOf('returned'));
    expect(lab.clients[2].match.stage).toBe('playing');
    expect(lab.controller(2)).toBe('player');
    lab.autopilot = false;
    expect(lab.move(2, 50, 50)).toBe(true);
    await run(lab, 4000);
    for (const c of lab.clients) expect([c.world.ships[2].x, c.world.ships[2].y]).toEqual([50, 50]);
    expectInStep(lab, [0, 1, 2]);
  });

  it('refuses a diverged world, then recovers it from a snapshot', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 2);
    lab.corrupt(2);
    const own = events(lab, 2);
    await reconnect(lab, 2);
    await run(lab, 5000);
    expect(own.at(-1)).toEqual({ type: 'resume-failed', reason: 'desync' });
    expect(own.some(e => e.type === 'returned')).toBe(false);
    expect(lab.clients[2].match.stage).toBe('offline');
    expect(lab.controller(2)).toBe('computer');

    await reconnect(lab, 2);
    expect(own.at(-1)).toEqual({ type: 'connected', from: 'snapshot' });
    await run(lab, 5000);
    expect(lab.clients[2].match.stage).toBe('playing');
    expect(lab.controller(2)).toBe('player');
    expectInStep(lab, [0, 1, 2]);
  });

  it.each(['before connecting', 'while verifying'])('keeps the stand-in when the player is barred %s', async when => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 1);
    if (when === 'before connecting') lab.setBarred(1, true);
    const own = events(lab, 1);
    await reconnect(lab, 1);
    lab.setBarred(1, true);
    await run(lab, 5000);
    expect(own.at(-1)).toEqual({ type: 'resume-failed', reason: 'unavailable' });
    expect(lab.controller(1)).toBe('computer');
    lab.setBarred(1, false);
    await reconnect(lab, 1);
    await run(lab, 5000);
    expect(lab.controller(1)).toBe('player');
  });

  it('brings back a former host as a guest, although it ran turns nobody else received', async () => {
    const lab = new Lab();
    await run(lab, 3000);
    await offline(lab, 0);
    expect(lab.net.host).toBe(1);
    const own = events(lab, 0);
    await reconnect(lab, 0);
    expect(own.at(-1)).toEqual({ type: 'connected', from: 'snapshot' });
    await run(lab, 5000);
    expect(lab.clients[0].match.stage).toBe('playing');
    expect(lab.clients[0].match.scheduler!.isHost).toBe(false);
    expect(lab.controller(0)).toBe('player');
    // Verified again, it can take the match over
    await offline(lab, 1);
    expect(lab.net.host).toBe(0);
    await run(lab, 2000);
    expect(lab.clients[2].match.stage).toBe('playing');
    expectInStep(lab, [0, 2]);
  });

  it('survives losing the connection again halfway, and the host leaving halfway', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 2);
    await run(lab, 20_000);
    await reconnect(lab, 2);
    await run(lab, 200);
    await offline(lab, 2);
    await reconnect(lab, 2);
    await run(lab, 200);
    lab.cut(0);
    await run(lab, 4000);
    expect(lab.net.host).toBe(1);
    expect(lab.clients[2].match.stage).toBe('offline');
    expect(lab.controller(2)).toBe('computer');
    await reconnect(lab, 2);
    await run(lab, 6000);
    expect(lab.clients[2].match.stage).toBe('playing');
    expectInStep(lab, [1, 2]);
  });

  it('uses a snapshot when the missed turns have expired', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 2);
    await run(lab, 70_000);
    await reconnect(lab, 2);
    await run(lab, 5000);
    expect(lab.clients[2].match.stage).toBe('playing');
    expect(lab.controller(2)).toBe('player');
    expectInStep(lab, [0, 1, 2]);
  });
});

describe('faults during play', () => {
  it('drops a diverged player and keeps slow and briefly frozen ones', async () => {
    const lab = new Lab();
    lab.setLatency(1, 300);
    await run(lab, 5000);
    lab.setFrozen(1, true);
    await run(lab, 1500);
    lab.setFrozen(1, false);
    await run(lab, 3000);
    expect(lab.clients[1].match.stage).toBe('playing');
    lab.corrupt(2);
    await run(lab, 4000);
    expect(lab.clients[2].check).toMatchObject({ matches: false });
    expect(lab.controller(2)).toBe('computer');
    expectInStep(lab, [0, 1]);
  });

  it('replaces a frozen host, which returns once it runs again', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    lab.setFrozen(0, true);
    await run(lab, 9000);
    expect(lab.net.host).toBe(1);
    expect(lab.controller(0)).toBe('computer');
    lab.setFrozen(0, false);
    await run(lab, 500);
    expect(lab.clients[0].match.stage).toBe('offline');
    await reconnect(lab, 0);
    await run(lab, 5000);
    expect(lab.controller(0)).toBe('player');
  });

  it('gives the same run for the same actions', async () => {
    async function play() {
      const lab = new Lab();
      lab.setLatency(1, 100);
      await run(lab, 2000);
      await offline(lab, 2);
      await reconnect(lab, 2);
      await run(lab, 5000);
      return { log: lab.log, sums: lab.clients.map(c => [c.match.slot, c.world.checksum()]) };
    }
    expect(await play()).toEqual(await play());
  });
});

it('keeps the virtual clock, network and world deterministic', () => {
  for (const file of ['lab', 'network', 'simulation', 'world']) {
    const source = readFileSync(new URL(`../../../apps/lockstep-demo/src/${file}.ts`, import.meta.url), 'utf8');
    expect(findNondeterminism(source)).toEqual([]);
  }
});

describe('attempts and cleanup', () => {
  function offlineHost() {
    const channel = new Network(2).open()[0];
    const match = connectMatch<string>(channel, {
      encode: s => s, decode: s => s, authorize: () => true, step() {}, checksum: () => 0,
    }, { members: [0, 1], now: () => 0 });
    match.disconnect();
    return match;
  }

  it('does not open after a status callback cancels the connection and reports offline', async () => {
    const match = offlineHost();
    const states: string[] = [];
    match.onStatus = () => {
      states.push(match.stage);
      if (match.stage === 'connecting') match.disconnect();
    };
    const open = vi.fn(async () => new Network(2).open()[1]);
    expect(await match.reconnect(open)).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(states).toEqual(['connecting', 'offline']);
  });

  it('leaves an invalid replacement and retries without trusting the former host world', async () => {
    const match = offlineHost();
    const wrong = new Network(2).open()[0];
    const leave = vi.spyOn(wrong.session, 'leave');
    await expect(match.reconnect(async () => wrong)).rejects.toThrow('resume requires');
    expect(leave).toHaveBeenCalledOnce();
    expect(match.stage).toBe('offline');
    const replacement = new Network(2).open()[1];
    const send = vi.spyOn(replacement, 'send');
    expect(await match.reconnect(async () => replacement)).toBe(true);
    expect(send).toHaveBeenCalledWith(0, { k: 'resume', slot: undefined, snapshot: false });
    match.dispose();
  });

  it('does not open a superseding attempt if cancelling the old one disposed the match', async () => {
    const match = offlineHost();
    const pending = match.reconnect(async () => new Network(2).open()[1], () => match.dispose());
    const open = vi.fn(async () => new Network(2).open()[1]);
    expect(await match.reconnect(open)).toBe(false);
    expect(await pending).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(match.stage).toBe('closed');
  });

  it('lets the newest attempt win and closes the channel of the older one', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 2);
    const { match } = lab.clients[2];
    const leave = vi.fn(), cancel = vi.fn();
    let open!: (channel: never) => void;
    const stale = match.reconnect(() => new Promise(resolve => { open = resolve as typeof open; }), cancel);
    const fresh = match.reconnect(() => lab.net.reconnect(2));
    expect(cancel).toHaveBeenCalledTimes(1);
    await run(lab, 200);
    await flush();
    expect(await fresh).toBe(true);
    open({ close() {}, session: { leave } } as never);
    expect(await stale).toBe(false);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(match.connected).toBe(true);
    expect(await match.reconnect(() => { throw new Error('already connected'); })).toBe(false);
    await run(lab, 5000);
    expect(match.stage).toBe('playing');
  });

  it('stays offline after a failed attempt and ignores everything after dispose', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    await offline(lab, 2);
    const { match } = lab.clients[2];
    await expect(match.reconnect(() => Promise.reject(new Error('no route')))).rejects.toThrow('no route');
    expect(match.stage).toBe('offline');
    const cancel = vi.fn();
    const pending = match.reconnect(() => lab.net.reconnect(2), cancel);
    match.dispose();
    match.dispose();
    expect(cancel).toHaveBeenCalledTimes(1);
    const slot = match.slot;
    await run(lab, 1000);
    await flush();
    expect(await pending).toBe(false);
    expect([match.stage, match.slot, match.connected]).toEqual(['closed', slot, false]);
    expect(await match.reconnect(() => lab.net.reconnect(2))).toBe(false);
  });

  it('replaces a world whose step failed halfway', async () => {
    const lab = new Lab();
    await run(lab, 2000);
    const c = lab.clients[2], step = vi.spyOn(c.world, 'step').mockImplementationOnce(() => {
      c.world.ships[0].x++;
      throw new Error('broken rule');
    });
    await expect(run(lab, 2000)).rejects.toThrow('broken rule');
    step.mockRestore();
    expect(c.match.stage).toBe('offline');
    await offline(lab, 2);
    const own = events(lab, 2);
    await reconnect(lab, 2);
    await run(lab, 8000);
    expect(own[0]).toEqual({ type: 'connected', from: 'snapshot' });
    expect(c.match.stage).toBe('playing');
    expectInStep(lab, [0, 1, 2]);
  });
});

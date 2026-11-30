import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JoinError, joinRoom } from '../src/room.js';
import { SignalClient } from '../src/signalClient.js';
import { World, settle, tick } from './harness.js';

let w: World;
beforeEach(() => {
  vi.useFakeTimers();
  w = new World();
});
afterEach(() => vi.useRealTimers());

describe('reason codes', () => {
  it('JoinError carries the code (and the unreachable member for link)', () => {
    const e = new JoinError('link', 'B');
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe('JoinError');
    expect(e.reason).toBe('link');
    expect(e.member).toBe('B');
    expect(new JoinError('full').member).toBeUndefined();
  });

  it('a reason from the host that is not a known code becomes cancelled; nothing from the peer is passed through', async () => {
    const a = await w.create('A');
    await tick();
    // The host refuses the version; rewrite its reason on the wire into something unknown
    const deps = w.deps('V');
    const signal = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: w.server.factory('lan') });
    deps.signal.close();
    const p = joinRoom({ ...deps, signal, version: 'v2' }, { code: a.code! }, 'V');
    let err: unknown;
    p.catch(e => (err = e));
    for (let t = 0; t < 100 && ![...w.net.links.values()].some(l => l.node === 'A'); t++) await tick(1);
    for (const l of w.net.links.values()) {
      const link = l as unknown as { node: string; send(t: string): void };
      if (link.node !== 'A') continue;
      const orig = link.send.bind(link);
      link.send = (t: string) => orig(t.replace('"reason":"version"', '"reason":"<b>hacked</b>"'));
    }
    await settle(p).catch(() => {});
    expect(err).toBeInstanceOf(JoinError);
    expect((err as JoinError).reason).toBe('cancelled');
  });
});

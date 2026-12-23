import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { findNondeterminism } from '../../../packages/determinism/src/guard.js';
import { Simulation } from '../src/simulation.js';

afterEach(() => { vi.useRealTimers(); });

it('closes failed and interrupted attempts without retaining signaling clients', async () => {
  vi.useFakeTimers();
  const sim = new Simulation();
  try {
    const client = sim.clients[0];
    const failed = sim.signal(0);
    const close = vi.spyOn(failed, 'close');
    vi.spyOn(failed, 'host').mockRejectedValue(new Error('unavailable'));
    vi.spyOn(sim, 'signal').mockReturnValueOnce(failed);
    await client.create();
    expect(close).toHaveBeenCalled();
    expect(client.stage).toBe('out');
    const pending = sim.signal(0);
    const cancel = vi.spyOn(pending, 'close');
    vi.mocked(sim.signal).mockReturnValueOnce(pending);
    const opened = client.create();
    client.leave();
    expect(cancel).toHaveBeenCalled();
    await opened;
    expect(client.stage).toBe('out');
  } finally {
    sim.dispose();
  }
});

it('retries without a network, returns once it is back, and gives up after enough failures', async () => {
  vi.useFakeTimers();
  const sim = new Simulation();
  try {
    const opened = sim.open();
    await vi.advanceTimersByTimeAsync(3000);
    await opened;
    sim.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(sim.clients.map(c => c.stage)).toEqual(['match', 'match', 'match']);
    const [, , c] = sim.clients;
    sim.cut(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(c.stage).toBe('offline');
    expect(c.recovery.failures).toBeGreaterThan(1);
    expect(sim.controller(c)).toBe('computer');
    c.resume();
    await vi.advanceTimersByTimeAsync(3000);
    expect([c.stage, c.recovery.stage, sim.controller(c)]).toEqual(['match', 'active', 'player']);
    sim.cut(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect([c.stage, sim.controller(c)]).toEqual(['out', 'computer']);
    expect(sim.log.filter(e => e.text.includes('cannot return'))).toHaveLength(1);
  } finally {
    sim.dispose();
  }
});

it('keeps the race independent of clocks and engine-specific math', () => {
  expect(findNondeterminism(readFileSync(new URL('../src/race.ts', import.meta.url), 'utf8'))).toEqual([]);
});

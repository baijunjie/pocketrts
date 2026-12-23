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

it('keeps the race independent of clocks and engine-specific math', () => {
  expect(findNondeterminism(readFileSync(new URL('../src/race.ts', import.meta.url), 'utf8'))).toEqual([]);
});

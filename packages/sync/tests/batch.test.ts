import { describe, expect, it } from 'vitest';
import { planStepBatch } from '../src/index.js';

describe('planStepBatch', () => {
  const backlog = { pendingSteps: 8, tickMs: 1000 / 30, simMs: 40 };

  it('leaves adaptive batching off unless a short size is supplied', () => {
    expect(planStepBatch({ ...backlog, needsReply: true, draining: true }))
      .toEqual({ steps: 8, draining: false, canRefill: false });
  });

  it.each([1000 / 30, 1000 / 60, 50])('drains across cost fluctuations at %d ms per tick, then resets', tickMs => {
    let pendingSteps = 8;
    let draining = false;
    const next = (simMs: number) => {
      const plan = planStepBatch({ pendingSteps, tickMs, simMs, shortSteps: 2, draining });
      pendingSteps -= plan.steps;
      draining = plan.draining;
      return plan;
    };
    expect(next(tickMs)).toEqual({ steps: 2, draining: true, canRefill: true });
    expect(next(tickMs - 1)).toEqual({ steps: 2, draining: true, canRefill: true });
    expect(next(tickMs + 1)).toEqual({ steps: 2, draining: true, canRefill: true });
    expect(next(tickMs / 2)).toEqual({ steps: 2, draining: false, canRefill: true });
    expect(pendingSteps).toBe(0);
    pendingSteps = 8;
    expect(next(tickMs - 1)).toEqual({ steps: 8, draining: false, canRefill: false });
  });

  it('uses the configured batch cost for exit and the full short size for refill even with a reply', () => {
    const options = { tickMs: 30, simMs: 10, shortSteps: 3, draining: true, pendingSteps: 7, needsReply: true };
    expect(planStepBatch(options)).toEqual({ steps: 1, draining: true, canRefill: true });
    expect(planStepBatch({ ...options, pendingSteps: 2 })).toEqual({ steps: 1, draining: true, canRefill: false });
    expect(planStepBatch({ ...options, pendingSteps: 0 })).toEqual({ steps: 0, draining: false, canRefill: false });
    expect(planStepBatch({ ...options, simMs: 9 })).toEqual({ steps: 7, draining: false, canRefill: false });
    expect(planStepBatch({ ...options, needsReply: false })).toEqual({ steps: 3, draining: true, canRefill: true });
  });

  it.each([
    ['pendingSteps', -1], ['pendingSteps', 1.5], ['shortSteps', 0], ['shortSteps', 1.5],
    ['tickMs', 0], ['tickMs', Infinity], ['simMs', NaN], ['simMs', -1],
  ] as const)('rejects invalid %s (%s)', (key, value) => {
    expect(() => planStepBatch({ ...backlog, [key]: value })).toThrow(RangeError);
  });
});

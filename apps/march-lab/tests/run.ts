/** Shared by the scenario tests: run one scenario twice and check it is deterministic and complete. */
import { expect } from 'vitest';
import baseline from '../baseline.json';
import now from '../current.json';
import { replayFits } from '../src/record.js';
import type { Metrics } from '../src/metrics.js';
import { Run } from '../src/runner.js';
import type { Scenario } from '../src/scenarios.js';

const recorded = (baseline as unknown as { scenarios: Record<string, Metrics> }).scenarios;
const current = (now as unknown as { scenarios: Record<string, Metrics> }).scenarios;

/**
 * Lets the test worker's event loop run: a long synchronous run would otherwise hold back its messages to Vitest,
 * which then reports a timeout.
 */
export const breathe = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/**
 * Runs the scenario to its end twice: the same checksum both times, and the one recorded in `current.json` (the lab's
 * record of the march as it stands, regenerated whenever the march's behaviour changes), every metric a finite
 * number, everybody at rest before the time limit, an ideal time to hold the finish against, a map whose positions
 * the replay can hold, and a baseline entry for it (unless `needBaseline` is false). With `cost`, what each step of
 * the unit simulation took goes into it: per step the lesser of the two runs, in milliseconds.
 */
export async function checkScenario(sc: Scenario, needBaseline = true, cost?: number[]): Promise<Metrics> {
  await breathe();
  const first = new Run(sc), a = first.runToEnd();
  await breathe();
  const second = new Run(sc), b = second.runToEnd();
  if (cost) for (let k = 0; k < first.tickMs.length; k++) cost.push(Math.min(first.tickMs[k], second.tickMs[k] ?? Infinity));
  expect(b.checksum).toBe(a.checksum);
  expect(b.ticks).toBe(a.ticks);
  for (const [k, v] of Object.entries(a)) if (typeof v === 'number') expect(Number.isFinite(v), k).toBe(true);
  expect(a.ticks).toBeGreaterThan(0);
  expect(a.finished, `${sc.id} did not come to rest before the time limit`).toBe(true);
  expect(a.idealS).toBeGreaterThan(0);
  expect(replayFits(sc.w, sc.h), `${sc.id}: the map is too large for the replay's positions`).toBe(true);
  // A changed recording still fails the test, but the caller must also get to check motion quality.
  expect.soft(a.checksum, `${sc.id} changed trajectory. Review the motion before updating current.json with pnpm --filter @pocketrts/march-lab current`).toBe(current[sc.id]?.checksum);
  if (needBaseline) expect(recorded[sc.id], `no baseline for ${sc.id}: run pnpm --filter @pocketrts/march-lab baseline`).toBeDefined();
  return a;
}

import { expect, it } from 'vitest';
import { Run } from '../src/runner.js';
import { SCENARIOS } from '../src/scenarios.js';
import { SNAP } from '../src/snap.js';
import { breathe, checkScenario } from './run.js';
import { BUDGET, NO_BASELINE, checkThresholds } from './thresholds.js';

/** Per scenario run here with its costs: what each step took, the lesser of the two runs, in milliseconds. */
const costs = new Map<string, number[]>();

/** The step costs of a scenario: from its run in this file, or run now (a test picked out by name runs alone). */
async function costOf(id: string): Promise<number[]> {
  let cost = costs.get(id);
  if (!cost) {
    cost = [];
    await checkScenario(SCENARIOS.find(s => s.id === id)!, false, cost);
    costs.set(id, cost);
  }
  return [...cost].sort((a, b) => a - b);
}

// Each scenario of group 7 (the grand tours, and room-door-ahead-free) runs to its end twice with the same checksum (the
// march is deterministic over a route through every terrain), has a baseline entry (but those in `NO_BASELINE`), keeps the rules every
// scenario keeps and meets its thresholds (`TOUR`)
it.each(SCENARIOS.filter(s => s.step === 7).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  const cost: number[] = [];
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id), cost));
  costs.set(sc.id, cost);
}, 3_600_000);

// The step budget with 549 units on the grand tour (`BUDGET`)
it('grand-tour keeps the step budget', async () => {
  const tour = await costOf('grand-tour'), open = await costOf('arrive-line');
  const at = (a: number[], q: number): number => a[Math.min(a.length - 1, Math.floor(a.length * q))];
  const mean = tour.reduce((s, v) => s + v, 0) / tour.length, median = at(tour, 0.5), p99 = at(tour, 0.99), worst = tour[tour.length - 1];
  console.log(`grand-tour step cost, ms: median ${median.toFixed(2)}, mean ${mean.toFixed(2)}, p99 ${p99.toFixed(2)}, costliest ${worst.toFixed(2)}; open ground median ${at(open, 0.5).toFixed(2)}`);
  expect(median, 'median step').toBeLessThanOrEqual(BUDGET.medianMs);
  expect(median / at(open, 0.5), 'median step against open ground').toBeLessThanOrEqual(BUDGET.medianOverOpen);
  expect(mean, 'mean step').toBeLessThanOrEqual(BUDGET.meanMs);
  expect(p99, '99th percentile of the steps').toBeLessThanOrEqual(BUDGET.p99Ms);
  expect(worst, 'costliest step').toBeLessThanOrEqual(BUDGET.worstMs);
}, 3_600_000);

// The replay page computes a run in the background and takes the metrics so far every `SNAP` steps: taking them must
// stay a small part of the computing however long the run has gone on, or the replay catches up with the run and
// stands still (a search per unit over the grand tour's long winding map grows with the run). Both times are of this
// machine at this moment, so their ratio holds on a busy one
it('grand-tour: the metrics so far stay cheap to take all along the run', async () => {
  const run = new Run(SCENARIOS.find(s => s.id === 'grand-tour')!, { record: true });
  let steps = 0, taking = 0, late = 0, lateSteps = 0;
  while (!run.done) {
    let t = performance.now();
    run.step();
    const step = performance.now() - t;
    steps += step;
    if (run.tick > 9000) lateSteps += step;
    if (run.tick % SNAP === 0) {
      t = performance.now();
      run.metrics();
      const took = performance.now() - t;
      taking += took;
      if (run.tick > 9000) late += took;
    }
    if (run.tick % 600 === 0) await breathe();
  }
  console.log(`grand-tour: steps ${(steps / 1000).toFixed(1)} s, metrics every ${SNAP} steps ${(taking / 1000).toFixed(1)} s`);
  expect(taking, 'taking the metrics against stepping, whole run').toBeLessThanOrEqual(BUDGET.snapShare * steps);
  expect(late, 'taking the metrics against stepping, from 300 s on').toBeLessThanOrEqual(BUDGET.snapShare * lateSteps);
}, 3_600_000);

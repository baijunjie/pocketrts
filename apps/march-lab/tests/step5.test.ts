import { CELL } from '@pocketrts/grid-demo/map';
import { expect, it } from 'vitest';
import { Run } from '../src/runner.js';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { checkThresholds } from './thresholds.js';

// Each scenario of scattered obstacles (group 5) runs to its end deterministically and has a baseline entry; the
// porous-ground ones meet the `STEP1` thresholds (the column stays whole among scattered obstacles)
it.each(SCENARIOS.filter(s => s.step === 5).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc));
}, 600_000);

// The two pillars at x = 43..44 leave eleven cells between them. Even the files pushed out by the preceding
// pillars have room to come back through that gap. Check the actual walks throughout the crossing.
it('brings both wings back between the last two pillars', () => {
  const run = new Run(SCENARIOS.find(s => s.id === 'pillars')!);
  const { ux, uy } = run.sim, crossed = new Set<number>(), outside = new Set<number>();
  while (!run.done) {
    run.step();
    for (let i = 0; i < run.N; i++) {
      if (ux[i] < 43 * CELL || ux[i] >= 45 * CELL) continue;
      crossed.add(i);
      if (uy[i] < 20 * CELL || uy[i] >= 31 * CELL) outside.add(i);
    }
  }
  expect(crossed.size).toBe(run.N);
  expect(outside.size).toBe(0);
}, 600_000);

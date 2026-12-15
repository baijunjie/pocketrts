import { expect, it } from 'vitest';
import type { Metrics } from '../src/metrics.js';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { FASTER, NO_BASELINE, checkThresholds } from './thresholds.js';

const done = new Map<string, Metrics>();

// Each scenario of openings close together (group 6) runs to its end deterministically, has a baseline entry (but
// those in `NO_BASELINE`), keeps the rules every scenario keeps and meets its thresholds of openings close
// together (`GATES`)
it.each(SCENARIOS.filter(s => s.step === 6).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  const m = await checkScenario(sc, !NO_BASELINE.includes(sc.id));
  done.set(sc.id, m);
  checkThresholds(sc.id, m);
}, 600_000);

// Through openings close together the army stands sooner than through the one opening alone
it.each(FASTER)('%s is through sooner than %s', (near, one, share) => {
  expect(done.get(near)!.finishS).toBeLessThanOrEqual(share * done.get(one)!.finishS);
});

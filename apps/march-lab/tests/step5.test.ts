import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { checkThresholds } from './thresholds.js';

// Each scenario of scattered obstacles (group 5) runs to its end deterministically and has a baseline entry; the
// porous-ground ones meet the `STEP1` thresholds (the column stays whole among scattered obstacles)
it.each(SCENARIOS.filter(s => s.step === 5).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc));
}, 600_000);

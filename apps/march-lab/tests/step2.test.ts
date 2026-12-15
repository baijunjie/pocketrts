import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { NO_BASELINE, checkThresholds } from './thresholds.js';

// Each turning-back scenario (group 2) runs to its end deterministically, has a baseline entry and keeps the rules
// every scenario keeps
it.each(SCENARIOS.filter(s => s.step === 2).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id)));
}, 600_000);

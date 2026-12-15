import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { NO_BASELINE, checkThresholds } from './thresholds.js';

// Each scenario of cohesion and units standing apart (group 3) runs to its end deterministically, has a baseline
// entry (but those in `NO_BASELINE`), keeps the rules every scenario keeps and meets its thresholds of
// gathering
it.each(SCENARIOS.filter(s => s.step === 3).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id)));
}, 600_000);

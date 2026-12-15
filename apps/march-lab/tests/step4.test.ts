import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { NO_BASELINE, checkThresholds } from './thresholds.js';

// Each scenario of narrow places (group 4) runs to its end deterministically, has a baseline entry (but those added
// later, `NO_BASELINE`), keeps the rules every scenario keeps and meets its thresholds of queueing (`QUEUE`)
it.each(SCENARIOS.filter(s => s.step === 4).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id)));
}, 600_000);

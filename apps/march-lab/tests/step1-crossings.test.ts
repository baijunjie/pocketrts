import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { NO_BASELINE, checkThresholds } from './thresholds.js';

const bend = (id: string): boolean => id.startsWith('bend') || id === 'demo-corridor';

// Each scenario of narrow crossings and arrival (group 1) runs to its end deterministically, has a baseline entry
// (but those in `NO_BASELINE`) and meets its `STEP1` thresholds
it.each(SCENARIOS.filter(s => s.step === 1 && !bend(s.id)).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id)));
}, 600_000);

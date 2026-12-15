import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { checkThresholds } from './thresholds.js';

const bend = (id: string): boolean => id.startsWith('bend') || id === 'demo-corridor';

// Each bend scenario (group 1) runs to its end deterministically, has a baseline entry and meets its `STEP1`
// thresholds
it.each(SCENARIOS.filter(s => s.step === 1 && bend(s.id)).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc));
}, 600_000);

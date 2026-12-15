import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { NO_BASELINE, checkThresholds } from './thresholds.js';

// Speed changes from the game: slow ground under part of the column, a class of units slowed and restored, the whole
// map slowed and restored. Each runs to its end deterministically and keeps its thresholds
it.each(SCENARIOS.filter(s => s.step === 8).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, !NO_BASELINE.includes(sc.id)));
}, 600_000);

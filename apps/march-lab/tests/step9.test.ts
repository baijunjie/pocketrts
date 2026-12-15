import { it } from 'vitest';
import { SCENARIOS } from '../src/scenarios.js';
import { checkScenario } from './run.js';
import { checkThresholds } from './thresholds.js';

// What the column cannot keep clear of (a pillar at the edge of its way, a stub of wall in a corridor, a wall end
// just before the goal): one end of its rows meets the obstacle. Each runs to its end deterministically and keeps
// its thresholds (no baseline entry: measured on the rebuilt march only)
it.each(SCENARIOS.filter(s => s.step === 9).map(s => [s.id, s] as const))('%s', async (_, sc) => {
  checkThresholds(sc.id, await checkScenario(sc, false));
}, 600_000);

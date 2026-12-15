/**
 * Writes `baseline.json`: every scenario's metrics on the current march. Runs only with `--mode baseline`
 * (`pnpm --filter @pocketrts/march-lab baseline`); a plain test run skips it.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, it } from 'vitest';
import type { Metrics } from '../src/metrics.js';
import { Run } from '../src/runner.js';
import { SCENARIOS } from '../src/scenarios.js';
import { breathe } from './run.js';

describe.runIf(import.meta.env.MODE === 'baseline')('baseline', () => {
  const scenarios: Record<string, Metrics> = {};
  it.each(SCENARIOS.map(s => [s.id, s] as const))('%s', async (_, sc) => {
    await breathe();
    scenarios[sc.id] = new Run(sc).runToEnd();
  }, 600_000);
  afterAll(() => {
    if (Object.keys(scenarios).length !== SCENARIOS.length) return;
    const file = fileURLToPath(new URL('../baseline.json', import.meta.url));
    const note = 'Metrics of every scenario on the march as it stood when written; regenerate with pnpm --filter @pocketrts/march-lab baseline. msPerTick depends on the machine.';
    writeFileSync(file, `${JSON.stringify({ note, scenarios }, null, 1)}\n`);
  });
});

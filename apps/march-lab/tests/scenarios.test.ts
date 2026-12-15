import { expect, it } from 'vitest';
import current from '../current.json';
import { SCENARIOS } from '../src/scenarios.js';

const recorded = (current as unknown as { scenarios: Record<string, unknown> }).scenarios;

// Every scenario is run by one of the group files (`step1-*.test.ts` to `step9.test.ts`), which hold its checksum to
// the one `current.json` records, so `current.json` has to know every scenario and nothing else
it('every scenario is in one of the groups the tests run, and current.json records exactly the scenarios there are', () => {
  for (const sc of SCENARIOS) expect(Number.isInteger(sc.step) && sc.step >= 1 && sc.step <= 9, `${sc.id} in group ${sc.step}`).toBe(true);
  expect(Object.keys(recorded).sort()).toEqual(SCENARIOS.map(s => s.id).sort());
});

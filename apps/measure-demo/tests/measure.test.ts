import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { findNondeterminism } from '../../../packages/determinism/src/guard.js';
import { report } from '../measure.js';

it('compares like routes in seed order and preserves identical runs', () => {
  const same = report(8, 2);
  expect(same.saved).toEqual({ n: 8, mean: 0, standardError: 0 });
  for (const row of same.rows) expect(row.baseline).toBe(row.trial);
  const fast = report(32, 4);
  expect(fast.rows.slice(0, 8).map(r => [r.seed, r.baseline])).toEqual(same.rows.map(r => [r.seed, r.baseline]));
  expect(fast.rows.every(r => r.trial < r.baseline)).toBe(true);
  expect(report(4, 1).saved.mean).toBeLessThan(0);
});

it('keeps simulation inputs deterministic', () => {
  expect(findNondeterminism(readFileSync(new URL('../measure.ts', import.meta.url), 'utf8'))).toEqual([]);
});

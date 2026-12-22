import { expect, it } from 'vitest';
import { pairedDifference, runBatch, runBatches, statistics, type Scenario } from '../src/index.js';

const worker = new URL('./worker.mjs', import.meta.url);
const scenario: Scenario<number, { seed: number; fuel: number }, [number, number, boolean]> = {
  create: (fuel, seed) => ({ seed, fuel }),
  advance(s) { s.fuel--; },
  finished: s => s.fuel <= 0,
  sample: (s, steps, done) => [s.seed, steps, done],
};

it('merges real child processes by job and seed position, including repeats and empty jobs', async () => {
  const jobs = [3, 5, 0, 1].map(job => ({ job, maxSteps: 3, seeds: job === 1 ? [] : [5, 7, 5, 0, -1] }));
  const expected = jobs.map(j => runBatch(scenario, j));
  expect(expected[0][0]).toEqual([5, 3, true]);
  expect(expected[1][0]).toEqual([5, 3, false]);
  expect(expected[2][0]).toEqual([5, 0, true]);
  for (const workers of [1, 3]) expect(await runBatches(worker, jobs, { workers, batchSize: 2 })).toEqual(expected);
});

it('rejects failed batches and premature exits', async () => {
  for (const job of ['fail', 'exit']) {
    await expect(runBatches(worker, [{ job, seeds: [1, 2], maxSteps: 0 }], { workers: 1, batchSize: 1 }))
      .rejects.toThrow(job === 'exit' ? /exited/ : /invalid scenario/);
  }
});

it('measures paired differences without treating correlated outcomes as independent', () => {
  expect(pairedDifference([7, 12], [4, 9])).toEqual({ n: 2, mean: 3, standardError: 0 });
  expect(statistics([1, 3])).toEqual({ n: 2, mean: 2, standardError: 1 });
  expect(() => statistics([])).toThrow(RangeError);
  expect(() => pairedDifference([1], [])).toThrow(RangeError);
});

it('rejects missing seeds and samples instead of skipping runs', () => {
  expect(() => statistics(Array(2))).toThrow(RangeError);
  expect(() => runBatch(scenario, { job: 2, seeds: Array(2), maxSteps: 3 })).toThrow(RangeError);
});

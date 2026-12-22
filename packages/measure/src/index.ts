import { poolFor, type PoolOptions } from './pool.ts';
import { validate } from './validate.ts';
export type { PoolOptions } from './pool.ts';

export interface Scenario<Job, State, Sample> {
  create(job: Job, seed: number): State;
  advance(state: State): void;
  finished(state: State, steps: number): boolean;
  sample(state: State, steps: number, finished: boolean): Sample;
}

export interface Batch<Job> {
  job: Job;
  seeds: readonly number[];
  maxSteps: number;
}

/** Check the initial state and every completed step, including the last permitted one. */
export function runBatch<J, S, T>(scenario: Scenario<J, S, T>, batch: Batch<J>): T[] {
  validate(batch);
  return batch.seeds.map(seed => {
    const state = scenario.create(batch.job, seed);
    let steps = 0;
    while (true) {
      const done = scenario.finished(state, steps);
      if (done || steps === batch.maxSteps) return scenario.sample(state, steps, done);
      scenario.advance(state);
      steps++;
    }
  });
}

/** Call once in the game's Node worker entry. Use plain data supported by advanced Node IPC. */
export function serveBatches<J, S, T>(scenario: Scenario<J, S, T>): void {
  if (!process.send) throw new Error('serveBatches requires a forked process with IPC');
  process.on('message', (batch: Batch<J> & { requestId?: number }) => {
    const { requestId } = batch;
    try {
      process.send!({ requestId, samples: runBatch(scenario, batch) });
    } catch (error) {
      const cause = error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : undefined;
      process.send!({ requestId, error: String(error), cause });
    }
  });
}

/** One-shot runner also accepts workers built with the original untagged IPC protocol. */
export async function runBatches<J, T>(worker: URL, jobs: readonly Batch<J>[], options: PoolOptions): Promise<T[][]> {
  const pool = poolFor<J, T>(worker, options, false);
  try {
    return await pool.run(jobs);
  } finally {
    await pool.close();
  }
}

export interface Statistics { n: number; mean: number; standardError: number }

export function statistics(values: readonly number[]): Statistics {
  if (!values.length) throw new RangeError('values must not be empty');
  let n = 0, mean = 0, sum = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) throw new RangeError('values must be finite numbers');
    const delta = value - mean;
    mean += delta / ++n;
    sum += delta * (value - mean);
  }
  return { n, mean, standardError: n === 1 ? 0 : Math.sqrt(sum / (n - 1) / n) };
}

/** Pair by position. Use identical seed sequences. */
export function pairedDifference(a: readonly number[], b: readonly number[]): Statistics {
  if (a.length !== b.length) throw new RangeError('a and b must have equal lengths');
  return statistics(a.map((v, i) => v - b[i]));
}

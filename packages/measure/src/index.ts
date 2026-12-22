import { fork, type ChildProcess } from 'node:child_process';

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

function validate<Job>(batch: Batch<Job>): void {
  if (!Number.isSafeInteger(batch.maxSteps) || batch.maxSteps < 0) throw new RangeError('maxSteps must be a nonnegative integer');
  for (const seed of batch.seeds) if (!Number.isSafeInteger(seed)) throw new RangeError('seeds must be safe integers');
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
  process.on('message', (batch: Batch<J>) => {
    try {
      process.send!({ samples: runBatch(scenario, batch) });
    } catch (error) {
      process.send!({ error: String(error) });
    }
  });
}

export interface PoolOptions {
  workers: number;
  batchSize: number;
  /** Optional per-chunk deadline including worker startup. Default no deadline. */
  timeoutMs?: number;
}

/** One outstanding request per child. Output positions belong to the inputs, independent of completion order. */
export async function runBatches<J, T>(worker: URL, jobs: readonly Batch<J>[], options: PoolOptions): Promise<T[][]> {
  const { workers, batchSize, timeoutMs } = options;
  if (![workers, batchSize].every(v => Number.isSafeInteger(v) && v > 0)) {
    throw new RangeError('workers and batchSize must be positive integers');
  }
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)) {
    throw new RangeError('timeoutMs must be an integer in 1..2147483647');
  }
  const results = jobs.map(j => new Array<T>(j.seeds.length));
  const chunks: { job: number; start: number }[] = [];
  jobs.forEach((batch, job) => {
    validate(batch);
    for (let start = 0; start < batch.seeds.length; start += batchSize) chunks.push({ job, start });
  });
  const children: ChildProcess[] = [];
  let next = 0;
  function runChild(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = fork(worker, [], { serialization: 'advanced', execArgv: [] });
      children.push(child);
      let timer: NodeJS.Timeout | undefined;
      let index: number, count: number;
      function fail(error: Error): void {
        clearTimeout(timer);
        reject(error);
      }
      function send(): void {
        index = next++;
        if (index >= chunks.length) return resolve();
        const { job, start } = chunks[index], batch = jobs[job];
        const seeds = batch.seeds.slice(start, start + batchSize);
        count = seeds.length;
        if (timeoutMs !== undefined) timer = setTimeout(() => fail(new Error('measurement worker timed out')), timeoutMs);
        try {
          child.send({ ...batch, seeds }, error => { if (error) fail(error); });
        } catch (error) { fail(error as Error); }
      }
      child.on('error', fail);
      child.on('exit', code => fail(new Error(`measurement worker exited (${code})`)));
      child.on('message', (reply: { samples?: T[]; error?: string }) => {
        clearTimeout(timer);
        if (!Array.isArray(reply?.samples) || reply.samples.length !== count) {
          return fail(new Error(reply?.error ?? 'invalid measurement worker reply'));
        }
        const { job, start } = chunks[index];
        reply.samples.forEach((value, i) => { results[job][start + i] = value; });
        send();
      });
      send();
    });
  }
  try {
    await Promise.all(Array.from({ length: Math.min(workers, chunks.length) }, runChild));
    return results;
  } finally {
    for (const child of children) child.kill();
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

import { expect, it } from 'vitest';
import { createPool } from '../src/kit.js';

const worker = new URL('./pool-worker.mjs', import.meta.url);
const options = { workers: 2, batchSize: 4 };
const batch = (job: string, seeds = [3, 5, 5, 6, 9, -1, 2, 3]) => ({ job, seeds, maxSteps: 3 });

it('reuses two real workers for eight waves and concurrent requests, then reaps both', async () => {
  const pool = createPool<string, [number, string, number]>(worker, options);
  const pids = new Set<number>();
  async function wave(job: string) {
    const [out, empty] = await pool.run([batch(job), batch(job, [])]);
    expect(empty).toEqual([]);
    expect(out.map(([pid, name, seed]) => {
      pids.add(pid);
      return [name, seed];
    })).toEqual(batch(job).seeds.map(seed => [job, seed]));
  }
  try {
    for (let i = 0; i < 8; i++) await wave(String(i));
    expect(pids.size).toBe(2);
    await expect(pool.run([batch('bad', [NaN])])).rejects.toThrow(RangeError);
    await Promise.all([wave('a'), pool.run([]), wave('b'), wave('c')]);
    expect(pids.size).toBe(2);
  } finally {
    await pool.close();
  }
  for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);
});

it.each(['short', 'sparse', 'late', 'hang', 'exit', 'fail'])('aborts queued work after %s', async job => {
  const real = job === 'exit' || job === 'fail';
  const pool = createPool(real ? new URL('./worker.mjs', import.meta.url) : worker,
    { workers: 1, batchSize: 1, timeoutMs: job === 'hang' ? 100 : 5000 });
  const result = await Promise.allSettled([pool.run([batch(job)]), pool.run([batch('next')])]);
  expect(result.map(r => r.status)).toEqual(['rejected', 'rejected']);
  expect(String((result[0] as PromiseRejectedResult).reason)).toMatch(
    real ? /exited|invalid scenario/ : job === 'hang' ? /timed out/ : /invalid measurement/);
  await pool.close();
  await expect(pool.run([])).rejects.toThrow(/closed/);
});

it('cancels in-flight and queued chunks without waiting for a reply or a timeout', async () => {
  const pool = createPool(worker, options);
  const runs = [pool.run([batch('hang')]), pool.run([batch('other')])];
  const done = pool.close();
  expect(pool.close()).toBe(done);
  await Promise.all(runs.map(run => expect(run).rejects.toThrow(/closed/)));
  await done;
});

it('isolates a job that cannot be serialized from other requests', async () => {
  const pool = createPool<unknown, [number, string, number]>(worker, { ...options, batchSize: 1 });
  try {
    const good = pool.run([batch('good', [1])]);
    const bad = pool.run([{ ...batch('bad'), job: { f() {} } }]);
    const results = await Promise.allSettled([good, bad]);
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect((await pool.run([batch('again')]))[0].map(v => v[2])).toEqual(batch('').seeds);
  } finally {
    await pool.close();
  }
});

it('keeps the shutdown cause and the worker stack', async () => {
  const pool = createPool(new URL('./worker.mjs', import.meta.url), options);
  try {
    await expect(pool.run([batch('fail')])).rejects.toMatchObject({
      cause: { name: 'Error', stack: expect.stringContaining('worker.mjs') },
    });
    await expect(pool.run([])).rejects.toMatchObject({ cause: { message: expect.stringContaining('invalid scenario') } });
  } finally {
    await pool.close();
  }
});

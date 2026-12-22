import { createPool } from '@pocketrts/measure/kit';
import { serveBatches } from '@pocketrts/measure/core';
import { courier, summarize } from './measure.ts';

if (process.send) {
  serveBatches(courier);
} else {
  const pool = createPool<number, number>(new URL(import.meta.url), {
    workers: 2, batchSize: 4, execArgv: ['--experimental-strip-types', '--conditions=@pocketrts/source'],
  });
  try {
    const reports: ReturnType<typeof summarize>[] = [];
    for (const count of [4, 8, 16, 32]) {
      const seeds = Array.from({ length: count }, (_, i) => i + 1);
      const times = await pool.run([1, 2, 3, 4, 5, 6].map(job => ({ job, seeds, maxSteps: 500 })));
      times.forEach((trial, i) => reports.push(summarize(seeds, i + 1, times[1], trial)));
    }
    console.log(JSON.stringify(reports));
  } finally {
    await pool.close();
  }
}

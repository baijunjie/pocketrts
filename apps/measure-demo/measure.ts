import { pairedDifference, runBatch, statistics, type Scenario } from '@pocketrts/measure/core';

// Each seed fixes the length of the road and its flooded section for both couriers.
interface Run { distance: number; road: number; flood: number; speed: number }
export const courier: Scenario<number, Run, number> = {
  create(speed, seed) {
    return { speed, distance: 0, road: 480 + seed * 73 % 160, flood: 60 + seed * 59 % 170 };
  },
  advance(run) {
    const inWater = run.distance >= 150 && run.distance < 150 + run.flood;
    run.distance += inWater ? run.speed : 6;
  },
  finished: run => run.distance >= run.road,
  sample(_run, steps, finished) {
    if (!finished) throw new Error('Courier did not finish within the step limit');
    return steps;
  },
};

export function report(count: number, speed: number) {
  const seeds = Array.from({ length: count }, (_, i) => i + 1);
  const run = (job: number) => runBatch(courier, { job, seeds, maxSteps: 500 });
  const baseline = run(2), trial = run(speed);
  return summarize(seeds, speed, baseline, trial);
}

export function summarize(seeds: number[], speed: number, baseline: number[], trial: number[]) {
  return {
    speed, count: seeds.length, baseline: statistics(baseline).mean, trial: statistics(trial).mean,
    saved: pairedDifference(baseline, trial),
    rows: seeds.map((seed, i) => ({ seed, baseline: baseline[i], trial: trial[i] })),
  };
}

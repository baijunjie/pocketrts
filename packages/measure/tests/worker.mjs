import { serveBatches } from '../src/index.ts';

serveBatches({
  create(job, seed) {
    if (job === 'exit') process.exit(1);
    if (job === 'fail') throw new Error('invalid scenario');
    return { seed, fuel: job };
  },
  advance(s) { s.fuel--; },
  finished(s) { return s.fuel <= 0; },
  sample(s, steps, done) { return [s.seed, steps, done]; },
});

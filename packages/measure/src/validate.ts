import type { Batch } from './index.js';

export function validate<Job>(batch: Batch<Job>): void {
  if (!Number.isSafeInteger(batch.maxSteps) || batch.maxSteps < 0) throw new RangeError('maxSteps must be a nonnegative integer');
  for (const seed of batch.seeds) if (!Number.isSafeInteger(seed)) throw new RangeError('seeds must be safe integers');
}

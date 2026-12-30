/** Inputs for one scheduling decision. The caller owns elapsed time and caps its backlog. */
export interface StepBatchOptions {
  /** Whole ticks available, excluding work already submitted. */
  pendingSteps: number;
  /** Fixed duration of a tick in milliseconds. */
  tickMs: number;
  /** Recent cost per tick in milliseconds, e.g. SimClient.simMs (0 before the first sample). */
  simMs: number;
  /** Short batch size in ticks. Omit to take all pending steps without refilling. */
  shortSteps?: number;
  /** Whether the previous batch left a backlog in short batches. Initially false. */
  draining?: boolean;
  /** The first step carries a command awaiting a reply. Defaults to false. */
  needsReply?: boolean;
}

export interface StepBatchPlan {
  /** Steps to submit together. */
  steps: number;
  /** Carry into the next decision after submitting this batch in full. */
  draining: boolean;
  /** This batch may start immediately on a simulation reply if the caller permits it. */
  canRefill: boolean;
}

/**
 * Plan one fixed-step batch without taking commands or spending time. Discard the plan if the
 * session is busy or the caller defers it. A deferred refill never commits the next draining state.
 */
export function planStepBatch(options: StepBatchOptions): StepBatchPlan {
  const { pendingSteps, tickMs, simMs, shortSteps, draining = false, needsReply = false } = options;
  if (typeof pendingSteps !== 'number') throw new TypeError('pendingSteps must be a number');
  if (typeof tickMs !== 'number') throw new TypeError('tickMs must be a number');
  if (typeof simMs !== 'number') throw new TypeError('simMs must be a number');
  if (!Number.isSafeInteger(pendingSteps) || pendingSteps < 0) throw new RangeError('pendingSteps must be a non-negative safe integer');
  if (!Number.isFinite(tickMs) || tickMs <= 0) throw new RangeError('tickMs must be finite and positive');
  if (!Number.isFinite(simMs) || simMs < 0) throw new RangeError('simMs must be finite and non-negative');
  if (shortSteps === undefined) return { steps: pendingSteps, draining: false, canRefill: false };
  if (typeof shortSteps !== 'number') throw new TypeError('shortSteps must be a number');
  if (!Number.isSafeInteger(shortSteps) || shortSteps < 1) throw new RangeError('shortSteps must be a positive safe integer');

  // Enter at the cost of one tick. While catching up, leave only when a whole short batch fits
  // below that budget, so a slightly faster sample cannot release the entire backlog at once.
  const short = simMs >= tickMs || (draining && simMs * shortSteps >= tickMs);
  const steps = short ? Math.min(pendingSteps, needsReply ? 1 : shortSteps) : pendingSteps;
  return {
    steps,
    draining: steps < pendingSteps,
    // Even a command awaiting a reply leaves a partial batch to the main loop.
    canRefill: short && pendingSteps >= shortSteps,
  };
}

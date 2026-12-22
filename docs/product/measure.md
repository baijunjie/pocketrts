# Headless simulation measurement

`@pocketrts/measure` is a standalone Node.js package. The game supplies the scenario, jobs, seed lists and metrics. No browser package requires it.

## Running batches

`runBatch(scenario, batch)` runs synchronously. For each seed, `create(job, seed)` supplies fresh state. `finished(state, steps)` runs at step zero and after each `advance(state)`, including the final allowed step. At completion or `maxSteps`, `sample(state, steps, finished)` runs once with the actual completion flag. A zero-step batch still checks and samples the initial state. Seeds must be safe integers and `maxSteps` a nonnegative safe integer, otherwise the call throws `RangeError`.

`runBatches(worker, jobs, options)` returns a promise of one sample array per job. The worker URL must identify a Node entry point calling `serveBatches(scenario)` once with a forked IPC channel. Calling it without IPC throws `Error`. Job data and samples must support Node's advanced IPC serialization. A worker may handle multiple chunks, so each run must be independent of earlier runs.

- `workers` and `batchSize` are positive safe integers bounding child count and seeds per chunk. Optional `timeoutMs` is an integer from 1 through 2,147,483,647 per chunk, including first startup. The default has no deadline. Invalid options or batches reject with `RangeError`.
- Output preserves job and seed positions, including repeated seeds and empty lists, regardless of worker count or completion order. Worker errors, premature exit, timeout and malformed or wrong-length replies reject the run. The pool stops its children on success or failure.

## Statistics

`statistics(values)` returns `n`, arithmetic `mean` and `standardError` (sample standard deviation divided by √n, zero for a single sample). Empty or nonfinite samples throw `RangeError`. `pairedDifference(a, b)` reports the same statistics for `a[i] - b[i]`. Unequal lengths throw `RangeError`. The caller matches the seed sequence in both lists.

# Headless simulation measurement

`@pocketrts/measure` is a standalone Node.js package. The game supplies the scenario, jobs, seed lists and metrics. The package root and `@pocketrts/measure/core` expose the same batch and statistics functions. Use `@pocketrts/measure/kit` to keep workers between calls.

## Running batches

`runBatch(scenario, batch)` runs synchronously. For each seed, `create(job, seed)` supplies fresh state. `finished(state, steps)` runs at step zero and after each `advance(state)`, including the final allowed step. At completion or `maxSteps`, `sample(state, steps, finished)` runs once with the actual completion flag. A zero-step batch still checks and samples the initial state. Seeds must be safe integers and `maxSteps` a nonnegative safe integer, otherwise the call throws `RangeError`.

`runBatches(worker, jobs, options)` returns a promise of one sample array per job. The worker URL must identify a Node entry point calling `serveBatches(scenario)` once with a forked IPC channel. Calling it without IPC throws `Error`. Job data and samples must support Node's advanced IPC serialization. A worker may handle multiple chunks, so each run must be independent of earlier runs.

- `workers` and `batchSize` are positive safe integers bounding child count and seeds per chunk. Optional `timeoutMs` is an integer from 1 through 2,147,483,647 per chunk, including first startup. The default has no deadline. Invalid options or batches reject with `RangeError`.
- Output preserves job and seed positions, including repeated seeds and empty lists, regardless of worker count or completion order. Worker errors, premature exit, timeout and malformed or wrong-length replies reject the run. This one-shot runner waits for its children to close on success or failure. It accepts workers that reply without request ids.

## Reusing workers

`createPool(worker, options)` returns a pool with `run(jobs)` and `close()`. It uses the same batch format, ordering and limits as `runBatches`. Both runners accept `execArgv` for Node worker flags, defaulting to an empty list. Invalid pool options throw `RangeError` at construction. Invalid seeds or step limits reject just that `run` with `RangeError` before any of its work is queued.

- Workers start on demand and stay available between calls. Overlapping calls share one queue and one worker limit. Each promise returns its own results in input order. An empty call resolves to `[]` and a job without seeds yields an empty row. Neither needs a worker.
- If sending a job to a connected worker fails synchronously during serialization, only that `run` rejects. Its remaining queued chunks are skipped. Chunks already sent can still finish, and other runs can keep using the pool.
- The timeout runs from dispatch of each chunk, excluding time in the queue. The worker must echo the chunk's request id, as `serveBatches` does. A worker or IPC failure, unexpected exit or disconnect, timeout, unsolicited or mismatched reply, or sample array with holes or the wrong length closes the pool and rejects every outstanding call. Retrying requires a new pool. When `serveBatches` catches an `Error`, the rejection’s `cause` carries the worker’s error name, message and stack if available.
- `close()` immediately rejects queued and running calls with `Error`, stops the children and returns a promise that resolves once they have all closed. Repeated calls return the same promise, including after a failure. Further calls to `run` reject with `Error`, even for an empty list. The rejection’s `cause` is the error that first closed the pool. To finish all work, await the wanted results before closing.

## Statistics

`statistics(values)` returns `n`, arithmetic `mean` and `standardError` (sample standard deviation divided by √n, zero for a single sample). Empty or nonfinite samples throw `RangeError`. `pairedDifference(a, b)` reports the same statistics for `a[i] - b[i]`. Unequal lengths throw `RangeError`. The caller matches the seed sequence in both lists.

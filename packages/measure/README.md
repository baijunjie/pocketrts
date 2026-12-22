# @pocketrts/measure

Run repeatable, headless simulation batches in Node.js. The game supplies the simulation and chooses what to measure. This development tool uses Node.js child processes and has no runtime package dependencies.

Explore [paired runs in the courier demo](../../apps/measure-demo) or generate the same results locally with Node.js.

## Interface

| Name | Purpose |
| --- | --- |
| `Scenario` | Define how to create, advance, stop and sample one simulation. |
| `Batch` | Group seeds for a job under a common step limit. |
| `runBatch` | Run a batch in the current process and collect samples in seed order. |
| `serveBatches` | Connect a game's worker entry point to the batch runner. |
| `runBatches`, `PoolOptions` | Distribute batches across worker processes and restore the original job and seed order. |
| `statistics`, `Statistics` | Summarize samples by count, mean and standard error. |
| `pairedDifference` | Summarize differences between corresponding samples from two runs. |

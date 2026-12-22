# @pocketrts/measure

Run repeatable, headless simulation batches in Node.js. The game supplies the simulation and chooses what to measure. This development tool uses Node.js child processes and has no runtime package dependencies.

Explore [paired runs in the courier demo](../../apps/measure-demo) or generate the same results locally with Node.js.

## Interface

- **Core** — `@pocketrts/measure/core` and `@pocketrts/measure` expose the same scenario runner, one-off worker batches and statistics.
- **Kit** — `@pocketrts/measure/kit` manages a shared pool of child processes for repeated or concurrent runs.

| Name | Purpose |
| --- | --- |
| `Scenario` | Define how to create, advance, stop and sample one simulation. |
| `Batch` | Group seeds for a job under a common step limit. |
| `runBatch` | Run a batch in the current process and collect samples in seed order. |
| `serveBatches` | Connect a game's worker entry point to the batch runner. |
| `runBatches`, `PoolOptions` | Distribute one run across worker processes and restore the original job and seed order. |
| `createPool`, `Pool` (Kit) | Queue batches with `run` and release the reusable workers with `close`. |
| `statistics`, `Statistics` | Summarize samples by count, mean and standard error. |
| `pairedDifference` | Summarize differences between corresponding samples from two runs. |

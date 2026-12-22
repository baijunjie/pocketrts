# @pocketrts/measure-demo

Compare two couriers on identical seeded routes with [`@pocketrts/measure`](../../packages/measure). Each seed fixes the road length and the extent of flooding. The couriers differ only in their speed through water.

1. Set **Trial speed in water** to **2** to match the baseline. Both couriers take the same number of ticks on every route.
2. Raise the speed, change **Routes** and compare the mean arrival times and the standard error of the paired differences.
3. Expand **Inspect paired arrival times in ticks** to see the results for each seed.

[`apps/measure-demo/measure.ts`](measure.ts) defines the scenario and a synchronous baseline with `runBatch` from `@pocketrts/measure/core`. [`sample.ts`](sample.ts) uses `createPool` from `@pocketrts/measure/kit` to reuse two Node.js workers across four report sizes. [`vite.config.ts`](vite.config.ts) runs that script at development server startup and during the static build. The [browser page](src/main.ts) reads only the resulting table, so it can run on a static host.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/measure-demo dev` there and open the URL Vite prints (default `http://localhost:5189/`).

- `pnpm --filter @pocketrts/measure-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/measure-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/measure-demo preview` serves the static build locally.
- `pnpm --filter @pocketrts/measure-demo sample` runs the batches in Node.js and prints all reports as JSON.
- `pnpm --filter @pocketrts/measure-demo test` checks the seeded comparisons and simulation source.

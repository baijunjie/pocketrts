# @pocketrts/sync-demo

Compare a simulation with its display replica using [`@pocketrts/sync`](../../packages/sync). [`apps/sync-demo/src/main.ts`](src/main.ts) connects a `SnapshotWriter` and a `SnapshotReplica` in the same tab and keeps a separate in-memory save with `@pocketrts/sync/save`.

1. Press **Save map**, then toggle one tile on the **Simulation** map. The replica still shows the original layout.
2. Press **Send changes** twice. The first update carries one byte of array data and the second carries zero. The meter excludes headers and padding.
3. Press **Restore map** to restore the simulation, then **Send full map** to update the replica with all 16 bytes.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/sync-demo dev` there and open the URL Vite prints (default `http://localhost:5187/`).

- `pnpm --filter @pocketrts/sync-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/sync-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/sync-demo preview` serves the static build locally.

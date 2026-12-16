# @pocketrts/march-lab

Developer scenario lab for the column march of [`@pocketrts/grid`](../../packages/grid) (private workspace package, plain TypeScript with Vite, no framework). Each scenario is a map, an army and a script of orders. The lab runs it headless with motion metrics, replays it on a page next to its metrics, and keeps the results of the march before the rebuild in `baseline.json` and those of the march as it stands in `current.json`.

- **Scenarios**: `src/scenarios.ts` defines the scripted scenarios, `src/maps.ts` supplies map-building helpers, and `src/demo-maps.ts` owns six fixed terrain presets and the default spawn for those presets. Each `Scenario` carries a group number `step` (1 to 9: bends and narrow crossings, turning back, cohesion and scattered units, narrow places, obstacles, openings side by side, the grand tours and room-door-ahead-free, speed changes from the game, what the column cannot keep clear of), and the tests of a group are in `tests/step<group>*.test.ts`. Some scenarios have no `baseline.json` entry because they were added after the baseline was taken.
- **Shared code**: the lab imports the simulation, army definitions and `GridMap` from the [grid demo](../grid-demo/README.md). The lab records and draws the replay with the grid demo's `./draw` helpers.
- **Several gates** — [`apps/march-lab/src/scenarios.ts`](src/scenarios.ts) defines `gates-column` (default), `gates-line`, `gates-wedge` and `gates-loose`. Each replays a drag east from the centre of cell (56, 23) on the public demo's Several gates map, counting from (0, 0) at the top left. The lab takes the reference cell and facing from `demoGoal`. The public demo waits for the player to choose a destination.
- **March rules** — The four Several gates replays and the four open-ground `arrival` variants use the default rules. [`Run`](src/runner.ts) applies the 7.5-cell width limit in `Scenario.frontage` to the `columns` list, including `demo-gates` on the lab's own fixed map.
- **Assembly** — By default `Run` keeps the army in one column. Scattered units gather before setting off. A formation change stops the advance while the new ranks assemble, as in `gate-formation-switch`. The `frontStopGo` metric excludes that commanded halt. Scenarios with explicit `Scenario.bodies` let the simulation group nearby units into independent columns and send isolated units to their spots individually.
- **Runner and metrics** (`Run` in `src/runner.ts`; the `Metrics` interface and its tuning constants in `src/metrics.ts`, which document each measure; the replay recording in `src/record.ts`; geometry on the map in `src/geometry.ts`; the ideal route in `src/route.ts`): `Run` steps a scenario to its end (everybody at rest after the last order, or a time limit) and measures every step: finish time against the ideal, the shape and pace of the column, stalls, overlaps, units against walls, throughput through openings, queueing, and a checksum of every unit's position at every step. Two of them, `placeCrossings` and `placeBodyS`, show whether the column's places themselves go round what stands in their way; today's march lays its places over single trees and lets the members step round them, so both are far from zero in the forests, and `PLACE_THROUGH` in `tests/thresholds.ts` holds every scenario to its reading so that neither gets worse unnoticed.
- **Page** (`index.html`, `src/main.ts`, `src/worker.ts`, `src/snap.ts`): pick a scenario, by its family and then its variant (`Scenario.family` and `variant`: the scenarios of a family share one entry; `?s=<id>` opens one); it runs in a worker while the page replays what is computed, with play, pause, stepping, speed, timeline and zoom, overlays of the members' places, the trail and its band, the goal spots and the openings, and a table of the metrics at the replayed step, over the whole run, in `baseline.json` and in `current.json`.
- **Tests** (`tests/`): `tests/run.ts` runs a scenario twice and requires the same checksum both times and the one in `current.json`; `tests/thresholds.ts` holds the pass criteria per group as limits on the metrics, each table commented with why its limits are what they are; `tests/baseline.test.ts` and `tests/current.test.ts` write the two JSON files and are skipped in a plain test run.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/march-lab dev        # http://localhost:5185/ (?s=bend-open-90 opens a scenario)
pnpm --filter @pocketrts/march-lab test       # every scenario headless: deterministic, matching current.json, within its thresholds
pnpm --filter @pocketrts/march-lab current    # rewrite current.json from the current march (SCENARIOS=id,id prints those against the baseline instead)
pnpm --filter @pocketrts/march-lab baseline   # rewrite baseline.json from the current march (not done in the normal course: it is the march before the rebuild)
pnpm --filter @pocketrts/march-lab typecheck
pnpm --filter @pocketrts/march-lab build      # typecheck + static build into dist/
```

The tests take a few minutes. Regenerate `current.json` whenever the march's results change (the tests fail on a checksum that differs from it); `baseline.json` stays the march before the rebuild.

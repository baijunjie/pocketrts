# @pocketrts/grid-demo

Interactive browser demo of [`@pocketrts/grid`](../../packages/grid) (private workspace package, plain TypeScript with Vite, no framework). A large mixed army marching in formation on editable maps.

- Pick one of nine editable preset maps (walls, gates and mud; a fortress built with `ringChain`; a river with bridges and a ford; a boulder field; a winding corridor; a wall with several gates; parallel streets; pillars in the way; open field), or paint walls, or erase: the grid is invalidated and the field recomputed in the background; a cell's cost grows with its nearness to a wall over five cells (from the wall-distance field `chamferDistance` gives), so routes run down the middle of a corridor and round wall ends in a curve. Edits made while the army marches change its route.
- The army is the 549 units of eight classes that the game Pocket War gives its China faction at a population cap of 5000, with the game's radii and speeds scaled to this map's cells (`src/armies.ts`). On every map it starts standing in formation in the west, facing east, and waits for an order; `?map=gates` opens a map directly.
- Tap or click to send the army somewhere (drag to choose the facing at the goal): the army forms ranks (`lineFormation`, as a line, column, wedge or loose line chosen in the Formation select, `formationShape`; changing it while an order stands re-forms the army and carries the order out in the new one; an army still waiting for its first order takes up the new formation where it stands) and marches as an elastic column (the package's march system: `GridGround`, `createMarch`, `updateMarches`, `steerMember`) along the route of one shared flow field (`FlowFields`), bending round corners and folding where the ground is narrow, then falls in on its spots at the goal. A new order while marching turns the column onto the new route (`rerouteMarch`). Units that left the column walk to their spots straight once the line is clear (`lineReach`), otherwise round obstacles by local A* or along the field, and push apart through a bucket grid (`BucketGrid`). A goal the army has no way to ends the march and its units stay where they are; it is ordered there again when the map changes. A colour legend names the unit classes.
- Overlays: flow directions, formation spots, and the march route (`marchTrailAt`) with the band the widest rank fills.

The demo uses the package's default march rules, scaled to its cells with `marchRules(CELL / 32)`. It fits the goal formation clear of walls using a second, flat-cost flow-field layer that is searched on demand and discarded. The demo also moves units with inertia, eases them into their places with a little sway, handles collisions and steers units that have left the column. The grid, costs and presets live in `src/map.ts`, the army in `src/armies.ts`. The units and their walking rules live in `src/sim.ts`, and `src/main.ts` owns the controls, drawing and fixed 30 Hz loop. `src/sim.ts` (`order`, `step`, `marchStep`) is a complete small example of using the march system. The map is small on phone screens; it is easiest to use on a tablet or desktop.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/grid-demo dev        # http://localhost:5181/ (?map=gates opens a preset)
pnpm --filter @pocketrts/grid-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/grid-demo typecheck
pnpm --filter @pocketrts/grid-demo test       # preset regression tests
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.

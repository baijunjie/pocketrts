# @pocketrts/grid-demo

Interactive browser demo of [`@pocketrts/grid`](../../packages/grid) (private workspace package, plain TypeScript with Vite, no framework). A small army on an editable map:

- Pick one of six preset maps (walls, gates and mud; a fortress built with `ringChain`; a river with bridges and a ford; a boulder field; a winding corridor; open field), or paint walls and mud, or erase: the grid is invalidated and the field recomputed in the background; a cell's cost grows with its nearness to a wall over five cells (from the wall-distance field `chamferDistance` gives), so routes run down the middle of a corridor and round wall ends in a curve. Edits made while the army marches change its route.
- Tap or click to send the army somewhere (drag to choose the facing at the goal): the army forms ranks (`lineFormation`, as a line, column, wedge or loose line chosen in the Formation select, `formationShape`; changing it while an order stands re-forms the army and carries the order out in the new one) and marches as an elastic column (the package's march system: `GridGround`, `createMarch`, `updateMarches`, `steerMember`) along the route of one shared flow field (`FlowFields`), bending round corners and folding where the ground is narrow, then falls in on its spots at the goal. A new order while marching turns the column onto the new route (`rerouteMarch`). Units that left the column walk to their spots straight once the line is clear (`lineReach`), otherwise round obstacles by local A* or along the field, and push apart through a bucket grid (`BucketGrid`). A goal the army has no way to ends the march and its units stay where they are; it is ordered there again when the map changes. A colour legend names the unit classes.
- Lower the search budget to watch a flow field spread step by step.
- Local A* between two chosen cells with an adjustable length limit (`LocalPathfinder`).
- Overlays: flow directions, field of view (`stampDisc`), distance to walls (`chamferDistance`), formation spots, and the march route (`marchTrailAt`) with the band the widest rank fills.

The march itself is the package's: the demo is a thin user of it (`RULES` in `src/sim.ts`: `marchRules(CELL / 32, …)` with `flank`, `faceRoute`, `wheel`, `lookClear` and a few more) and adds only what the package leaves to the game: fitting the goal formation clear of walls (shortest ways measured by a flow field over a second, flat-cost layer of `FlowFields` that `src/map.ts` keeps beside the walked ground, searched at once and dropped again), how units that left the column reach their spots, how units move (inertia, easing into a point, a little sway in their places), and keeping units apart. The code is split three ways: `src/map.ts` is the grid (walls, mud, costs, the wall-distance field, edits and the preset maps), `src/sim.ts` the army (orders, driving the march system, the walking rules) and its step, `src/main.ts` the controls, drawing and the loop (a fixed 30 Hz step, drawing on `requestAnimationFrame`). `src/sim.ts` (`order`, `step`, `marchStep`) is a complete small example of using the march system. The map is small on phone screens; it is easiest to use on a tablet or desktop.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/grid-demo dev        # http://localhost:5181
pnpm --filter @pocketrts/grid-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/grid-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.

# @pocketrts/grid-demo

Interactive browser demo of [`@pocketrts/grid`](../../packages/grid) (private workspace package, plain TypeScript with Vite, no framework). A large mixed army marching in formation on five terrain presets.

- Pick a map to see a different part of the march: several gates, parallel streets, a river with two bridges and a ford, a winding corridor, or a boulder field. Routes favour the middle of a passage and curve around wall ends. In narrow passages, the cost of staying near a wall drops even when the passage bends. A short winding route can then beat a long detour.
- The army fields the 549 units of eight classes available to the China faction in Pocket War at a population cap of 5000. [`apps/grid-demo/src/armies.ts`](src/armies.ts) scales their radii and speeds to this grid. The colour legend lists the classes from front to rear.
- Open a map and formation directly with `?map=gates&formation=wedge`. The army waits in the west facing east, with no destination. **Start over** and changing maps clear the order, restore the starting ranks and reset the simulation clock. The clock starts with the first order.
- **Run example route** resets the current map and sends the army to its preset destination with the preset facing. Choose a different formation to compare the same route.
- Click or tap the destination to march there, facing the direction of travel on arrival. To choose the facing, drag more than one cell from the destination in the direction the army should face.
- Drag the progress bar to pause anywhere between the latest order and the end of the march. **Resume** continues from there, and **Replay** returns to the start of the same order. Pick another destination at any point to start a new timeline from the displayed ranks. The clock shows simulated seconds since that click. The bar estimates progress from time elapsed and the remaining distances to the units' spots. It reaches the end once the army is at rest.
- Speed runs the same 30 simulation steps per simulated second at ¼×, ½×, 1× (default), 2×, 4× or 8×. Change speed during a march without restarting it. The demo limits catch-up after a slow frame, so the highest settings depend on the device.
- **Formation** offers Column (default), Line, Wedge and Loose. Before the first order, changing formation rearranges the army at the start. Changing formation on the move halts the advance while the units take their new places. The clock keeps running and the army resumes the same order once the ranks form up.
- The army marches at the pace of its slowest unit. It keeps its formation on open ground, closes gaps on tight bends and in passages, and spreads out as space opens up. A small correction lets the march continue. On a sharp turn or reversal, the column stops. Each member moves to a new place at its own speed. Members can pass through one another, and those already in place wait for the others. Another click during assembly reassigns places from where everyone stands.
- On Parallel streets, try Line and click near the top right. Watch the lower wing continue through its own street and rejoin beyond the wall. Try changing formation or picking a new destination while the army is split. The ranks at the entrance can close up while waiting for room. Ordering the army back towards the entrance still lets them turn around. To see the winding street in use, send the line to the lower right, wait for everyone to arrive, then click near the lower left. The lower wing can take the bends while the upper ranks use the straight streets.
- A short shift keeps the group pace when everyone has a clear approach to the destination and their own spot. Turning to face a new direction or changing shape uses individual speeds. Walls stay solid. If a nearby goal requires a detour, the army still takes a column through the passage. If no route exists, the march ends.
- Overlays: Flow field (off by default), Trail and band (the probe's path and the room for its ranks), and Goal spots (where the units will stand).

The demo uses the package's default march and motion rules, scaled to its cells with `marchRules(CELL / 32)` and `motionRules(CELL / 32)`. How units move is entirely the package's: the demo declares each unit's class, radius and full speed and where it stands (`addUnit`), gives the orders (`orderMove`), and draws the positions the package leaves each step (`stepMotion`). Its own part is fitting the goal formation's spots to the ground (the formation stays exactly where it was ordered; a unit whose body is not clear of the walls on its spot, or whose spot is behind one, steps aside on its own; where more than a quarter of the spots cannot be kept, the army gathers about the goal instead, as near it as the ground lets everybody stand by the way there, each unit class a block: `fitFormation`), using a second, flat-cost flow-field layer that is searched on demand and discarded: it writes the fitted spots into the motion and calls `walkToSpots`. The grid, costs and presets live in `src/map.ts`, the army in `src/armies.ts`, the orders and the spot fitting in `src/sim.ts`, and `src/main.ts` owns the controls and fixed 30 Hz loop (drawn on every display frame, each unit between its positions of the last two steps, so the army moves evenly at any refresh rate, up to one step behind the simulation; the overlays show the latest step). `src/sim.ts` is a complete small example of using the unit motion. `src/sim.ts`, `src/map.ts` and `src/armies.ts` are also exported for `apps/march-lab`, which runs its own scenarios with the shared simulation. The `./draw` export supplies the canvas overlays and light and dark palettes to both apps.

The [`./map`](src/map.ts) export supplies `GridMap` and the `MAPS` presets. `GridMap.refresh` computes movement costs from mud, wall clearance, the length of straight passages and the space reachable on each side of a bend. The lab uses `presetOf`, `presetStart` and `GATE_ROWS` to reproduce the Several gates terrain, starting position and openings.

[`./sim`](src/sim.ts) exports `createSim` for independent simulations with default or custom march rules. It builds the starting ranks with `lineFormation` and `formationShape` and uses `createMotion` on a `GridGround` with shared `FlowFields`. By default it uses `MoveOrder.assembly` to keep the army together. The simulation flags scattered starts for gathering. The grid package assigns each unit a place and checks when the ranks are ready to advance.

[`apps/grid-demo/src/timeline.ts`](src/timeline.ts) manages playback for the current destination. `Timeline` stores previews for scrubbing and restores the simulation by replaying orders and formation changes at their original steps. `trails` supplies route overlays for live and preview frames.

In **Who can get there?**, infantry start outside a closed gate. Compare the highlighted area and the fallback square with the route a sapper can take. Open the gate to restore direct access. Send a wagon to **West bank** with the bridge closed, then reopen it. Send a unit into the quarry to test a one-way drop.

The [passages map](src/passages.ts) supplies the movement layers, destinations and order logic for **Who can get there?**.
[`apps/grid-demo/src/passagesView.ts`](src/passagesView.ts) binds the controls and draws enclosed areas and alternate routes.

In **Room to turn**, drive bodies with a real length between walls, a fence and a house.
[`src/driving.ts`](src/driving.ts) supplies the yard, the bodies and their driving steps, which use `ObstacleContacts`, and
[`src/drivingView.ts`](src/drivingView.ts) binds the controls and draws the yard.
The page's three maps share their canvas helpers in [`src/canvas.ts`](src/canvas.ts).

The regression tests in [`apps/grid-demo/tests/`](tests/) cover the following parts of the demo.

- [`presets.test.ts`](tests/presets.test.ts) checks starting formations, first orders and fitting goal spots among rocks.
- [`instances.test.ts`](tests/instances.test.ts) checks that simulations on different maps run independently.
- [`marching.test.ts`](tests/marching.test.ts) checks gate approaches, formation changes at walls, gathering around obstacles, route choice and pace through parallel streets.
- [`assembly.test.ts`](tests/assembly.test.ts) checks how far slow and fast units walk to form up and when a new order keeps or resets their chosen places.
- [`redirect.test.ts`](tests/redirect.test.ts) checks new destinations and reversals while the army is split or passing obstacles, including whether the rear stays with the group.
- [`bends.test.ts`](tests/bends.test.ts) checks movement through successive hairpins and orders to continue or turn back mid-bend.
- [`passages.test.ts`](tests/passages.test.ts) checks gate and bridge access, one-way terrain and alternate destinations.
- [`driving.test.ts`](tests/driving.test.ts) checks that driven bodies stay clear of obstacles, turning and backing out in the alley, and the distance to the house.
- [`timeline.test.ts`](tests/timeline.test.ts) checks replay and reset, restoration of earlier orders and formations, and new orders issued while seeking. It also covers backward steps and slider rounding near the end of a march.
- [`camp.test.ts`](tests/camp.test.ts) checks that the army keeps moving through a gate among huts while places behind wait for the ranks ahead or come up from behind.

The map is small on phone screens; it is easiest to use on a tablet or desktop.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/grid-demo dev        # http://localhost:5181/ (?map=gates&formation=wedge opens a preset)
pnpm --filter @pocketrts/grid-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/grid-demo typecheck
pnpm --filter @pocketrts/grid-demo test       # regression tests: the presets, orders on them, independent simulations
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.

# @pocketrts/grid

Grid algorithms for real-time strategy games on an 8-connected cell grid: flow fields shared by whole armies and computed under a fixed per-step budget, bounded local A*, float-cost A* within an area, 4-connected regions, straight-line reach, nearest free cell, distance fields, bucket grids for neighbour queries, field of view, fog of war per side, polygons, 8-connected wall chains, contacts between unit bodies and with walls and blocked cells, line formations and a complete elastic-column march system. Pure logic over typed arrays, deterministic (only `@pocketrts/determinism` math), no DOM.

Try it: [`apps/grid-demo`](../../apps/grid-demo) (`pnpm --filter @pocketrts/grid-demo dev`).

See [Directed reachability](../../docs/rts-integration.md#directed-reachability) and [Walls and blocked cells](../../docs/rts-integration.md#walls-and-blocked-cells) for integration examples.

The [yard of the grid demo](../../apps/grid-demo/src/driving.ts) is a working example of `ObstacleContacts` and `bodyRectGap`.

## Install

```sh
pnpm add @pocketrts/grid
```

ES module, TypeScript types included. The build bundles the math, noise and random number helpers it uses from `@pocketrts/determinism`. The published package has no runtime dependencies.

## Concepts

- Cells are numbered row-major: `cell = y * w + x`. Directions are indices into `DIRX` / `DIRY` (clockwise from east, y down; odd = diagonal).
- The game owns the grid. Pathfinding reads the arrays and callbacks it is given (costs, blocks, step rules) and never stores game objects.
- Diagonal steps normally follow `cornerFree`: no squeezing between two diagonal obstacles, so a one-cell-wide 8-connected wall (see `ringChain`) really closes.
- Everything is deterministic for identical inputs, including budgeted flow-field progress (the budget counts nodes, not time), so it is safe in lockstep simulations.

## Interface

| Export | Role |
|--------|------|
| `orientBody`, `BodyShape`, `Body` | Prepare a circle or oriented box with optional rounded corners and forward offset, including its projected bounds. |
| `bodyContact`, `BodyContact` | Compute a separation normal and either the exact signed surface distance or a fast lower bound on clearance. |
| [`bodyRectGap`](src/body.ts) | Measure the distance from a body's surface to an axis-aligned rectangle such as a building. |
| [`ObstacleContacts`](src/obstacles.ts) | Test whether a body is clear of walls and blocked cells (`isClear`) and move an overlapping one to a nearby clear place (`settle`), optionally no farther than a given distance. |
| [`ObstacleMap`, `ObstacleLayers`, `SettleResult`](src/obstacles.ts) | Describe the walls and blocked cells to test against, which of them count and the outcome of `settle`. |
| `terrainLayer`, `MapSize` | Generate a seeded noise layer for terrain such as elevation or moisture. |
| `riverChannel`, `RiverOptions`, `River` | Generate a continuous river with deep water, fords and candidate bridge spans. |
| `scatterCells` | Place sites deterministically with a terrain filter and spacing from other sites. |
| `sitesConnected` | Check that sites share a connected region under the game's passability rules. |
| `roadNetwork` | Route links in order using game-defined costs that can favor existing roads. |
| `SideVision` | Track visible cells and separately detected entities for each side sharing vision in the simulation. |
| `LastSeen`, `Sighting` | Keep local exploration and copies of observed entity data separate for each side when switching views. |
| `FlowFields`, `FlowField`, `FlowLayer`, `FlowFieldOptions`, `DEFAULT_FLOW_FIELD_OPTIONS` | Flow-field cache over one or more layers (`cost` in tenths, 0 = impassable, outer ring must be 0; `canStep`, `canStepDiag`). `get(key, layer, tick, seeds)` returns the cached field or starts one; `maintain(tick)` once per step advances searches within `budget` heap pops, recomputes fields still in use after `invalidate()` and swaps them in whole, and evicts unused ones; `finish(field)` completes one at once. A field's `dirs[cell]` is a direction, `DIR_HERE` on a goal, `DIR_NONE` where not reached yet. |
| [`flowDirection` and `FlowFields.finishOnDemand`](src/flowfield.ts) | Read individual directions synchronously on layers that supply `FlowLayer.snapshot()`. |
| [`FlowFields.revision`](src/flowfield.ts) | Track changes to the flow fields and restores for caches derived from the grid. |
| [`GridReach`, `ReachArea`, `ReachResult`, `ReachWalk`](src/reach.ts) | Query directed reachability on a movement layer and find a reachable alternative to a blocked destination. |
| [`RevisionMemo`, `GridRevision`](src/reach.ts) | Cache derived values for the current revision of a movement grid. |
| `cornerFree(block, w, a, b)` | The usual diagonal rule. |
| `LocalPathfinder`, `LocalStepRules` | Reusable bounded A* (`find(w, h, start, goal, limit, rules)`, path in `path` / `length`, goal first); gives up beyond `limit` cells of path or `maxNodes` expansions. For short detours where a flow field per target would be waste. |
| `CostPathfinder`, `CellArea` | Reusable A* over per-cell float costs (0 = impassable) inside a rectangle of cells, with no length limit, for laying roads or rails on a generated map. `find(w, h, start, goal, area, cost, pull)` searches within `area`; `findAround(w, h, start, goal, margin, bounds, cost, pull)` first within the box around both ends widened by `margin`, then on failure within all of `bounds`. Path in `path` / `length`, goal first. |
| `gridRegions(w, h, passable)`, `GridRegions` | Label the 4-connected regions of passable cells: `region` per cell (-1 impassable, numbered in row-major order of each region's first cell), `sizes`, and `largest` (most cells, lowest number on a tie, -1 if none). |
| `lineReach(ax, ay, bx, by, cellSize, w, stuck, sample?)` | Fraction of a straight move that is clear, sampled along the line, with the corner rule. |
| `nearestCell(w, h, cell, maxR, ok)` | Find the accepted cell closest by Euclidean distance across all square rings up to `maxR`. |
| `chamferDistance(src, w, h)` | Two-pass distance to the nearest source cell. |
| `BucketGrid` | Counting-sort bucket grid rebuilt each step: `build(n, x, y, alive)`, `start` / `items` runs per cell, `cellAt`, `forEachNear(x, y, range, visit)`. |
| `BucketGrid.indexGroups`, `groupEnd`, `invalidateGroups` | Index consecutive items with the same caller-supplied key so a query can skip an entire run across cells and rows. |
| `BucketGrid.resetExtent`, `includeExtent`, `contactRange`, `maxDisplacement` | Track radii and displacement from indexed positions to bound contact and centre-distance searches between builds. |
| `BucketRows` | Reuse a cursor to scan nonempty row segments in grid order and narrow the remaining search with a conservative distance bound. |
| `stampDisc(vis, stamped, w, h, cx, cy, r)` | Reveal a disc of cells; repeated stamps from one cell cost nothing. |
| `FogOfWar(w, h, sides, side?)` | Fog of war for sides 1 to `sides` (0 = the whole map): `update(vis, version)` takes each side's visible cells once per version and adds them to that side's explored cells; `watch(side)` switches the view; `visible` / `explored` are the viewed side's arrays (a different array after `watch`, so read them through the getters) and `isVisible` / `isExplored` ask about the viewed side; `visibleOf` / `exploredOf` give any side's arrays; `reset()` forgets everything. |
| `inPolygon(points, x, y)`, `polygonDist(points, x, y)` | Even–odd containment and distance to the outline of a flat `[x0, y0, x1, y1, …]` polygon. |
| `stepCells`, `ringChain`, `chainLinks`, `chainOutSides` | 8-connected chains (walls, fences): cells between two points, a closed chain through waypoints with loops and extra corner cells removed, which neighbours a chain cell joins, which side of each joined segment faces out. |
| `lineFormation(units, cx, cy, dx, dy, positions?, options?)`, `FormationUnit`, `Formation`, `FormationOptions`, `DEFAULT_FORMATION_OPTIONS` | Ranks facing a direction: one rank class per rank (lower in front); unit classes (`kind`) that share a rank class stand side by side in its ranks, each one stretch of every rank, the lowest kind on the left, frontage from the group's footprint (with `taper`, the ranks in front narrower: a wedge); with current positions, members keep their lateral order so paths do not cross. Returns spots, offsets, rank and place per member, and per-rank width, depth, count, radius and slowest speed. |
| `fitFormation(formation, units, x, y, dx, dy, fits, options?)`, `FitOptions`, `FormationFit` | A formation laid over ground that holds only part of it: the members whose spots can be stood on keep them, and only the others move, each to a free place of the formation's own grid (its own file first), nearest the goal by the way there. Where more than `FitOptions.gather` of the spots cannot be kept (and the game gives `FitOptions.walk`), the members gather about the goal instead, as near it by the way there as the ground lets everybody stand, each unit class a block. |
| `formationShape(shape, scale?)`, `FormationShape`, `FORMATION_SHAPES` | The `lineFormation` options of a named shape (`line`, `column`, `wedge`, `loose`), scaled for another world. A shape is only ranks, so `createMarch` carries it unchanged: a march keeps its formation on the way and at the goal. |
| `MarchRules`, `DEFAULT_MARCH_RULES`, `marchRules(scale, overrides?)` | The march system's tunable values (distances, speeds' limits, turning, narrowing, engagement) and the defaults, made for a world of cells of about 32 units; `marchRules` scales the distances for another world. |
| `MarchGround`, `GridGround`, `GridGroundOptions` | What the game gives the march about its map, per movement layer (cells, passability, lines of sight, routes, ground speed), and a ready-made implementation for a plain grid of open and blocked cells. |
| `MarchGround.crossSection`, `MarchCrossSection` | Supply a passage’s transverse unit axis and distances to its physical edges for route alignment and rank placement. The march applies its own padding and member radii. |
| `MarchGround.probeBlocked` | Check probe movement and trail obstructions in world coordinates. Both ground queries are optional and can return `undefined` locally to use the grid rules. |
| `MarchMembers`, `MEMBER_OUT`, `MEMBER_ENGAGED`, `MEMBER_OPPOSED`, `MEMBER_FREE` | What the game gives the march about its units (position, march, rank, place, condition flags, and optionally `speed`, each member's current full speed) and the condition flags. |
| `March` | The state of one marching group: the front rank and the probe ahead of it, the trail, every place of the column as laid out this step, arrival and hold flags. The game reads it; only the march functions write it. |
| `createMarch(marches, ground, rules, order)`, `MarchOrder`, `rerouteMarch(...)` | Set a group marching from the ranks of a `lineFormation` (reusing a dead entry of `marches`), or turn a group already marching onto a new goal: it wheels onto a route that leads on, and forms up again along one that sets off to its side (round its middle) or turns it round where the route leads back behind it. `rerouteMarch` returns true in the last case: the front rank turns where it is and leads on at once, the column is laid out behind it along the new route, and the other ranks walk back to their places through each other, so the game's collisions must let them pass; the places of each rank are mirrored, so the game gives each member `col` = the rank's count − 1 − `col` (see `docs/product/algorithms-grid-march.md` "Turning onto a new route"). `MarchOrder.lead` lays a new column out behind its front rank in the same way. Reusing a dead entry starts afresh: nothing of the march that held it carries over. |
| `updateMarches(marches, grounds, members, rules, dt, tick)` | Advance every march one step: tally the members, move the probe and the front rank, settle holding, arriving, breaking up and winding up. Once per step, before the members move. |
| `steerMember(...)`, `STEER`, `STEER_IDLE`, `STEER_LEAVE`, `STEER_PUSH`, `STEER_APART`, `STEER_KEEP` | What one member does this step: keep its place (a velocity), find its own way or push on along its own route (a speed), leave the march, or act as if it had no march. |
| `marchSlot`, `marchFollow`, `marchRelease`, `MARCH_SLOT`, `MARCH_FOLLOW`, `FOLLOW_SLOT`, `FOLLOW_SQUEEZE`, `FOLLOW_APART` | The pieces of `steerMember` for games that steer members their own way: a member's place in the column, the point it heads for, and whether it should leave while the column winds up. |
| `createMotion(options)`, `Motion`, `MotionOptions`, `addUnit`, `MotionUnit`, `removeUnit`, `haltUnits` | Unit motion: the game declares its units (rank class, unit class `kind`, radius, full speed, position, layer) and the package moves them; `addUnit` takes the lowest free index, so the indices of removed units are used again, at most `capacity` units at a time. `Motion` holds each unit's position, velocity, state (`MOVE_IDLE`, `MOVE_MARCH`, `MOVE_WALK`, `MOVE_HOME`), spot, group and column. |
| `orderMove(motion, selection, order)`, `MoveOrder`, `MoveGroup`, `rerouteGroup`, `walkToSpots` | Order distinct live units to a goal in one column or by proximity, refresh the route and any obstructed assembly places after a map edit, and send units to spots the game has fitted to its map. |
| `bodyClear(ground, x, y, r)` | Whether a body of radius r about (x, y) is clear of every blocked cell, as the unit motion judges it: for a game that fits spots to its map the way the units will stand on them. |
| `stepMotion(motion, dt, tick)` | Advance every unit one step: the columns, each unit's own walk (to its place, to its spot, round obstacles), friendly units moving apart softly, nobody faster than its own full speed. |
| `MotionRules`, `DEFAULT_MOTION_RULES`, `motionRules(scale, overrides?)`, `MotionContacts` | The tunable values of unit motion (acceleration, easing, giving up, pushing apart, leaving a column) scaled like `marchRules`, and the callbacks for a game's collision rules and body geometry (`yield`, `solid`, `body`). |
| `marchTrailAt(march, rules, b)`, `MARCH_POINT` | A point of the trail at distance `b` behind the probe, with its heading, usable width on each side and the direction of the cross-section on each side of the trail (`lx`, `ly` on the right, `llx`, `lly` on the left); for drawing the column's route. |
| `marchPartsAt(march, rules, b)`, `MARCH_PARTS` | The obstacles the column's ranks part round at distance `b` behind the probe, from the left: the stretch across the trail each covers there (`a` to `b`), the offset that parts the files passing it on the left from those passing it on the right (`m`), the offset of the edge of the way beyond it (`far`), the estimated distance along the trail to it (`ahead`, zero alongside or past it), and how much wider the way is there for the parts (`wide`); for drawing and for measuring the column. |
| `DIRX`, `DIRY`, `DIR_HERE`, `DIR_NONE` | Direction tables and markers. |

## Usage

One layer, units following a shared field:

```ts
import { cornerFree, DIR_HERE, DIR_NONE, DIRX, DIRY, FlowFields } from '@pocketrts/grid';

const cost = new Uint16Array(w * h);   // 10 = ordinary ground, 30 = mud, 0 = wall (outer ring 0)
const block = new Uint8Array(w * h);   // 1 = wall
const fields = new FlowFields(w, h, [{
  cost,
  canStep: () => true,
  canStepDiag: (a, b) => cornerFree(block, w, a, b),
}]);

function step(tick: number) {
  fields.maintain(tick);
  for (const u of units) {
    const f = fields.get(u.goal, 0, tick, () => Int32Array.of(u.goal)); // key = goal cell, one layer
    const d = f.dirs[u.cell];
    if (d === DIR_HERE) arrive(u);
    else if (d === DIR_NONE) moveStraightTowards(u, u.goal);       // not reached yet: head straight
    else moveTowardsCell(u, u.cell + DIRX[d] + DIRY[d] * w);
  }
}

// After a wall is built or destroyed:
setWall(cell);
fields.invalidate();
```

For a short route that needs directions immediately, supply `FlowLayer.snapshot()` when defining the layer.
Return costs and both step rules backed by data that stays fixed after capture. Call `fields.finishOnDemand(field)`
and read individual cells with `flowDirection(field, cell)`. `GridGround` uses this path for its synchronous queries.
Continue calling `maintain(tick)` for queued searches and refreshes. Reading `field.dirs` or calling `fields.save()`
computes all remaining directions for the on-demand fields it reads.

A group marches in its chosen formation at the pace of its slowest unit. Ranks close up before tight bends and narrow passages, share nearby openings and spread out as room allows. Members step around scattered trees and boulders, catch up at their own full speed and overlap softly with friendly units.

To keep a selection together even when some members stand far apart, set `MoveOrder.assembly` on each order. Use `'formed'` for ranks ready to march or `'gather'` to wait for everyone to take their places first. The returned `MoveGroup.together` marks this policy for a group of two or more.

Formed ranks can continue onto a forward route. The column stops to change formation or reverse course. A sharp turn beyond an occupied exit can still lead forward. Members take their places at their own speed and can pass through one another. On a turn or a change of formation, interchangeable members can trade places to shorten their walks. Where there is room, the group shifts the new formation towards slower members if that shortens their walk and reduces the estimated time until everyone is ready. A small course correction keeps this adjustment. Cancelling a turn restores the original rally point. The column sets off once each participating member is within its own radius of its place. A short translation with clear approaches to the goal and each spot stays at the group pace.

When the formation changes across an obstacle, the column uses the route it already occupies. Members can take temporary places in their own passage or queue until their travelling places catch up. Even on the first order, a member cut off from its rank inside a straight passage checks the route to the goal from its own cell. If the route leads out the far end, the member can finish crossing and rejoin there. During deployment a small adjustment on the same open ground moves the destination spots while the rear keeps crossing. A longer onward order can reuse the occupied route. A goal back on the entry side can still send members back through the entrance.

Omit `assembly` to let `MotionRules.near` group neighbouring units into separate columns. Isolated units walk on their own. They all form up at the goal.

By default `MarchRules.widthMax` is `Infinity`, so the formation sets the width on open ground. A finite limit in world units folds wider ranks into a deeper column until the approach to the goal. For example, `marchRules(cellSize / 32, { widthMax: 7.5 * cellSize })` limits the column to 7.5 cells.

The game declares its units and gives orders as follows.

```ts
import {
  addUnit, cornerFree, createMotion, FlowFields, GridGround, marchRules, motionRules, MOVE_HOME, orderMove, stepMotion,
} from '@pocketrts/grid';

// The map: one ground per movement layer (the outer ring of `block` must be blocked)
const fields = new FlowFields(w, h, [{ cost, canStep: () => true, canStepDiag: (a, b) => cornerFree(block, w, a, b) }]);
const ground = new GridGround({ w, h, cellSize, block, fields });

// The units: rank class (front to back), body radius, full speed in world units per second, position
const motion = createMotion({
  capacity: 1000, grounds: () => ground,
  rules: marchRules(cellSize / 32), moves: motionRules(cellSize / 32),   // the defaults suit cells of 32 units
});
const army = soldiers.map(s => addUnit(motion, { row: s.rank, radius: s.radius, speed: s.speed, x: s.x, y: s.y }));

// An order: the group forms up, marches and deploys facing (fx, fy) at (gx, gy); leave the facing out to face the way it arrives
orderMove(motion, army, { x: gx, y: gy, fx, fy });

// Each step: the package moves every unit; the game reads motion.x, motion.y, motion.vx, motion.vy and motion.state
function step(tick: number) {
  ground.tick = tick;
  fields.maintain(tick);
  stepMotion(motion, dt, tick);
  for (const i of army) draw(i, motion.x[i], motion.y[i], motion.state[i] === MOVE_HOME);
}
```

A game with its own collision rules passes `contacts` to `createMotion`: `yield(i, j, share)` returns how much of their overlap unit i gives way to unit j (0 lets it stand in j), and `solid(i, j)` says i may not walk through j. A game that keeps positions in arrays of its own passes them as `x`, `y`, `vx`, `vy`. After `orderMove` a game may fit the spots of the goal formation to its map: it writes `motion.spotX`, `spotY` and calls `walkToSpots`. `apps/grid-demo/src/sim.ts` is a complete working example. A game that moves its units itself can still drive the column directly (`createMarch`, `updateMarches`, `steerMember`, `rerouteMarch`): see `docs/product/algorithms-grid-march.md`.

Several sides with different passability (gates that open only for their owner, say) get one layer each; key the cache so different layers never share a key, for example `layer * 1048576 + goalCell`. Sides that always move alike may share keys and fields.

## Notes

- Results are bit-identical on every peer and engine within one version, but may change between versions: an improvement becomes the default with no way back to earlier results. Every peer of a match must run the same version, and a recording replays only with the version that produced it.
- Flow-field costs are integers in tenths; distances are summed as integers, so results do not depend on float rounding.
- `FlowFields.maintain` refreshes one outdated field at a time, every `refreshEvery` steps, while at most one search is queued; until then units keep using the old directions.
- `LocalPathfinder`, `CostPathfinder`, `BucketGrid` and the flow-field search reuse their buffers: create one per world, or share one when calls never interleave.
- The march and unit motion know nothing of sides, buildings, combat or weather: which units give way to which and which may not be walked through comes in through `MotionContacts`, and a unit's condition (out of action, engaged, opposed, acting on its own) through `MotionOptions.memberState`.
- Speeds are world units per second, including the `speed` of the units given to `addUnit` and `lineFormation`: a unit's `speed` is its full speed, which it never exceeds, and a column marches at its slowest unit's. The game changes speeds at any time: `motion.speedFactor[i]` is a factor on unit i's full speed (1 when declared; a slow or a haste), `ground.speedScale` one on the whole map (weather), and the ground's `speed(cell)` one per cell (mud). A unit's full speed is the product of all of them, and a column's pace follows its slowest unit's `speed` × `speedFactor` smoothly. Slow ground slows only the places on it: the column queues up behind it a spacing apart, draws out past it, and the front rank eases off until it has closed up (`MarchRules.closeUp`, seconds, default 4). The defaults suit cells of about 32 units: for other cells use `marchRules(cellSize / 32)` and `motionRules(cellSize / 32)`, and scale `lineFormation`'s `gap` and `minWidth` alike.
- `createMarch` creates the `March` object with its properties in a fixed order, because games hash their state in property order; a game that hashes a march keeps that order.
- The result objects `STEER`, `MARCH_SLOT`, `MARCH_FOLLOW`, `MARCH_POINT` and `MARCH_PARTS` are shared and overwritten by each call: copy what is needed before the next one.
- As for flow fields, the outermost ring of the grid must be blocked.

## Upgrading the march from 0.3 to 0.4

Start with `marchRules(cellSize / 32)`. The column forms up along the route, keeps clearance beside walls and closes its ranks around bends. Members walk back toward reachable places after a reversal. A member cut off from both its place and its rank follows its own route at the supplied run speed.

- Remove `flank`, `faceRoute`, `wheel`, `lookClear`, `waitAhead` and `apartTrail` from rule objects. Drop copied values for `lookMin`, `axisFrom` and `axisFull` to inherit the defaults of ten cells, 0.5 and 0.3. Keep explicit overrides where the map or game uses different tuning.
- For games that let members advance along their own routes during combat, set `pushAhead` to the distance in world units a member must be ahead of its place to receive `STEER_PUSH` while the group is opposed. The default is `Infinity`.
- For subcell passages such as diagonal bridges, keep the map's world-space movement queries and optional `crossSection` measurements. They supply the physical boundaries of the passage.
- March trajectories and checksums change with this version. Pin the same grid version on every peer in a lockstep match and replay recordings with the version that produced them.

## Upgrading the march from 0.6 to 0.7

The column is elastic along its length as well. Each rank moves on at its own pace, at most `trot` of its slowest member's full speed. A rank that cannot keep up with the one ahead of it (it is still in a narrow place, or slower) falls behind instead of holding the ranks ahead back, and closes up again afterwards. The front rank slows as the column strings out and stands once the gaps add up to `slack` times the column's depth. Near the goal it paces itself so that the ranks arrive closed up. A large column no longer crawls while its rear is still in a narrow place.

- `slack` is a new rule, 2 by default. Lower it to keep the column tighter at the price of a slower front rank after a narrow place.
- In the march state, `rowK` is gone. `rowV` holds each rank's speed along the trail and `rowGap` how far it has fallen behind the rank ahead of it. Games that hash or serialize a march by its properties get them in the new order.
- A trail point on a cell that is solid on the grid, reached through the map's own world-space queries, no longer counts as a narrow place of no width.
- Beside a wall, the ends of a rank go by the room along the rank's own line, looked up on the grid, instead of the width measured across the route: a column rounding the end of a wall keeps to the wall, and a rank end no longer reaches into a wall the rank stands askew to. That room narrows and widens gradually along the trail like the widths across the route, and on the inside of a turn it counts no further than the centre of the turn. The probe still goes by the widths across the route, and so do ranks where the ground supplies its own `crossSection`.
- A rank turns towards the direction of a narrow place only as far as that direction lies across the column there: fully while it is within about 63° of the line square to the heading, less beyond that, and not at all beyond about 81°. A direction carried along the trail to where the column heads another way could otherwise stand a rank along the route, end for end from the next.
- March trajectories and checksums change with this version. Pin the same grid version on every peer in a lockstep match and replay recordings with the version that produced them.

## Upgrading the march from 0.7 to 0.8

The interface and the default rule values are unchanged.

- Among small scattered obstacles the ranks no longer swing from side to side with every bend of the route a single unit would take. Where the route keeps close to a straight line further on than the point the probe walks for, the ranks face along that line and sidestep the difference (at most `slide`); real corners are turned as before.
- With folded ranks, the front rank trots only as fast as every rank can follow closed up at its own pace. A column with a slow rank at the rear no longer runs through a long narrow place at the fast ranks' pace and then crawls while the slow rank catches up.
- A member keeping its place aims at where its own place will be a moment later, not at its place moved along the rank's facing. On a bend the inside of a rank hardly moves and the outside sweeps round, so a rank wheeling round the end of a wall now stays on its line: its inside end walks along the wall instead of standing a cell or two off it, and its outside end no longer trails behind.
- A member leaves the march for its own spot as soon as it passes the spot: when the spot is no longer ahead of it, is nearer than the column is wide, is in plain sight, and its place does not come nearer to it further along the trail. `steerMember` can therefore answer `STEER_LEAVE` at any point of a march, not only while the column winds up. A member no longer marches on past its spot to the goal and walks back, which shows most where the formation at the goal faces across the direction of arrival, and on short moves.
- Each half of a rank has its own direction, and a rank wheeling round the end of a wall keeps its end on the wall end: just past the wall end, the half on the wall side is turned back onto the wall's far face and reaches no further than the wall. This holds for walls only, not for anything as small as a rock, and is released smoothly as the rank moves on. The planned band no longer leaves an empty bulge beside a wall end in the open.
- `MARCH_POINT` gains `llx`, `lly`, the direction of the cross-section on the left of the trail; `lx`, `ly` is now the direction on the right of the trail. Both point right of travel, and a place `d` to the right of the trail (negative: to the left) is at the point plus `d` times the direction of its side. They differ only where one half of a rank stays on a wall end. Code that draws or samples a rank from `MARCH_POINT` uses `llx`, `lly` for offsets to the left.
- March trajectories and checksums change with this version. Pin the same grid version on every peer in a lockstep match and replay recordings with the version that produced them.

## Upgrading the march from 0.8 to 0.9

March trajectories and checksums change in 0.9.0. Pin the same grid version on every peer in a lockstep match, replay recordings with the version that produced them and re-test movement after upgrading.

### How the column moves

- Each member chooses a nearby way around an obstacle from its actual position. Members can pass on both sides and rejoin between staggered obstacles. A route that leads back around the same obstacle does not count as a way through.
- Ranks draw in gradually before a tight bend and stay narrow while the outer files finish turning. This reduces repeated widening and narrowing on short straights between bends. The column skips a second turn away from a wall when the wall stays straight and continuous alongside the rank and the route restores clearance by the next waypoint.
- The column marches at the slowest member's full speed on open ground. The front eases off while members catch up, round bends or cross slow ground. Individual units stay within their own speed limits. Ranks file through narrow passages at their usual spacing and deploy near the goal, front ranks first.
- Give units of different kinds in the same rank class distinct values of the optional `FormationUnit.kind` (default 0). When the ranks must fold, each kind marches in a block of its own. Ranks that all fit abreast keep their formation. At the goal the kinds stand side by side within their rank class.

### Driving the march directly

- Pass each unit's full speed to `lineFormation`. Remove `speed` and `run` from `MarchOrder`. The pace now comes from `Formation.rowRun`. Supply the optional `MarchMembers.speed(i)` for speeds that change on the march, before ground and weather modifiers.
- By default the column forms around the order's centre. Set `MarchOrder.lead` to place the front rank at the order's coordinates instead. Pass member positions in formation order as `MarchOrder.at` to let scattered members gather first. If `March.gather` is set, clear it when the members reach their places.
- `rerouteMarch` now reports whether the column turned around. A return value of `false` still means the new route took effect, so remove any fallback that creates a new march on `false`. On `true` the column turns around with its front rank still leading. Mirror each member's place within its rank by setting `col` to the rank's count minus one minus the old `col`.
- Call `marchSlot(march, row, col)` without rules or a lateral offset. The layout supplies the offset. `MARCH_SLOT.vx` and `vy` give the place's velocity over the last step. Pass the rules as the new third argument to `marchRelease(ground, march, rules, ux, uy, dx, dy)`.
- Drop the lateral offset and run speed from `steerMember(ground, march, rules, row, col, ux, uy, destX, destY, speed, free)`. Pass the member's full speed on its ground. Read the steering result without testing `STEER.set`, which is gone. Remove `lateral` and `apart` from `MarchMembers`.
- Rebuild custom rules with `marchRules(scale, overrides)`. Remove `lagFull`, `lagStop`, `lagCap`, `turn`, `overMin`, `stretchMax`, `foldEase`, `trot`, `slack`, `rerouteCos` and `tailMax`. Review `widthMax` and `bendShare` for width, `pivotCos` and `reverseCos` for rerouting, `closeUp` and `catchUp` for pace, and `spread` for gathering.
- Update serializers and state hashes for the new `Formation` and `March` layouts. Read the unfolded formation width from `March.wide`. `March.width` now gives the marching width capped by `widthMax`. Read the slowest member's full speed from `March.speed` in place of the removed `March.run`. The column now tracks individual places. Index a place with `rowStart[row] + col` to read its position (`mX`, `mY`), heading (`mHx`, `mHy`) and velocity (`mVx`, `mVy`). For overlays use `marchPartsAt` and `MARCH_PARTS` where a row splits around obstacles.
- Custom ground adapters can supply `MarchGround.stale(field)` to flag outdated flow fields and `MarchGround.detour(from, to, limit, out)` to find a local route for a unit walking on its own. `GridGround` implements both.

### Using the new unit motion

- Games can use `createMotion`, `addUnit`, `orderMove` and `stepMotion` to handle steering, collisions and arrival together. See the usage example above. Supply `MotionContacts` for custom collision rules. Friendly units normally yield to one another and can pass through each other. Walls stay solid.
- `capacity` limits the number of units alive at once. `addUnit` reuses the lowest free index. When iterating up to `Motion.n`, skip entries whose `alive` flag is zero. Set `Motion.speedFactor` per unit to change its speed during a march.
- `orderMove` groups nearby units joined by clear lines into separate columns. Scattered members of a column gather first. Isolated units walk to their spots alone. Read `MoveGroup.columns` for all columns and `MoveGroup.march` for the largest. Use `fitFormation` to place a formation on free ground and supply both `FitOptions.gather` and `FitOptions.walk` to let it gather when too many spots are blocked.

## Upgrading the march from 0.9 to 0.10

March trajectories and checksums change in 0.10.0. Pin the same grid version on every peer in a lockstep match, replay recordings with the version that produced them and re-test movement after upgrading.

- Ranks keep their chosen width on open ground and narrow locally around obstacles and bends. `MarchRules.widthMax` now defaults to `Infinity`. To retain the previous frontage limit, use `marchRules(scale, { widthMax: 240 * scale })`.
- Set `MoveOrder.assembly` to `'gather'` to form one group before setting off, or to `'formed'` for ranks already in place. Omit it to keep grouping nearby units by proximity. Update saved group state for the new `MoveGroup.together`, `requestX` and `requestY` fields.
- When a group kept together reverses course or changes shape, members can pass through one another to regroup. A forward change of goal lets files finish crossing an occupied passage when it still leads onward. Files can yield along their path through crowded gates and settle on visible spots outside a final doorway.
- On crowded maps, some planned places can still intersect obstacles. Test wide formations at closely spaced gates and allow time for the rear ranks to settle after a narrow crossing.

## Upgrading the march from 0.10 to 0.11

March results and checksums can change in 0.11.0. Use the same grid version on every peer in a lockstep match and play older replays with the version that recorded them.

- After the front arrives, a group that breaks ranks pauses its layout while nobody follows the places. This avoids recalculating the entire formation each step during combat. The original time limit for the rear ranks to close up still runs. If the group reforms in time, its places resume from rest along the same trail.
- A pause, including a ground speed scale of zero, no longer counts as the rear ranks settling. Re-test orders that end near a narrow crossing and engagements that end while the rear is still approaching.

## Upgrading the march from 0.11 to 0.12

When a member enters slower ground just ahead of its place, the place can briefly move faster than the member can. If the requested velocity exceeds the member's limit, `steerMember` now keeps its direction and caps its speed in this case. The member can keep moving forward as the place catches up.

March trajectories and checksums can change in 0.12.0. Use the same grid version on every peer and replay recordings with the version that produced them.

## Upgrading the march from 0.12 to 0.13

When a new order leads forward, the ranks keep their places and velocities as the probe takes the new route. The turn builds up gradually where there is room, so a change in spacing no longer sends rear ranks back at the instant of the order. Side pivots and reversals still form the column up again.

If you serialize or hash a march field by field, include the optional `March.departure.places` coordinates. They record where the places stood when a new order interrupted deployment at the previous goal.

March trajectories and checksums can change in 0.13.0. Use the same grid version on every peer and replay recordings with the version that produced them.

## Upgrading the march from 0.13 to 0.14

During wind-up, a member whose place has no straight route to its spot through a thick obstacle can leave for a detour before its rank reaches its line. Its place must be more than one row spacing beyond the last narrowing, or the route must have no narrowing. Games driving the march directly should route the member to its spot when `steerMember` returns `STEER_LEAVE`.

March trajectories and checksums can change in 0.14.0. Use the same grid version on every peer and replay recordings with the version that produced them.

## Saving an in-progress simulation

`FlowFields.save()` returns a detached `FlowFieldsSnapshot` including the search queue and live heap entries. Recreate the same grid, layers and options before calling `fields.restore(snapshot)`. Existing references become dead. Resolve live references again by key through `fields.fields.get(key)`, including each march's field. A refresh keeps its separate direction buffer until the search finishes.

Alongside each ordinary `March`, save the `MarchMemory` returned by `exportMarchMemory(march)`. Call `restoreMarchMemory(march, memory)` on the restored object to reinstate obstacles and passage widths remembered during movement. Preserve typed arrays, NaN and Infinity in your codec. Use the same game and grid build for capture and restore, and validate imported data before handing it to the simulation.

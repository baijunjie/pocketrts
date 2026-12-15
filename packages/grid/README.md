# @pocketrts/grid

Grid algorithms for real-time strategy games on an 8-connected cell grid: flow fields shared by whole armies and computed under a fixed per-step budget, bounded local A*, float-cost A* within an area, 4-connected regions, straight-line reach, nearest free cell, distance fields, bucket grids for neighbour queries, field of view, fog of war per side, polygons, 8-connected wall chains, line formations and a complete elastic-column march system. Pure logic over typed arrays, deterministic (only `@pocketrts/determinism` math), no DOM.

Try it: [`apps/grid-demo`](../../apps/grid-demo) (`pnpm --filter @pocketrts/grid-demo dev`).

## Install

```sh
pnpm add @pocketrts/grid
```

ES module, TypeScript types included. Depends on `@pocketrts/determinism`.

## Concepts

- Cells are numbered row-major: `cell = y * w + x`. Directions are indices into `DIRX` / `DIRY` (clockwise from east, y down; odd = diagonal).
- The game owns the grid. The package reads what it is given (cost and block arrays, step-rule callbacks) and never stores game objects.
- Diagonal steps normally follow `cornerFree`: no squeezing between two diagonal obstacles, so a one-cell-wide 8-connected wall (see `ringChain`) really closes.
- Everything is deterministic for identical inputs, including budgeted flow-field progress (the budget counts nodes, not time), so it is safe in lockstep simulations.

## Interface

| Export | Role |
|--------|------|
| `FlowFields`, `FlowField`, `FlowLayer`, `FlowFieldOptions`, `DEFAULT_FLOW_FIELD_OPTIONS` | Flow-field cache over one or more layers (`cost` in tenths, 0 = impassable, outer ring must be 0; `canStep`, `canStepDiag`). `get(key, layer, tick, seeds)` returns the cached field or starts one; `maintain(tick)` once per step advances searches within `budget` heap pops, recomputes fields still in use after `invalidate()` and swaps them in whole, and evicts unused ones; `finish(field)` completes one at once. A field's `dirs[cell]` is a direction, `DIR_HERE` on a goal, `DIR_NONE` where not reached yet. |
| `cornerFree(block, w, a, b)` | The usual diagonal rule. |
| `LocalPathfinder`, `LocalStepRules` | Reusable bounded A* (`find(w, h, start, goal, limit, rules)`, path in `path` / `length`, goal first); gives up beyond `limit` cells of path or `maxNodes` expansions. For short detours where a flow field per target would be waste. |
| `CostPathfinder`, `CellArea` | Reusable A* over per-cell float costs (0 = impassable) inside a rectangle of cells, with no length limit, for laying roads or rails on a generated map. `find(w, h, start, goal, area, cost, pull)` searches within `area`; `findAround(w, h, start, goal, margin, bounds, cost, pull)` first within the box around both ends widened by `margin`, then on failure within all of `bounds`. Path in `path` / `length`, goal first. |
| `gridRegions(w, h, passable)`, `GridRegions` | Label the 4-connected regions of passable cells: `region` per cell (-1 impassable, numbered in row-major order of each region's first cell), `sizes`, and `largest` (most cells, lowest number on a tie, -1 if none). |
| `lineReach(ax, ay, bx, by, cellSize, w, stuck, sample?)` | Fraction of a straight move that is clear, sampled along the line, with the corner rule. |
| `nearestCell(w, h, cell, maxR, ok)` | Closest cell (Euclidean, ring by ring) that `ok` accepts. |
| `chamferDistance(src, w, h)` | Two-pass distance to the nearest source cell. |
| `BucketGrid` | Counting-sort bucket grid rebuilt each step: `build(n, x, y, alive)`, `start` / `items` runs per cell, `cellAt`, `forEachNear(x, y, range, visit)`. |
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
| `orderMove(motion, units, order)`, `MoveOrder`, `MoveGroup`, `rerouteGroup`, `walkToSpots` | Order units to a goal together (a column per body of units that stand near each other, which gathers first where they stand scattered, a unit near nobody walking alone, all forming one formation at the goal; a straight walk for a goal within the ground they stand on; a marching column turns onto the new route), have a column take its route afresh after the map changed, and send units to spots the game has fitted to its map. |
| `bodyClear(ground, x, y, r)` | Whether a body of radius r about (x, y) is clear of every blocked cell, as the unit motion judges it: for a game that fits spots to its map the way the units will stand on them. |
| `stepMotion(motion, dt, tick)` | Advance every unit one step: the columns, each unit's own walk (to its place, to its spot, round obstacles), friendly units moving apart softly, nobody faster than its own full speed. |
| `MotionRules`, `DEFAULT_MOTION_RULES`, `motionRules(scale, overrides?)`, `MotionContacts` | The tunable values of unit motion (acceleration, easing, giving up, pushing apart, leaving a column) scaled like `marchRules`, and the callbacks for a game's own collision rules (`yield`, `solid`). |
| `marchTrailAt(march, rules, b)`, `MARCH_POINT` | A point of the trail at distance `b` behind the probe, with its heading, usable width on each side and the direction of the cross-section on each side of the trail (`lx`, `ly` on the right, `llx`, `lly` on the left); for drawing the column's route. |
| `marchPartsAt(march, rules, b)`, `MARCH_PARTS` | The obstacles the column's ranks part round at distance `b` behind the probe, from the left: the stretch across the trail each covers there (`a` to `b`), the offset that parts the files passing it on the left from those passing it on the right (`m`), the offset of the edge of the way beyond it (`far`), and how much wider the way is there for the parts (`wide`); for drawing and for measuring the column. |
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

Units moved by the package: a group ordered somewhere marches as one continuous column at the pace of its slowest unit (at most `widthMax` abreast, a large army growing in depth; the column narrows before bends and narrow places, files down to single file through a gate and flows out of it again as one block, and deploys into its formation near the goal; scattered trees and boulders do not narrow it), units walk to their spots, catch up at their own full speed and never faster, and friendly units overlap softly. The game declares its units and gives orders:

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

## Upgrading the march from 0.8 to the next version

The column is laid out as one continuous flow. Every place is laid out along the trail afresh each step, in one order from the front rank back, each row at the number of files the way has where the row falls, down to single file: ranks no longer stretch, fold, fall behind or close up on their own. Behind a narrow place the column flows out as one block that widens gradually, each rank filing straight into its rows. Where the way is a little narrower than the column, the files stand closer (members never touch) instead of dropping a file, so bends and slight narrowing cost no length. The front rank goes as fast as the fastest place can follow at `catchUp` times the march pace, and no place ever steps faster than its members can catch up, nor backwards.

- The rules `foldEase`, `slack` and `exitSlack` are gone.
- In the march state, `rowM`, `rowB`, `rowLen`, `rowE`, `rowV`, `rowGap`, `rowFold` and `feedK` are gone. Per place (`rowStart[rank]` + place in the rank) the state holds the layout: `mB`, `mT` (distance behind the probe, offset from the trail), `mX`, `mY`, `mHx`, `mHy`, `mVx`, `mVy` (position, direction of travel, velocity over the last step); `rowK` holds each rank's files, and `squeeze` how many times faster than the front rank the fastest place moves. Games that hash or serialize a march by its properties get them in the new order.
- `MARCH_SLOT` gains `vx`, `vy`, the place's velocity over the last step; `v` is that along the place's direction of travel. `marchSlot` takes only the march, the rank and the place in it (`marchSlot(march, row, col)`), `marchSlotAhead` no longer takes `lateral`, and neither does `steerMember` (`steerMember(ground, march, rules, row, col, ux, uy, destX, destY, speed, free)`): the layout holds each place's offset. Drop those arguments from the calls. `MarchMembers.lateral` is gone too: nothing read it. Drop it from the members object a game gives `updateMarches`.
- A short march straight to a goal too near for the column to narrow and widen again keeps its formation's width all the way.
- Crossings of narrow places and bends take longer: the column is as long as its members stand, and the front rank waits for the rows still filing through.
- March trajectories and checksums change with this version. Pin the same grid version on every peer in a lockstep match and replay recordings with the version that produced them.

Units ordered together that stand apart or scattered:

- `orderMove` tells the units apart into bodies: units within `MotionRules.near` (new; 256 world units at scale 1, 8 cells) of each other with a clear line between them, and those joined by a chain of such neighbours. Each body of several units marches as a column of its own, at its own slowest unit's full speed, to its part of the one formation at the goal; a unit near nobody walks to its spot alone. Before, all of them shared one column formed up round their middle, however far apart they stood.
- New: `MoveGroup.columns`, the group's columns on their way. `MoveGroup.march` is now the one with the most units; a game that drew or read `group.march` only should go through `columns`.
- A body that stands scattered gathers before it marches: its column stands where everybody can be on its place soonest, fast units that stood ahead come back to it, and it sets off once they are on their places. New for it: `MarchRules.spread` (how scattered, default 1.1; units standing in formation come to about 0.9, so an army ordered from its formation sets off at once as before), `MarchOrder.at` (where the members stand) and `March.gather` (true while the column stands gathering; a game that drives the march directly passes `at` and clears `gather` itself when its members are on their places). `March.gather` is a new property after `tail`, so state hashes of a march change.
- A group marching in several columns, or still gathering, that is ordered again is ordered afresh (its bodies are told apart again); a single marching column still turns onto the new route and keeps its ranks.

A column files through a narrow place right before its goal:

- A place goes over to its member's spot only once it is a row spacing through the nearest narrow place, and then at once: with a door straight before the goal the ranks no longer bunch behind it until winding up times out. While a column winds up, a member short of the narrow place whose place has come to its line, or that would queue behind 8 places nobody holds any more, leaves for its spot on its own.
- A marching column ordered into another formation keeps going at the pace it has instead of standing to gather.
- In the march state `mMember` and `mEmpty` are new (after `mWait`), and `MARCH_SLOT` has `d`, `empty` and `stands`. Games that hash or serialize a march by its properties get them in the new order.

Unit classes march in blocks of their own, and a member off its place is waited for:

- New: `FormationUnit.kind` and `MotionUnit.kind` (optional, 0 by default): the unit class within a rank class. Unit classes that share a rank class share its ranks, each taking one contiguous stretch of every rank (the lowest kind on the left, each rank holding the same share of each); on the march they follow one behind the other, each a solid block with only its last row short, and at the goal they come up beside each other. A game that gives no kinds gets the formations and columns it had. Give each kind of unit its own `kind` where several of them share a rank class.
- A column that narrows keeps its spacing. Where the way has room for fewer files than a row has, the row's files stand evenly over the room, every other one dropped back into the gaps of the row ahead, a spacing from its neighbours, and the row draws out only by what it lacks in width: before, in and behind a gate, a bridge or a pass a block is narrower and longer but no looser than in the open (it used to open up by a tenth to a quarter, its files running together two by two with the pairs standing apart). A row that gives up files counts the ones it keeps at the full spacing, not closed up, so it is no denser either. A row whose files are not a power of two (12 files) halves evenly down to its odd part (12, 6, 3) and leaves no depth empty behind a line with fewer places. The column is shorter through a narrow place and through it sooner.
- A place slows down over a few steps where the layout would have it stand at once (the rows ahead growing longer as fast as the column moves), a fraction of a spacing ahead of the layout at most, so its member does not overshoot it and step back.
- A place still moves at up to its members' own full speed, and nothing else caps it: where the column narrows, a unit class much faster than the march files through faster than the slow ones, which keeps the front rank from slowing for it.
- The rule `porous` is gone: what is porous ground goes by the column's own marching width. An obstacle narrower than the column both ways (a tree, a rock, the piece of wall between two gates) lies under its lane; one as wide as the column or wider bounds the lane, so a small squad goes round a rock that an army passes on both sides. Remove `porous` from rule overrides.
- A column parts round what it passes on both sides. Round anything larger than a single tree its rows stand in parts, one for each way, every member by the side that is the shorter way round for it, but no way given more of the column than it has room for (each takes the share its width is of all the ways where they cannot take everybody): two gates take half the column each, three a third each, and a way that leads nowhere takes nobody. Each part is a block of its own with the row's spacing, the parts stay level rank for rank, and they are one row again behind the obstacle. No place is laid in such an obstacle any more. `March.holes` is new in the march state (after `trail`); games that hash or copy a march by its properties take it along. New: `marchPartsAt` and `MARCH_PARTS`.
- A rock narrower than the column is passed on both sides only where both sides are ways: the way beyond it is followed along the goal's flow field until it is past the rock, and where it leads back round the rock, or narrows to less than two cells on the way (a slit, a pinch between two rocks), the rock bounds the column's way like a wall from then on. The gap beside it is then a narrow place like a gate: the column funnels into it as a whole, block by block, and nobody is sent through the slit. Where a wall has more gates than the column's width reaches, the column is shared out from the gate its route runs through outwards, each gate by its share. A way that would get only a few files of what the others cannot take gets none of it: no string of files goes round a rock by themselves.
- Deploying among rocks, a place whose straight way to its spot is blocked by something thick (three cells or more) stays in the column and goes on with its block, and its member leaves for the spot only from its rank's line: units no longer set off round a cluster of rocks from far back. `March.mBlock` is new in the march state (after `mWait`). `fitFormation` gives up a spot that is only reached by a long way round (`FitOptions.detour`, 1.5 times the straight distance, with `walk`): its member stands beside its own unit class.
- Nobody walks back in a column that is held up. A member a little ahead of a place that is coming on or stands (up to a quarter of a row spacing wholly, less the further ahead up to a whole one) waits for it instead of stepping back to it, and a place that the rows ahead have drawn away from stands until they have moved on instead of moving back. Across the trail a place moves no further than three quarters of what it moves along it.
- In a narrow way the probe takes a slight turn wider than the way's own turning radius (up to the radius the column needs to keep its width, as in the open), so a column whose route bends a little at a gate keeps its lane's width through it.
- New: the rule `catchUp` (3 s). The front rank slows down smoothly while a member that cannot come up with its place at its own full speed (the slowest units, whose places move at their full speed) is off it, and goes at the pace again once it is on. A member that has to hurry more than it can makes for where it will meet its place, not for where the place is.
- In the march state `rowK` is gone; `rowClass`, `runAt`, `runN`, `runRun`, `blockRun`, `blockK`, `blockAt`, `mKind`, `mRank`, `mRun`, `mWait`, `runs`, `blocks`, `ease` and `cEase` are new, and `Formation` has `kind`, `speed` and `rowClass`. Games that hash or serialize a march by its properties get them in the new order.
- A member's full speed in `steerMember` takes the ground's `headingScale` for the way it is going, like its place does.

Speeds change while marching:

- New: `Motion.speedFactor` (a `Float32Array`, 1 per unit when declared), written by the game at any time. A unit's full speed is `speed` × `speedFactor` × the ground under it × `speedScale`; its acceleration and the column's pace follow.
- New: `MarchMembers.speed(i)` (optional): the member's current full speed before ground and weather. With it `updateMarches` keeps `March.rowRun` and the pace `March.speed` at the slowest member's current speed; the unit motion supplies it. A game that drives the march itself and leaves it out keeps the speeds of the formation, as before.
- New: the rule `closeUp` and the state `March.drawn` and `mSlow`. A place on slow ground steps only as fast as its members walk there and a place behind it queues up a spacing behind; the front rank slows while places have fallen more than half a row spacing behind, so every march's trajectory changes a little.

Unit motion is the package's now, and the march pace is the slowest unit's full speed:

- New: `createMotion`, `addUnit`, `orderMove`, `stepMotion` and the rest of the unit motion (see the usage above and `docs/product/algorithms-grid-march.md` "Unit motion"). A game that moved its units itself (steering, inertia, walking to spots, giving up, pushing apart) can drop that code and declare its units instead; its own collision rules go into `MotionContacts`.
- `MarchOrder.speed` and `run` are gone: the march pace is the slowest rank's full speed (`Formation.rowRun`, from the `speed` of the units given to `lineFormation`). Units that marched at a share of their speed now march at all of it; give `lineFormation` the speeds the units really have.
- `steerMember` takes one speed, the member's full speed on the ground it stands on (the `run` argument is gone), and answers a velocity that is the place's own plus what closes the distance within `leadTime`, cut to that speed. `STEER.set` is gone: there is no dead band.
- The front rank no longer waits for members off their places: the rules `lagFull`, `lagStop`, `lagCap` and `overMin`, the state `lag`, `lagSum`, `lagApart`, `over` and `MarchMembers.apart` are gone. A game that drives the march directly decides itself what a member left behind does (the unit motion has it leave the column beyond `MotionRules.detach`).
- The rules `catchUp`, `turn` and `tailMax` are gone, and the state `run` and `tailT`. No place moves faster than its rank's full speed; the front rank goes as fast as lets the most pressed place do so (`flow`, `flowAlong` in the state), and never faster than the pace: it is slower than the pace on bends and where the column closes up. A member on its place moves with it; a member off its place makes for it at its own full speed.
- A column always forms up in its formation where its members stand and sets off at once, narrowing to the marching width on the way.
- `MarchOrder.fromRear` is replaced by `lead`: (x, y) is where the front rank stands, and the column is laid out behind it. `rerouteMarch` for a route behind the column (it returns true) now turns the column round behind its front rank, which leads on at once (its place is put a stretch ahead of it, so that it comes up with it at its own full speed while the slowest rank walks back to meet its own); the places of each rank are mirrored, and the game gives each member `col` = the rank's count − 1 − `col`. The ranks no longer swap ends.
- `MarchGround` gains the optional `stale(field)` and `detour(from, to, limit, out)`; `GridGround` implements both.
- `addUnit` takes the lowest free index, so the index of a removed unit is used again, and throws a `RangeError` once `capacity` units are declared at a time; `Motion.n` is one past the highest index ever used (removed units among them, `alive` 0). Before, every unit took a new index and a game that removed and added units ran out of them.
- The probe keeps the column clear of what its route rounds: where a wall or another continuous obstacle stands beside its walk on one side with open ground on the other, it walks past at half the column width (plus the largest member radius, `chokePad` and half a cell) instead of close round it, as a single unit's route does. A column rounds the end of a wall with its whole width clear, and its ranks no longer step out and back as their inner end passes it. Trails beside walls change; between obstacles on both sides (gates, streets) they do not.

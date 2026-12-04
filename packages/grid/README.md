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
| `lineFormation(units, cx, cy, dx, dy, positions?, options?)`, `FormationUnit`, `Formation`, `FormationOptions`, `DEFAULT_FORMATION_OPTIONS` | Ranks facing a direction: one rank class per rank (lower in front), frontage from the group's footprint (with `taper`, the ranks in front narrower: a wedge); with current positions, members keep their lateral order so paths do not cross. Returns spots, offsets, rank and place per member, and per-rank width, depth, count, radius and slowest speed. |
| `formationShape(shape, scale?)`, `FormationShape`, `FORMATION_SHAPES` | The `lineFormation` options of a named shape (`line`, `column`, `wedge`, `loose`), scaled for another world. A shape is only ranks, so `createMarch` carries it unchanged: a march keeps its formation on the way and at the goal. |
| `MarchRules`, `DEFAULT_MARCH_RULES`, `marchRules(scale, overrides?)` | The march system's tunable values (distances, speeds' limits, turning, folding, engagement) and the defaults, made for a world of cells of about 32 units; `marchRules` scales the distances for another world. |
| `MarchGround`, `GridGround`, `GridGroundOptions` | What the game gives the march about its map, per movement layer (cells, passability, lines of sight, routes, ground speed), and a ready-made implementation for a plain grid of open and blocked cells. |
| `MarchGround.crossSection`, `MarchCrossSection` | Supply a passage’s transverse unit axis and distances to its physical edges for route alignment and rank placement. The march applies its own padding and member radii. |
| `MarchGround.probeBlocked` | Check probe movement and trail obstructions in world coordinates. Both ground queries are optional and can return `undefined` locally to use the grid rules. |
| `MarchMembers`, `MEMBER_OUT`, `MEMBER_ENGAGED`, `MEMBER_OPPOSED`, `MEMBER_FREE` | What the game gives the march about its units (position, march, rank, place, lateral offset, condition flags) and the condition flags. |
| `March` | The state of one marching group: the front rank and the probe ahead of it, the trail, the ranks' current widths and lengths, arrival and hold flags. The game reads it; only the march functions write it. |
| `createMarch(marches, ground, rules, order)`, `MarchOrder`, `rerouteMarch(...)` | Set a group marching from the ranks of a `lineFormation` (reusing a dead entry of `marches`), or turn a group already marching onto a new goal without forming up again (false: the new route turns back, start a new march). |
| `updateMarches(marches, grounds, members, rules, dt, tick)` | Advance every march one step: tally the members, move the probe and the front rank, settle holding, arriving, breaking up and winding up. Once per step, before the members move. |
| `steerMember(...)`, `STEER`, `STEER_IDLE`, `STEER_LEAVE`, `STEER_PUSH`, `STEER_APART`, `STEER_KEEP` | What one member does this step: keep its place (a velocity), find its own way or push on along its own route (a speed), leave the march, or act as if it had no march. |
| `marchSlot`, `marchFollow`, `marchRelease`, `MARCH_SLOT`, `MARCH_FOLLOW`, `FOLLOW_SLOT`, `FOLLOW_SQUEEZE`, `FOLLOW_APART` | The pieces of `steerMember` for games that steer members their own way: a member's place in the column, the point it heads for, and whether it should leave while the column winds up. |
| `marchTrailAt(march, rules, b)`, `MARCH_POINT` | A point of the trail at distance `b` behind the probe, with its heading, usable width on each side and the direction of the cross-section on each side of the trail (`lx`, `ly` on the right, `llx`, `lly` on the left); for drawing the column's route. |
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

A group of units marching as an elastic column (the ranks bend round corners, close up and fold at gates, spread out again). The game owns the units, their spots at the goal and their collisions; units are plain arrays here, `units` holds `{ row, radius, speed }` per unit with speeds in world units per second:

```ts
import {
  cornerFree, createMarch, FlowFields, GridGround, lineFormation, marchRules, STEER, STEER_APART, STEER_KEEP, STEER_LEAVE,
  STEER_PUSH, steerMember, updateMarches, type March, type MarchMembers,
} from '@pocketrts/grid';

// The map: one ground per movement layer (the outer ring of `block` must be blocked)
const fields = new FlowFields(w, h, [{ cost, canStep: () => true, canStepDiag: (a, b) => cornerFree(block, w, a, b) }]);
const ground = new GridGround({ w, h, cellSize, block, fields });
const rules = marchRules(cellSize / 32);            // the defaults suit cells of 32 units

// The units: per-unit arrays the march reads (march: Int16Array filled with -1; apart: Uint8Array)
const marches: March[] = [];
const members: MarchMembers = {
  n, alive: () => true, march: i => marchOf[i], leave: i => { marchOf[i] = -1; },
  x: i => px[i], y: i => py[i], row: i => rank[i], col: i => place[i], lateral: i => offset[i],
  apart: i => apart[i] !== 0, state: () => 0,        // MEMBER_… flags when units fight
};

// An order: lay the ranks out facing (fx, fy) round the goal (gx, gy), then set the group marching
function order(gx: number, gy: number, fx: number, fy: number) {
  const f = lineFormation(units, gx, gy, fx, fy, positions);  // positions: current { x, y } per unit
  const g = createMarch(marches, ground, rules, {
    layer: 0, x: centreX, y: centreY, destX: gx, destY: gy, destCell: ground.cellAt(gx, gy),
    speed: slowest * 0.9, run: slowest, hold: false, fx, fy, formation: f,
  });
  for (let i = 0; i < n; i++) {
    marchOf[i] = g.id; rank[i] = f.row[i]; place[i] = f.col[i]; offset[i] = f.fl[i];
    spotX[i] = f.sx[i]; spotY[i] = f.sy[i];            // the unit's own spot at the goal
  }
}

// Each step: the march first, then every member as it answers
function step(tick: number) {
  ground.tick = tick;
  fields.maintain(tick);
  updateMarches(marches, () => ground, members, rules, dt, tick);
  for (let i = 0; i < n; i++) {
    if (marchOf[i] < 0) continue;
    const what = steerMember(ground, marches[marchOf[i]], rules, rank[i], place[i], offset[i], px[i], py[i],
      spotX[i], spotY[i], speed[i], speed[i], false);
    apart[i] = STEER.apart ? 1 : 0;                    // read before the next call overwrites STEER
    if (what === STEER_KEEP) moveBy(i, STEER.vx * dt, STEER.vy * dt);
    else if (what === STEER_APART || what === STEER_PUSH) walkOwnRoute(i, STEER.speed * dt);
    else if (what === STEER_LEAVE) { marchOf[i] = -1; walkToSpot(i); }
    // STEER_IDLE: move as if there were no march
  }
}
```

A group already marching that gets a new order goes to `rerouteMarch` first; `apps/grid-demo/src/sim.ts` (`order`, `step`, `marchStep`) is a complete working example.

Several sides with different passability (gates that open only for their owner, say) get one layer each; key the cache so different layers never share a key, for example `layer * 1048576 + goalCell`. Sides that always move alike may share keys and fields.

## Notes

- Results are bit-identical on every peer and engine within one version, but may change between versions: an improvement becomes the default with no way back to earlier results. Every peer of a match must run the same version, and a recording replays only with the version that produced it.
- Flow-field costs are integers in tenths; distances are summed as integers, so results do not depend on float rounding.
- `FlowFields.maintain` refreshes one outdated field at a time, every `refreshEvery` steps, while at most one search is queued; until then units keep using the old directions.
- `LocalPathfinder`, `CostPathfinder`, `BucketGrid` and the flow-field search reuse their buffers: create one per world, or share one when calls never interleave.
- The march system knows nothing of sides, buildings, combat or weather. Whether a group is compact enough to march together, the members' own spots at the goal, unit collisions and what members do when they find their own way are the game's.
- Speeds are world units per second, including the `speed` of the units given to `lineFormation`. The defaults suit cells of about 32 units: for other cells use `marchRules(cellSize / 32)` and scale `lineFormation`'s `gap` and `minWidth` alike.
- `createMarch` creates the `March` object with its properties in a fixed order, because games hash their state in property order; a game that hashes a march keeps that order.
- The result objects `STEER`, `MARCH_SLOT`, `MARCH_FOLLOW` and `MARCH_POINT` are shared and overwritten by each call: copy what is needed before the next one.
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

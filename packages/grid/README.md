# @pocketrts/grid

Grid algorithms for real-time strategy games on an 8-connected cell grid: flow fields shared by whole armies and computed under a fixed per-step budget, bounded local A*, straight-line reach, nearest free cell, distance fields, bucket grids for neighbour queries, field of view, polygons, 8-connected wall chains and line formations. Pure logic over typed arrays, deterministic (only `@pocketrts/determinism` math), no DOM. Extracted from Pocket War, where it moves thousands of units.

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
| `lineReach(ax, ay, bx, by, cellSize, w, stuck, sample?)` | Fraction of a straight move that is clear, sampled along the line, with the corner rule. |
| `nearestCell(w, h, cell, maxR, ok)` | Closest cell (Euclidean, ring by ring) that `ok` accepts. |
| `chamferDistance(src, w, h)` | Two-pass distance to the nearest source cell. |
| `BucketGrid` | Counting-sort bucket grid rebuilt each step: `build(n, x, y, alive)`, `start` / `items` runs per cell, `cellAt`, `forEachNear(x, y, range, visit)`. |
| `stampDisc(vis, stamped, w, h, cx, cy, r)` | Reveal a disc of cells; repeated stamps from one cell cost nothing. |
| `inPolygon(points, x, y)`, `polygonDist(points, x, y)` | Even–odd containment and distance to the outline of a flat `[x0, y0, x1, y1, …]` polygon. |
| `stepCells`, `ringChain`, `chainLinks`, `chainOutSides` | 8-connected chains (walls, fences): cells between two points, a closed chain through waypoints with loops and extra corner cells removed, which neighbours a chain cell joins, which side of each joined segment faces out. |
| `lineFormation(units, cx, cy, dx, dy, positions?, options?)`, `FormationUnit`, `Formation`, `FormationOptions`, `DEFAULT_FORMATION_OPTIONS` | Ranks facing a direction: one rank class per rank (lower in front), frontage from the group's footprint; with current positions, members keep their lateral order so paths do not cross. Returns spots, offsets, rank and place per member, and per-rank width, depth, count, radius and slowest speed. |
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

Several sides with different passability (gates that open only for their owner, say) get one layer each; key the cache so different layers never share a key, for example `layer * 1048576 + goalCell`. Sides that always move alike may share keys and fields.

## Notes

- Flow-field costs are integers in tenths; distances are summed as integers, so results do not depend on float rounding.
- `FlowFields.maintain` refreshes one outdated field at a time, every `refreshEvery` steps, while at most one search is queued; until then units keep using the old directions.
- `LocalPathfinder`, `BucketGrid` and the flow-field search reuse their buffers: create one per world, or share one when calls never interleave.

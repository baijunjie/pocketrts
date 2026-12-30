# Algorithms: grid algorithms (@pocketrts/grid)

`@pocketrts/grid` provides grid algorithms for real-time strategy games on an 8-connected cell grid: flow fields shared by whole armies with budgeted and synchronous searches, bounded local A*, A* over per-cell float costs within an area, 4-connected regions, directed reachability, straight-line reach, nearest acceptable cell, distance fields, bucket grids for neighbour queries, field of view and fog of war per side, polygons, 8-connected wall chains, formations in ranks (line, column, wedge, loose) and a column march system. The published ES module includes TypeScript types and has no DOM access or runtime dependencies. It bundles the math, noise and random number helpers it uses from `@pocketrts/determinism` at build time.

## Grid conventions

- **Cells** are numbered row-major: `cell = y × w + x`. A world position maps to a cell by truncating `position / cellSize`; functions that take world positions do not clamp them, so callers keep positions inside the grid.
- **Directions** are indices into `DIRX` / `DIRY`, clockwise from east with y pointing down; even indices are straight steps, odd ones diagonal:

  | Index | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
  |-------|---|---|---|---|---|---|---|---|
  | (dx, dy) | (1, 0) | (1, 1) | (0, 1) | (−1, 1) | (−1, 0) | (−1, −1) | (0, −1) | (1, −1) |

  `DIR_HERE` (8) marks a goal cell of a flow field, `DIR_NONE` (255) a cell not reached.
- **The game owns the grid.** Pathfinding reads the arrays and callbacks it is given (costs, blocks, step rules) and never stores game objects.
- **Corner rule.** `cornerFree(block, w, a, b)` allows a diagonal step from `a` to `b` only when neither cell nor either of the two corner cells it brushes past is blocked (non-zero in `block`); it is symmetric in `a` and `b`. With this rule units never squeeze between two diagonal obstacles, so a one-cell-wide 8-connected wall closes.
- **Determinism.** Every result is deterministic for identical inputs and identical call sequences, including budgeted flow-field progress, so the package is safe in lockstep simulations. Results may change between versions, and every peer of a match runs the same version: see `docs/product/algorithms-determinism.md` "Versions and results".
- **Reused buffers.** `FlowFields`, `GridReach`, `LocalPathfinder`, `CostPathfinder`, `BucketGrid` and `ObstacleContacts` own and reuse their buffers and are not re-entrant: one instance per world, or one shared instance when calls never interleave.

## Flow fields

A flow field holds, for every cell, the direction of the next step towards a set of goal cells. One field serves every unit heading to the same goal, so pathfinding cost does not grow with the number of units.

### Layers and costs

`FlowFields(w, h, layers, options?)` works over one or more `FlowLayer`s (typically one per side or movement class), each with:

- `cost`: a `Uint16Array` with the cost of entering each cell in tenths (an ordinary cell is 10); 0 means impassable. The outermost ring of cells must be 0: searches do not check the grid bounds.
- `canStep(a, b)`: whether a unit may step straight from cell `a` to the adjacent cell `b`.
- `canStepDiag(a, b)`: whether a unit may step diagonally from `a` to `b` (usually `cornerFree`).

A straight step into cell `c` costs `cost[c]` and a diagonal step costs ⌊`cost[c]` × 1.4142⌋. A goal cell always has a base cost of 10, so entering it costs 10 for a straight step and 14 for a diagonal step. Distances are integer sums, so results do not depend on floating-point rounding. Cells with cost 0 are never entered. The step rules are asked in the direction a unit moves (from `a` towards the goal).

`FlowFields` calls `canStep(a, b)` or `canStepDiag(a, b)` only when going through `b` would lower the best known cost from `a` to a goal. Equal-cost routes keep the first direction. Treat the callbacks as passability queries and avoid relying on how often they run.

### Requesting a field

`get(key, layer, tick, seeds)` returns the field cached under `key`. Only when none is cached does it call `seeds()` for the goal cells and start a new field on `layer`. Keys are the caller's: a key must tell layers and goals apart (for example `layer × 1048576 + goalCell`); layers that always move alike may share keys and fields. Every call records `tick` as the field's last use.

A `FlowField` exposes `key`, `layer`, `cell` (the first goal cell), `seeds`, `dirs`, `version` (the grid version its directions were computed for), `lastUse`, `pending` and `dead`.

- `dirs[cell]` is a direction index, `DIR_HERE` on a goal cell, or `DIR_NONE` where the search has not reached (yet, or at all).
- A new field starts with every cell `DIR_NONE` and its goal cells `DIR_HERE`, and is `pending` until its first search finishes. Its `dirs` fill in as the search spreads, and a filled-in direction can still change until the search finishes. Units on a `DIR_NONE` cell should head straight for the goal meanwhile.

### Per-step maintenance

`maintain(tick)` is called once per simulation step and does, in order:

1. **Advance searches.** Queued searches run one at a time in the order they were queued, sharing `budget` heap pops per call; a search that finishes leaves the rest of the budget to the next. The budget counts nodes, not time, so every peer finishes a field on the same step.
2. **Refresh one outdated field.** When `tick` is a multiple of `refreshEvery` and at most one search is queued, the first cached field (in creation order) that is outdated (computed for an older grid version), not pending, and requested within the last `refreshWithin` steps starts recomputing. Until the new search finishes, the field keeps its previous directions, then the new ones replace them whole; it is `pending` meanwhile.
3. **Evict unused fields.** When the cache holds more than `evictAbove` fields and `tick` is a multiple of `evictEvery`, every non-pending field not requested for more than `evictAfter` steps is removed and marked `dead` (this may take the cache below `evictAbove`). Requesting a dead field's key again starts a new field.

- `invalidate()` must be called after changing any layer's costs or step rules: it raises the grid version, which makes every field outdated. Outdated fields keep their old directions until refreshed one at a time as above; an outdated field not requested within `refreshWithin` steps is refreshed only after it is requested again.
- `finish(field)` completes the field's queued search (first or refresh) at once. With no queued search, it fills in any remaining directions of a live on-demand field in this cache.
- `fields` (the cache by key, in creation order), `version`, `computed` (searches started so far) and `options` are readable.

### On-demand directions

When an order needs a route immediately, call `finishOnDemand(field)` before reading cells with `flowDirection(field, cell)`. It removes the first search or refresh from the queue and clears `pending` immediately. Each cell then gives the same final direction as `finish`, including ties. A settled cell needs no further search. A distant or unreachable cell can require searching the entire reachable area. These reads consume no `maintain` budget and leave `computed` and `lastUse` unchanged. With no queued search, `finishOnDemand` does nothing.

To enable this, supply `FlowLayer.snapshot(): FlowLayer` when defining the layer. The returned costs and both step rules must match the live layer at capture and stay fixed through later edits, including any data the callbacks read. On-demand searches share one capture per layer per `revision`. After `invalidate()`, reads still use the original capture until a refresh replaces the result, even for cells first read after the edit.

`finishOnDemand` completes the whole search immediately if the layer lacks `snapshot`, `maxOnDemand` is zero, the queued search was restored or spans a grid change, or the first search's partial array has already been read. This keeps existing array references up to date. Calling `flowDirection` before finishing a first search also reads that partial array and can return a tentative direction. During a pending refresh, reads give the previous result.

At the `maxOnDemand` limit, the oldest active search gives up its distance and heap buffers. Its settled directions remain available. A query beyond them can restart the search with the original goal order and captured layer. The limit applies only to active search buffers. Each deferred field can retain its layer capture, including across revisions and while a caller holds a dead field after eviction or restore.

Reading `field.dirs`, even for its length, fills in the entire deferred result synchronously. An old on-demand field marked `dead` still gives its original directions. A read outside its settled area can fill the whole array. Request a new field for current routes.

### Saving and restoring flow fields

`FlowFields.revision` starts at 1 and increases on every `invalidate()` and successful `restore()`. It stays outside snapshots, so restoring an old `version` still invalidates results cached by revision.

`FlowFields.save()` returns an independent `FlowFieldsSnapshot` for the same grid package version. It preserves the dimensions, grid version, search count, cached fields in creation order and queued searches in execution order, including progress within each search. A job with `dirs: null` writes directly into the field’s visible directions. A refresh has its own directions until it finishes.

Saving reads every cached field's `dirs`. Allow time for all deferred results to finish in that call. They are saved as complete direction arrays without layer captures or deferred search state. Queued searches keep their progress.

`restore(snapshot)` replaces the cache and queue from copies. Supply the same layers, costs, step rules and options separately. Old field objects become `dead`. Rebind references to each live field through `fields.get(key)` on the restored cache map so that all users share the same object. Calling the four-argument `get` would change its last-use tick.

A dimension mismatch, duplicate or dead field, missing layer, inconsistent direction or distance lengths, unequal heap array lengths, or failure to pair each pending field with exactly one job throws `RangeError` and leaves the previous cache and queue intact.

### Options

`FlowFieldOptions`, defaults in `DEFAULT_FLOW_FIELD_OPTIONS`:

| Option | Default | Meaning |
|--------|---------|---------|
| `budget` | 22000 | Heap pops per `maintain` call, across all searches. |
| `refreshEvery` | 20 | Steps between refresh attempts. |
| `refreshWithin` | 60 | A field counts as in use when requested within this many steps. |
| `evictAbove` | 48 | Eviction runs only while the cache holds more fields than this. |
| `evictEvery` | 64 | Steps between eviction passes. |
| `evictAfter` | 300 | Steps without a request after which a field may be evicted. |
| `maxOnDemand` | 16 | On-demand searches retaining distance and heap buffers across all layers. Zero disables deferral. |

The constructor throws `TypeError` for a supplied `maxOnDemand` of the wrong type and `RangeError` for a number that is not a non-negative integer.

## Local pathfinding

`LocalPathfinder(maxNodes = 1200)` is a bounded A* for short detours, where a flow field per target would be waste (a chaser whose target cell changes every few steps, say).

- `find(w, h, start, goal, limit, rules)` returns whether a path was found. Path length counts straight steps as 1 and diagonal steps as √2, and the search keeps only candidates whose length plus the octile-distance estimate stays within `limit`, so a found path is at most `limit` long. It gives up after expanding `maxNodes` cells; its open list holds at most 8 × `maxNodes` + 1 entries, and further candidates are dropped.
- `LocalStepRules`: `block` (non-zero = the cell cannot be entered), `canStep(a, b)` and `canStepDiag(a, b)`. A blocked goal fails at once; the start cell is not checked. Grid bounds are checked, so no blocked outer ring is needed.
- The path is in `path`, goal first and start last, with `length` cells (0 after a failed search); it is truncated to `maxNodes` + 1 cells when longer, and stays valid until the next `find`. Ties are broken the same way every time, so the same inputs always give the same path.

## Cost pathfinding

`CostPathfinder()` is an A* over per-cell float costs on 8 directions, inside a rectangular search area and with no length limit: for laying out roads, rails or rivers on a generated map, where the route should follow the cheap cells. Units' short detours use `LocalPathfinder` instead (see "Local pathfinding" above), which bounds the path length and the work per search; `CostPathfinder` bounds neither, only the area searched.

- `find(w, h, start, goal, area, cost, pull)` returns whether a path was found. `cost` holds per cell the cost of entering it (any numbers, `Float32Array` say); 0 means the cell cannot be entered. A straight step into cell `c` costs `cost[c]`, a diagonal step `cost[c]` × √2 (`Math.SQRT2`), and a diagonal step is refused when either of the two orthogonal cells beside it costs 0.
- `area` (`CellArea`: `x0`, `y0`, `x1`, `y1`, corners included) is clamped to the grid, and the search steps only onto cells inside it, so no blocked outer ring is needed. The start cell's own cost (and whether it lies in the area) is not checked; a goal that costs 0 or lies outside the area is never reached, unless it is the start itself.
- Path costs are summed in double precision. Each cell is expanded at most once per search.
- The estimate is the Euclidean distance (in cells) to the goal times `pull`. With `pull` at or below the cheapest cost in the search area the path found is the cheapest one; a higher `pull` makes the search faster and favours heading straight for the goal over detours, so the path found is still a valid path but may cost more.
- The path is in `path`, goal first and start last, with `length` cells (0 after a failed search), and stays valid until the next search. Ties are broken by heap order, so the same inputs always give the same path, also when one instance is reused across grid sizes.

`findAround(w, h, start, goal, margin, bounds, cost, pull)` searches a smaller area first, which keeps long maps cheap. `bounds` is clamped to the grid. It first runs `find` within the bounding box of `start` and `goal` widened by `margin` cells on every side and clamped to `bounds`; when that fails, it runs `find` again within all of `bounds`, except when the box already equals `bounds`. The path never leaves `bounds`, even when the only way round lies outside them.

## Connected regions

`gridRegions(w, h, passable)` labels the 4-connected regions of a `w` × `h` grid: cells that `passable(cell)` accepts and that reach each other by straight steps only. Two passable cells touching only diagonally are in different regions. `passable` is asked only about cells inside the grid. The result (`GridRegions`):

| Field | Content |
|-------|---------|
| `region` | Per cell (`Int32Array`): its region number, or -1 when impassable. Regions are numbered 0, 1, … in row-major order of each region's first cell. |
| `sizes` | Cells in each region, indexed by region number. |
| `largest` | The region with the most cells, the lowest-numbered one on a tie; -1 when no cell is passable. |

For movement rules with one-way or diagonal steps, see `docs/product/algorithms-grid-reach.md` "Directed reachability".

## Straight-line reach

`lineReach(ax, ay, bx, by, cellSize, w, stuck, sample = 16)` returns the fraction (0 to 1) of the straight move from (ax, ay) to (bx, by), in world units, that is clear. The line is sampled every `sample` world units (⌈length / `sample`⌉ samples); at each new cell, `stuck(fromCell, toCell)` decides whether the move is blocked. When the line crosses a corner diagonally, it is also blocked when both ways around the corner (via either orthogonal neighbour) are blocked. On a block the result is the fraction at the last clear sample, so a unit stops less than one sample short of the obstacle. A zero-length move returns 1.

## Nearest acceptable cell

`nearestCell(w, h, cell, maxR, ok)` returns `cell` when `ok` accepts it. Otherwise it returns the closest accepted cell by Euclidean distance across all square rings of radius 1 to `maxR` within the grid. Equal distances favour the smaller ring, then the first cell in row order. `Infinity` covers the entire grid. When nothing within `maxR` is accepted it returns `cell` itself.

## Distance field

`chamferDistance(src, w, h)` returns a `Float32Array` with the approximate distance, in cells, from every cell to the nearest non-zero cell of `src`, by a two-pass chamfer transform (straight steps 1, diagonal √2). Source cells read 0; when `src` has no source at all, every cell reads 1e9.

## Bucket grid

`BucketGrid(gw, gh, cellSize, capacity)` groups entities by cell for neighbour queries. Positions, radii, displacement and search ranges are in world units. If dividing an in-grid coordinate by `cellSize` rounds up to `gw` or `gh`, indexing and queries use the last column or row on that axis.

- `build(n, x, y, alive)` indexes slots 0 to n − 1 at (`x[i]`, `y[i]`), skipping those whose `alive[i]` is 0. Positions must lie inside the grid (0 ≤ x < `gw` × `cellSize`, likewise for y). The slot count can exceed `capacity`. `build` throws `RangeError` if the live count exceeds `capacity`. Rebuild before querying after a failed build or slot reuse.
- `cellAt(x, y)` gives the cell holding a world position. Cell `c` holds entity indices in increasing order at offsets `[start[c], start[c + 1])` in `items`. For a row starting at cell `row`, columns x0 through x1 occupy `[start[row + x0], start[row + x1 + 1])`. The last entry of `start` at `gw × gh` gives the live count. The contents of `count` after a build are unspecified.
- `forEachNear(x, y, range, visit)` calls `visit(i)` in grid order for the cells overlapping the square of half-size `range` around (x, y), clamped to the grid. `Infinity` covers the whole grid. Returning true from `visit` stops the walk. The call returns whether it stopped early. The caller checks exact distances and current liveness.

### Skipping groups

`indexGroups(groupOf)` asks for a numeric key once per indexed entity. Consecutive equal keys in `items` form a run that can cross cells and rows. At any item offset `k`, `groupEnd[k]` is the exclusive end offset of that run. A caller that can exclude the entire group can continue at that offset. The grid preserves item order.

The grid lends out `groupEnd` as an `Int32Array` until the next build, reindex or `invalidateGroups()`. It is `undefined` without a valid index, including when the key callback throws. If a key changes, the caller must reindex or invalidate before the next query.

### Motion between builds

Immediately after building, call `resetExtent(maxRadius)` with an upper bound on every indexed radius. This starts `maxDisplacement` at zero. After each move, push or radius change, call `includeExtent(radius, dx, dy)` before querying again. Supply the current radius and total displacement from the centre at build time, including any earlier moves in this step.

- `maxDisplacement` is the largest reported `max(|dx|, |dy|)`. Add it to a bound on current centre distance to cover the corresponding indexed centres.
- `contactRange(radius, extra = 0)` gives a conservative square half-size around the querying body's current centre. It covers the query radius, any extra surface separation and the largest of the initial `maxRadius` and each reported radius plus that body's axis displacement. It includes a rounding allowance for touching bodies.
- Both bounds can only grow until reset. Every build sets both to `Infinity` until tracking starts. A nonfinite displacement makes both infinite. A negative or nonfinite radius or extra separation leaves the corresponding contact search unbounded.

### Row queries

`new BucketRows(grid)` creates a reusable cursor. `reset(x, y, range = Infinity)` starts with the same search square as `forEachNear`. A negative or `NaN` initial range selects the whole grid. Finish the walk before rebuilding the grid or resetting the cursor.

`next(bound?, from = 0)` returns true for each nonempty row segment in grid order and false when exhausted. Read `grid.items` at offsets `[rows.start, rows.end)` for cursor `rows`. Passing the end of a skipped run as `from` excludes earlier offsets, even across rows. `firstCell` still identifies the leftmost cell of the clipped row segment even when `from` advances `start` into a later cell.

A smaller nonnegative finite `bound` narrows the remaining square with a rounding allowance. A later call cannot widen it. Omitted, negative or nonfinite bounds leave the current square intact. Omit the bound throughout to scan the full initial square. Each bound must cover the indexed positions of all candidates still relevant to any result, including movement and ties. The caller decides how to break ties.

## Field of view

`stampDisc(vis, stamped, w, h, cx, cy, r)` sets to 1 the cells of `vis` in a disc of radius `r` cells around cell (cx, cy), clipped to the `w` × `h` raster. Row dy spans ⌊√(r² + r − dy²)⌋ cells to each side of the centre. `stamped` (a `Uint8Array` or `Uint16Array`) holds per cell the largest radius stamped from it; a stamp no larger than that is skipped, so many viewers in one cell cost one stamp, and a radius of 0 stamps nothing. `vis` and `stamped` are cleared together (filled with 0) before each recomputation.

### Fog of war

`FogOfWar(w, h, sides, side = 0)` keeps, for each side on one `w` × `h` raster, the cells it sees now (visible) and the cells it has ever seen (explored), and which side's view is shown. A side is an alliance or any party sharing one view.

- **Sides** are numbered 1 to `sides`; side 0 is the whole-map view, in which every cell is always visible and explored. `sides` must be a non-negative integer and `side` an integer from 0 to `sides`, otherwise the constructor throws a `RangeError`. Every side starts with no cell visible or explored, and the view starts on `side`.
- **`update(vis, version)`** takes the visible cells the game computed (with `stampDisc`, for example): `vis[s]` is side s's raster, row-major with `w` × `h` entries, any non-zero entry meaning visible; `vis[0]` is ignored. When `version` equals the last update's, nothing happens and it returns false, so it can be called every frame and every reader within one version sees the same cells; the game changes the version whenever it recomputes the cells. Otherwise every input is checked first: when `vis` lacks a side or a side's raster has the wrong length it throws a `RangeError` and nothing changes. Then, for every side whichever is viewed, its visible cells are replaced by a copy of the input and added to its explored cells, and it returns true. A cell a side no longer sees stops being visible but stays explored.
- **`watch(side)`** shows side `side` (0 = the whole map) and throws a `RangeError` for a side outside 0 to `sides`; every side keeps its own visible and explored cells, so switching loses nothing. The getter `side` is the viewed side and `version` the version of the last update taken (NaN before the first).
- **Reading.** The getters `visible` and `explored` return the viewed side's rasters (1 = visible / explored); each side has its own arrays, so after `watch` they return different arrays and are read through the getters rather than kept. `visibleOf(s)` and `exploredOf(s)` return any side's arrays whatever the view, throwing a `RangeError` for a side out of range. `isVisible(x, y)` and `isExplored(x, y)` answer for the viewed side and are false outside the raster. The returned arrays are the fog's own state and are not written to.
- **`reset()`** clears every side's visible and explored cells and makes the next `update` be taken whatever its version; the viewed side is kept.
- **Left to the game:** which side a player watches (spectating, sharing an ally's view, lifting the fog after elimination), which units are shown given the visible cells, and environment effects on sight, which go into the visible cells it computes. Turning fog off is watching side 0.

## Polygons

Polygons are flat vertex lists `[x0, y0, x1, y1, …]`; the last vertex joins back to the first.

- `inPolygon(points, x, y)`: even–odd containment; a point exactly on an edge may count either way.
- `polygonDist(points, x, y)`: distance to the nearest point of the outline, whether the point is inside or outside.

## Wall chains

8-connected chains (walls, fences) are runs of cells where consecutive cells touch straight or diagonally. With the corner rule, a closed one-cell-wide chain separates its inside from its outside. For keeping unit bodies out of such walls see `docs/product/algorithms-grid-contacts.md` "Walls and blocked cells".

- `stepCells(ax, ay, bx, by)` returns the cells from (ax, ay) to (bx, by) as `[x, y]` pairs, excluding the start and including the end: the first half (rounded down) of the straight part, then the diagonal part, then the rest of the straight part. The straight part runs along the axis with the larger difference.
- `ringChain(marks, keep?)` builds a closed chain through waypoints (cell coordinates, x and y alternating, the last joining back to the first) and returns it as a flat x, y list without repeating the first cell. When a cell comes up a second time, the loop between its two visits is cut out; a corner cell whose two chain neighbours already touch is dropped unless `keep(x, y)` returns true (for gates and the cells next to them), never below 4 cells. Coordinates must be in [0, 65535].
- `chainLinks(linked, x, y)` returns which of the eight neighbours a chain cell joins, as a bit mask (bit d = direction d). A linked straight neighbour always joins; a linked diagonal neighbour joins only when neither cell between them is linked.
- `chainOutSides(links, ox, oy)` returns, for each joined direction d in `links`, bit d set when the side (−DIRY[d], DIRX[d]) of that segment points along the outward vector (ox, oy) (positive dot product), cleared when the opposite side does.

## Line formations

`lineFormation(units, cx, cy, dx, dy, positions?, options?)` arranges a group in ranks centred on (cx, cy), facing (dx, dy).

- Each `FormationUnit` has `row` (rank class: lower classes stand further forward, and a rank only ever holds one class), `radius`, `speed` and optionally `kind` (unit class, 0 when left out: the members that belong together within a rank class).
- **Unit classes that share a rank class** share its ranks, side by side: in every rank each unit class takes one contiguous stretch, the lowest `kind` on the left, and holds its share of the rank (the members of each unit class are dealt evenly over the ranks of the rank class, so each rank has about the same share of each as the army has). With `positions`, the members of a unit class keep their lateral order within its stretch. `Formation.kind` holds each member's unit class, `Formation.speed` its full speed and `Formation.rowClass` each rank's rank class. A member's spacing is 2 × `radius` + `gap`.
- The facing vector may have any length; one shorter than 1e-4 faces −y. The lateral (left-to-right) axis is (−dy, dx): facing east (+x), left to right is +y.
- **Frontage** is max(`minWidth`, √(sum of spacing² × `aspect`)), so the block is about `aspect` times wider than deep.
- **Rank order.** Members are sorted by rank class, then by unit class, then, when `positions` (each member's current position, in input order) is given, those further forward along the facing first, then by input order. Within a rank class the unit classes are then interleaved by share: each member is ranked by how far through its own unit class it stands (a member halfway through its class next to the members halfway through theirs), so every unit class is dealt evenly over the rank class's ranks. With one unit class in a rank class this is the sorted order. The members are poured into ranks in that order; a new rank starts when the next member would make the rank wider than its limit (the frontage), or when the class changes. A rank always takes at least one member.
- **Wedge.** With `taper` above 0, a rank's limit is `taper` × (the depth of the ranks before it + half the spacing of its first member), and never more than the frontage, so the ranks in front are narrower. With `taper` 2 and members of one size the ranks hold 1, 3, 5, … members until they reach the frontage.
- **Places in a rank.** Each unit class takes its stretch of the rank, the lowest `kind` on the left; with `positions`, the members are placed left to right by current lateral position within their unit class's stretch, so paths do not cross; without, in the poured order. Each rank is centred on the lateral axis, and the block is centred on (cx, cy) along the facing, front rank forward.

`FormationOptions`, defaults in `DEFAULT_FORMATION_OPTIONS`:

| Option | Default | Meaning |
|--------|---------|---------|
| `gap` | 3 | Spacing added to each unit's diameter, side by side and front to back. |
| `minWidth` | 48 | Narrowest frontage. |
| `aspect` | 2.6 | Frontage-to-depth ratio of the block. |
| `taper` | 0 | Wedge: a rank may be at most this many times as wide as the ranks before it are deep (see "Wedge" above); 0 lets every rank be as wide as the frontage. |

The result (`Formation`):

| Field | Content |
|-------|---------|
| `sx`, `sy` | Per member (input order): its spot. |
| `fa`, `fl` | Per member: offset from the centre along the facing direction and across it. |
| `row`, `col` | Per member (`Int16Array`): rank (0 = front) and place in the rank (0 = smallest lateral offset). |
| `kind`, `speed` | Per member: its unit class (`FormationUnit.kind`, 0 when left out) and speed, as given. |
| `rowClass` | Per rank: its rank class (`FormationUnit.row`). |
| `rowW`, `rowD`, `rowN`, `rowFa`, `rowRad`, `rowRun` | Per rank, front to back: total width (sum of spacings), depth (largest spacing), member count, offset along the facing direction, largest radius, slowest speed. |
| `width`, `depth` | The frontage and the total depth (sum of rank depths). |
| `radius` | Half the diagonal of the `width` × `depth` block. |

**Named shapes.** `formationShape(shape, scale = 1)` returns complete `FormationOptions` for a `FormationShape`; `FORMATION_SHAPES` lists the shapes in the order below. `gap` and `minWidth` are then multiplied by `scale`, the size of the world relative to the one the defaults were made for (members about 12 across), as `marchRules` does for the march.

| Shape | Options that differ from the defaults | Result |
|-------|---------------------------------------|--------|
| `'line'` | none | A block about 2.6 times wider than deep. |
| `'column'` | `aspect` 0.3 | A block about three times deeper than wide. |
| `'wedge'` | `aspect` 4, `taper` 2 | A point in front, each rank wider than the one before. |
| `'loose'` | `gap` 12 | A line with about a member's width of room between neighbours. |

Whatever the shape, the result is ranks, so a column march carries any of them the same way: each member keeps its rank, place and lateral offset for the whole march (see `docs/product/algorithms-grid-march.md` "Setting a group marching").

**Fitting a formation to the ground.** `fitFormation(formation, units, x, y, dx, dy, fits, options?)` fits the spots of a formation laid about (x, y), facing (dx, dy), to ground that holds only part of it (walls across it, a room too small for it). `fits(x, y)` is the game's answer to whether a point can be stood on: open ground on the goal's side of the walls. With `FitOptions.walk` (how far a point is from the goal by the way a unit walks there) a spot that can be stood on is given up all the same where the way to it is a long way round: more than `detour` (1.5) times its straight distance from the goal, and two of the largest spacings further at the least. Its member steps aside like one whose spot is blocked, beside its own unit class, and no moved spot is put in such a place.

- **A formation that mostly fits stays as it is.** Every member whose spot fits keeps it exactly, whatever the formation's shape; a doorway is ground like any other. Only the members whose spots do not fit are moved, each on its own: the formation is never moved as a whole.
- **A spot beside a wall.** A spot stands only where its member's whole body is clear of what does not fit, not only its middle: a spot that fits with the body reaching into a wall is not shifted off the wall, it is moved like any other spot that does not fit. The body is judged by `options.body(x, y, radius)` where the game gives it (exactly; `bodyClear` of the unit motion is such a test), or else from `fits` at eight points round the body's edge, between which an obstacle's corner can still reach a little into the body.
- **A moved spot** goes to a free place of the formation's own grid: whole spacings of its member from the spot it had, along the facing and across it, so the moved members stand in straight rows with the formation's facing and spacing. Its own file comes first (the nearest place behind or ahead, behind first where both are as near), then the files beside it, outwards. In that order it takes the first free place **right beside its own unit class** (a member of that class standing within one and a half times their spacing), so that a class whose spots are partly taken still stands in one piece, the moved members along the edge of those that kept their spots; only where there is no such place does it take the first free place of any. A place is free when the member's body is clear of what cannot be stood on and no other spot is nearer than the two members' spacings.
- **Order.** Members are moved rank class by rank class from the front, within a rank class unit class by unit class, each from the member nearest (x, y) outwards: the front ranks take the places nearest their own and a unit class stays together.
- **Near by the way there.** With `options.walk(x, y)` (the distance from (x, y) to the point by the way a unit walks) a moved spot takes a place within `options.ring` of the goal by that measure while there is one, then within twice that, and so on, six times before any place counts: without it a place a wall's thickness away counts as near although the way there is long.
- **A formation that does not fit gathers about the goal.** Where more than `options.gather` (default 0.25; 1 never gathers) of the spots cannot be kept, and the game gives `options.walk`, moving them one by one would leave the army in strips and scattered pieces along the walls, so the formation is given up and the whole army gathers about (x, y) instead, as close to it as the ground lets everybody stand, by the way a unit walks there: through a door and outside it as well as inside the room. The members stand on the ground within the least distance of (x, y) by `walk` that takes them all (found by halving, to half a spacing), bodies clear (`options.body`, or the eight points). The rank classes keep their order along the facing: each in turn takes the frontmost places left, on a grid of its own (its largest members' spacing, about (x, y), along the facing and across it), from the row the rank class before it came back to (it does not fill the odd places left free among the ranks ahead). A rank class's places are then cut from the left into its unit classes, in the order they stand side by side in the formation, so each unit class is a block of rows, parted only where a wall parts the ground; in its block every member takes the place that answers its own in the formation, front rows first and each row from the left. The gathered army faces as the formation does, whichever way it comes in: the facing given with the order, or, with none given, the direction the army arrives in (see `orderMove`), by which the front ranks stand furthest in and no rank passes another. Ordered to face against the way it comes in (a room entered from its far side), its rear ranks pass through the front ranks to their places; friendly units pass through each other softly, and that is the facing asked for, not a fault. Every member counts as moved. Where they cannot all be placed within `options.reach` spacings, the members step aside one by one as above.
- **Result.** `FormationFit` holds each member's spot (`sx`, `sy`; NaN where no place was found within `options.reach` spacings, default 80), `moved` per member, `count` of moved spots and `left` of members without a place. Same input, same output.

## Column march

The column march system (a group marching together as an elastic column of ranks) is described in `docs/product/algorithms-grid-march.md`.

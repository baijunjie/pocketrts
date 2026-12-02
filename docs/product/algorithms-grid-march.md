# Algorithms: column march (@pocketrts/grid)

The column march system of `@pocketrts/grid`. The package's grid conventions, flow fields and formations are described in `docs/product/algorithms-grid.md`.

A group ordered somewhere together marches as an elastic column. An invisible **probe** walks ahead along the route a single unit would take and records where it went as a **trail**. The **front rank** follows the trail a stretch behind the probe, and the ranks behind it follow one after another, so the column bends round corners. Ahead of a place narrower than the column (a gate, a bridge) the ranks close up and fold into several short ranks, and spread out again behind it.

The march system knows nothing about the game: no sides, buildings, combat or weather. The game describes its map as a `MarchGround` per movement layer (or uses `GridGround`), its units as `MarchMembers`, and rule values as `MarchRules`. Whether a group marches at all (whether it is compact enough to march together), the members' own spots at the goal, unit collisions and how a member walks when it finds its own way stay the game's.

With the cell-based ground queries, `flank`, `faceRoute` and `wheel` off, and `lookClear` 0 (the defaults), this is Pocket War's march system with the same arithmetic: a Pocket War build on the package produces byte-identical state checksums.

## Ground, members and rules

**`MarchGround`**: the map as one group of marchers sees it, one per movement layer. Cells are numbered as in `docs/product/algorithms-grid.md` "Grid conventions".

| Member | Meaning |
|--------|---------|
| `w`, `h`, `cellSize` | Grid size in cells, and world units per cell. |
| `tick` | The current simulation step; flow fields are marked as used on it. |
| `cellAt(x, y)` | The cell holding a world position. |
| `solid(cell)` | Solid for cell-based width measurements, forming up and trail checks. Every blocked cell must be solid. A solid cell may be walkable (a wall top). |
| `crossSection(x, y, tx, ty)` (optional) | The local passage across travel direction `(tx, ty)` at a world position on the trail or on the flow-field route. See "Narrow places" for the `MarchCrossSection` result. |
| `probeBlocked(ax, ay, bx, by)` (optional) | Whether the straight probe step between two world positions is blocked. Identical endpoints test a single position. |
| `blocked(cell)` | The cell cannot be entered under the cell-based probe rules. |
| `canStep(from, to)` | Whether a member may step from a cell to a neighbouring one. |
| `barred(cell)` | The cell is closed by something that may open or go away (a gate, a barricade): the column waits in front of it instead of treating it as a wall. |
| `nearestFree(cell, maxR)` | The nearest cell a member can stand in, within `maxR` cells. |
| `lineReach(ax, ay, bx, by)`, `lineBlocked(…)` | How much of the straight walk between two points is clear (1 = all of it), and whether it is blocked. |
| `standable(x, y)` | Whether a member can stand at this world position. |
| `field(cell)`, `finish(field)` | The flow field towards a cell, and finishing its search at once. |
| `speedAt(cell)` | How fast the cell is walked, as a factor of normal speed; 0 or less where it cannot be walked. |
| `speedScale` | A factor on every member's speed this step (weather, say). |
| `headingScale(hx, hy)` | A factor on the speed of anything moving in direction (hx, hy) this step (wind, say). |

The two optional queries are independent. Omitting either one or returning `undefined` at a particular query uses its ordinary grid behavior there. The game supplies `standable`, `lineBlocked` and `lineReach` for member positions and straight walks. When a passage covers part of a blocked cell, these queries, the probe and the game’s own movement and collision checks must agree on where the passage is open for this layer.

**`GridGround(options)`** is a ready-made `MarchGround` for a plain grid where each cell is open or blocked for the whole movement layer. `GridGroundOptions`: `w`, `h`, `cellSize`; `block` (non-zero = cannot be entered; the outermost ring must be blocked); `fields` (the `FlowFields` routes come from) and `layer` (default 0); `speed(cell)` (default 1 for every open cell). Its answers:

- `solid` and `blocked` are both "non-zero in `block`"; `barred` is always false.
- `canStep` holds only between neighbouring cells: straight steps always, diagonal steps under the corner rule (`cornerFree`).
- `lineReach` is `lineReach` sampled every half cell, stopped by blocked cells; `lineBlocked` is reach below 1. `standable` is inside the world and on an open cell. `nearestFree` is `nearestCell` over open cells.
- `field(cell)` is the flow field cached under key `layer × w × h + cell` with that one goal cell, marked as used on `tick`; `finish` finishes its search.
- `speedAt` is 0 on a blocked cell, otherwise `speed(cell)` (or 1); `headingScale` is always 1.
- `tick` (default 0) and `speedScale` (default 1) are writable: the game sets `tick` before each step (fields count as in use on it) and may change `speedScale` between steps.

**`MarchMembers`**: the game's units, numbered 0 to `n` − 1.

| Member | Meaning |
|--------|---------|
| `n`, `alive(i)` | Member count; members that are not alive are ignored. |
| `march(i)` | The index in the marches list of the march member i belongs to, or −1. |
| `leave(i)` | Take member i out of its march (called by the tally). |
| `x(i)`, `y(i)` | Position. |
| `row(i)`, `col(i)`, `lateral(i)` | Rank, place in the rank and lateral offset, from the formation the march was made with (`Formation.row`, `col`, `fl`). |
| `apart(i)` | `STEER.apart` from this step's `steerMember` call for the member; false on a step it was not steered. |
| `state(i)` | A combination of the condition flags below. |

| Flag | Value | Meaning |
|------|-------|---------|
| `MEMBER_OUT` | 1 | Out of action for good (fleeing, say): the member leaves its march at the next tally. |
| `MEMBER_ENGAGED` | 2 | Occupied with something other than marching. |
| `MEMBER_OPPOSED` | 4 | Engaged with an opponent that is still fighting; counts only together with `MEMBER_ENGAGED`. |
| `MEMBER_FREE` | 8 | Not keeping its place for now (acting on its own). |

**`MarchRules`**, defaults in `DEFAULT_MARCH_RULES`. Distances are world units, angles radians, times seconds. The defaults suit cells of about 32 units and members about 12 across. The rules marked "scaled" are the ones `marchRules` multiplies (see "Scale" below).

| Rule | Default | Scaled | Meaning |
|------|---------|--------|---------|
| `scale` | 1 | | The size of the world relative to the one the defaults were made for; multiplies the built-in tolerances. |
| `lagFull`, `lagStop` | 30, 110 | yes | The front rank moves at full pace while members are on average within `lagFull` of their places, and stands once they are `lagStop` away. |
| `lagCap` | 400 | yes | The most one member counts for in that average. |
| `waitAhead` | 14 | yes | A member whose place is more than this far behind it (along the column's direction there) stands and waits for it instead of walking back. |
| `turn` | 1.4 | | The most the probe's heading turns per second. |
| `turnR` | 40 | yes | The column's turning radius is at least this (see "The probe and the trail"). |
| `slide` | 0.6 | | The most the probe walks off its heading while the heading still turns. |
| `lookK`, `lookMin` | 0.75, 96 | `lookMin` | How far the probe looks along the route: width × `lookK`, at least `lookMin`. |
| `probePad` | 48 | yes | Added to the probe's lead over the front rank. |
| `holdEngaged` | 0.15 | | A holding group stops while more than this share of its members are engaged. |
| `trailStep` | 12 | yes | Distance between trail points. |
| `overMin` | 0.03 | | With more than this share of places (and more than one) in or behind obstacles, the column counts as draped over an obstacle. |
| `narrowIn`, `narrowOut` | 0.55, 1 | | The most the usable width on each side shrinks per unit of travel ahead of a narrow place, and grows per unit of travel behind it. |
| `chokePad` | 1 | yes | Clearance kept from the obstacles of a narrow place, on each side. |
| `chokeMin` | 32 | yes | The obstacle on each side of a narrow place must run at least this far along the cross-section. |
| `narrow` | 0.95 | | A place counts as narrow when its usable widths add up to less than this share of the column's width. |
| `stretchMax` | 4 | | The most a rank stretches along the trail; narrower still, its members close up sideways. |
| `axisFrom`, `axisFull` | 0.75, 0.5 | | Usable width, as a share of the column's width, at which a rank's cross-section starts turning towards the direction of the narrow place, and at which it follows it fully. |
| `foldEase` | 0.3 | | The share of a doubling of a rank's stretch each half of a fold takes. |
| `trot` | 0.88 | | No rank is asked for more than this share of its slowest member's full speed; a column with folded ranks moves up to that. |
| `apartTrail` | 0.3 | | A member finding its own way while its place is behind it moves at least this share of its own speed. |
| `rerouteCos` | 0 | | A new route keeps the column when the cosine between its first direction and the front rank's heading is at least this (0 = up to a right angle). |
| `tailMax` | 20 | | The longest the column winds up after the front rank arrives. |
| `opposedLinger` | 5 | | How long a group counts as opposed after a member last had an opponent. |
| `leadTime` | 0.4 | | A member keeping its place aims where its place will be this much later. |
| `flank` | false | | Also keep ranks clear of an obstacle on one side of the route only, and of obstacles too thin to block a whole wing (see "Narrow places"); and where the way is narrower than the column, turn as tightly as the way allows (see "The probe and the trail"). |
| `faceRoute` | false | | Form up along the route instead of in a straight line towards the goal (see "Setting a group marching"). |
| `wheel` | false | | On a bend, each rank moves at the pace at which its outermost place keeps the column's speed: the ranks on the bend close up along the trail (see "Ranks and places" and "Each step"). |
| `lookClear` | 0 | | When straightening the route, prefer the furthest point whose walk is also clear this share of the width to each side (see "The probe and the trail"). For routes that keep their distance from walls. |

**Scale.** `marchRules(scale, overrides?)` returns the defaults for a world `scale` times the size of the default one: every rule marked "scaled" above is multiplied by `scale`, `scale` is set, and the built-in tolerances follow it (the probe walks in sub-steps of 2 × `scale`, rank lengths are measured in pieces of 4 × `scale`, and "there" means within `scale`). `overrides` (any rule except `scale`) are used as given, not scaled. `marchRules(1)` equals the defaults. For cells of 16 units use `marchRules(0.5)`; where a unit is a cell, `marchRules(1 / 32)`. `lineFormation`'s `gap` and `minWidth` are lengths made for the same world and are scaled by the same factor (`formationShape(shape, scale)` does that; see `docs/product/algorithms-grid.md` "Line formations"). No rule holds a speed: speeds are the game's own, in world units per second, including the `speed` of the formation units.

## Setting a group marching

`createMarch(marches, ground, rules, order)` sets a group marching and returns its `March`. It reuses the first march in `marches` that is no longer `alive`, or appends a new one, so a march's `id` is its index in `marches`. `ground` is the ground of `order.layer`.

`MarchOrder`:

| Field | Meaning |
|-------|---------|
| `layer` | The movement layer the group marches on. |
| `x`, `y` | The centre of the group. |
| `destX`, `destY`, `destCell` | The goal and the cell it is in. |
| `speed`, `run` | The group's marching speed and full speed (typically the slowest member's), in world units per second. |
| `hold` | Whether the front rank halts while enough members are engaged. |
| `fx`, `fy` | The facing at the goal (kept in the march for the game). |
| `formation` | The members' ranks, from `lineFormation`, in any shape (see `docs/product/algorithms-grid.md` "Line formations"). Each member keeps its rank, place and lateral offset for the whole march. |

**Forming up.** On an order the column forms up round the centre: the front rank stands half the column's depth ahead of the centre towards the goal (no further than the goal itself), or at the centre where that point is blocked or not in a straight line from it. A blocked centre is first moved to the middle of the nearest free cell within 20 cells. The centre is checked with a zero-length `probeBlocked` query, falling back to `solid(cell)`. The front rank faces straight for the goal, the trail is laid out straight behind it, and the probe walks out its lead at once. The march takes the goal's flow field when the straight line from where the trail starts to the goal is blocked, and goes without one (`field` null) otherwise. Forming up also counts the lag as `lagStop`, so the front rank waits until the next tally has seen its members in their places. The column forms up again the same way after it was loose (round where its members are), and from the front rank's position when the route is closed behind the probe.

**With `faceRoute`**, the column forms up along the route:

- **Facing.** Where the straight line from the centre (or the front rank's position) to the goal is blocked, the column faces the route's first stretch instead of the goal: the point the probe would head for from there on the goal's flow field (see "The probe and the trail"; `lookClear` here is a share of the column's width), the field being finished on the spot if still being searched. Where no such point is found it faces the goal. This applies to every forming up, including from the front rank's position.
- **Laying out.** Forming up round the centre (on an order, or after the group was loose), the trail starts behind the centre instead: half the column's depth back against the facing, or, where that walk is not clear, as far back as it is clear less half a cell (the centre itself where that point is blocked or nothing is left). The probe walks out its lead plus one column depth from there along the route, and the front rank stands one column depth on along the trail (no further than the probe got), so the rear rank stands near where the trail starts and the ranks ahead of it lie along the way the probe walked. Without `faceRoute`, a column that forms up in a cramped place, or whose route sets off round a corner, has ranks whose places are in or behind a wall.

## Each step

`updateMarches(marches, grounds, members, rules, dt, tick)` advances every march by `dt` seconds; it is called once per simulation step, before the members move. `grounds(layer)` returns the ground of a layer. When `tick` is a multiple of 8 it first tallies the members. Marches that are not alive, or have arrived and are not winding up, are skipped.

**The tally** (every 8 steps), per member with a march and alive:

- A member with `MEMBER_OUT`, or whose march is not alive or has arrived without winding up, is told to `leave`.
- The rest are counted, with their position sum, engaged (`MEMBER_ENGAGED`) and opposed (`MEMBER_OPPOSED` together with engaged) counts. A member with `MEMBER_FREE` keeps no place and counts no lag.
- For the others, a place that cannot be stood on, or is cut off from its rank's middle by an obstacle, counts as **over**. A member whose place is more than `waitAhead` behind it does not count as lagging. Otherwise its distance to its place, capped at `lagCap`, adds to the lag; members that found their own way this step (`members.apart`) are summed apart.

Then per march: a march with no members counted ends (`alive` false). The column is **draped** over an obstacle when more than max(1, count × `overMin`) places are over; the average lag `lag` then leaves out members finding their own way, so the front rank does not wait for them. `engaged` and `free` are the shares of engaged and free members. The group is **loose** (no places kept) while `hold` is set and more than `holdEngaged` of its members are engaged, or more than half are free; when it stops being loose (and has not arrived) it forms up again round where its members are. `opposedT` is set to `opposedLinger` while any member is opposed, and otherwise counts down by 8 × `dt` per tally.

**The front rank's pace.** The top speed is the group's marching speed `speed`, or its full speed `run` once more than half the members are free. With folded ranks the column trots: when the slowest folded rank's full speed × `trot` is higher, the top speed rises towards it, fully once a rank is stretched to twice its depth. No rank that has to move faster than the front rank (as ranks still in a narrow place catch up with those that spread out ahead) is asked for more than `trot` of its own full speed (or the marching speed, where higher). With `wheel`, a rank's speed relative to the front rank counts multiplied by its wheel factor (see "Ranks and places"), so that limit also holds for the outermost place of a rank on a bend. A rank on a bend behind the front rank closes up along the trail, which offsets its factor, so the ranks before and past a bend keep the column's pace and the front rank slows only while it is on a bend itself. This does not apply once the probe is at the goal and the front rank is less than one column width behind it. The front rank's speed `v` is that top speed × the ground's `speedAt` under the front rank × `speedScale` × a waiting factor:

- The waiting factor is 1 while `lag` is at most `lagFull`, falls linearly to 0 at `lagStop`, is 0 while a holding group has more than `holdEngaged` engaged, and 1 while winding up.
- Where `speedAt` under the front rank is not positive, the goal cell's counts while winding up, otherwise the cell the probe walked through at the nearest trail point; failing that, 1. The front rank never stands for want of ground speed.
- The front rank moves `headingScale(hx, hy)` times as far as `v` says (`v` is reported without that factor), and never past the probe. The probe then walks as far as the front rank did, plus up to one cell more while it is short of its lead.
- Before the first tally the lag counts as `lagStop`, so a new march waits until its members have formed up.

## The probe and the trail

The probe leads the front rank by `ahead` = width ÷ 2 ÷ `narrowIn` + `probePad` along the trail (the distance the ranks need to narrow from full width to nothing, plus the pad). It walks in sub-steps of at most 2 × `scale`:

- **Where to.** Without a flow field it heads straight for the goal. With one, it counts cells along the field from its own cell and heads for the furthest one it can reach in a straight line within max(`lookMin`, width × `lookK`) (the goal itself when that is reached and in sight), so the field's eight-direction route is straightened; with none in sight, one cell along the field's direction. With `lookClear` above 0, it heads instead for the furthest of those cells whose straight walk is also clear when moved `lookClear` × the width to each side (with `flank`, the lesser of the column's width and the usable width at the newest trail point), where there is one, so the straightened route keeps its distance from the corners it goes round; the goal itself is still taken when it is reached and in sight. A field that was evicted is requested again, and the field is marked as used every sub-step.
- **Passage waypoints.** Along a flow-field route, a finite cross-section narrower than `narrow` × the column width supplies a candidate waypoint halfway between its edges. The probe uses that midpoint when the straight walk to it is clear, and otherwise considers the original cell centre. At the exit from a measured passage, the last selected midpoint remains the target until it is within one cell. At a junction the ground can return `undefined` to leave that waypoint to the field.
- **Partial cells.** A probe may occupy a coarse blocked cell with no field direction when `probeBlocked` says its world position is open. It can rejoin the field through an open neighbouring cell whose centre is visible and whose field direction is known. Flow-field routes between distant points still come from the game’s cell layer.
- **Turning.** Its heading (the direction the ranks face) turns at most `turn` radians per second at the speed it walks, and no tighter than a radius of max(`turnR`, width ÷ 2). With `flank`, the width in that radius is the lesser of the column's width and the usable width (left plus right) at the newest trail point, so where the way is narrower than the column it turns as tightly as half the way's width. Within one column width of the goal the radius is `scale`, which in effect lifts the radius limit. While the heading still turns it walks up to `slide` radians off it, towards where it is heading, so the ranks sidestep onto the route.
- **Obstacles.** A sub-step uses `probeBlocked`, including moves inside one cell. The grid fallback checks `blocked` and `canStep` on entering another cell. When the intended sub-step is blocked, the probe tries its cell's flow-field direction if it has one. If it still cannot advance, it takes the goal’s field for the next step or waits in front of a `barred` cell (`pBarred`) when it already has a field.
- **Waiting.** When it has no field direction or visible neighbour to rejoin, it waits for a pending search or heads straight for the goal if the search has finished. It also waits in front of a barred cell. Once the front rank has closed up to a waiting barred probe (within `scale`), the march counts as `blocked`; it walks on when the cell opens.
- **Goal.** Within one sub-step plus `scale` of the goal it moves onto the goal and is done (`pDone`), provided any world-space probe check permits the final segment.

Every `trailStep` of the probe's walk a trail point is recorded, with the probe's heading and the narrow place measured there. The trail holds enough points for the column stretched to `stretchMax` times its depth plus the probe's lead (at most 2048 points); further back than the trail, positions continue in a straight line behind its oldest point.

`marchTrailAt(march, rules, b)` fills `MARCH_POINT` with the trail point `b` behind the probe along the trail, interpolated between trail points: `x`, `y` the position, `hx`, `hy` the heading, `L`, `R` the usable width on the left and right, `lx`, `ly` the direction of the cross-section (pointing right of travel). A negative `b` is ahead of the probe along its heading.

## Narrow places

A narrow place is measured where the probe records a trail point, travelling in the direction from the previous trail point:

- **Supplied cross-section.** `MarchCrossSection` gives a transverse unit vector `(axisX, axisY)`. From the query point, `positive` is the physical distance to the edge along that vector and `negative` the distance in the opposite direction. Distances are non-negative and in world units. Either orientation of the axis is valid. On reversing travel the march assigns the two distances to the corresponding sides of the new heading.
- **Clearance.** Supply the physical edge distances before padding and body radii. Each finite side loses `chokePad` for the trail width, down to zero. Each rank then reserves its own largest member radius when placing its members. A single `Infinity` leaves room on that side for the whole rank to shift away from the other edge. Two infinite distances denote open ground. A finite section with total physical width below `narrow` × column width supplies its axis to the ranks.
- **Grid fallback.** Among four fixed directions (east–west, the two diagonals, north–south), leaving out those whose cosine with the direction of travel exceeds 0.8 in absolute value, the shortest line that hits a large obstacle on both sides within the column's width is the cross-section. An obstacle counts only when it blocks its whole wing: from where the line hits it, it stays solid (or off the map) out to half the column's width, and at least `chokeMin`. The usable widths are the distances to the obstacles less `chokePad` each (not below 0), and the place is narrow when they add up to less than `narrow` × the column's width. The cross-section follows the opening (parallel to the wall), not the column's heading.
- **Nothing found by the grid search.** Both sides count as half the column's width plus its largest member radius, so ranks do not move over. A place with an obstacle on one side only, or one the wings can pass round, is not narrow.
- **Grid search with `flank`.** An obstacle too thin to block its whole wing still counts for the cross-section when it is a wall: from half a cell inside it where the line hits, it stays solid along the direction square to the line, forwards and backwards together, for at least half the column's width (and at least `chokeMin`), sampled every half cell. A corridor between thin walls is then measured straight across. Without this it is measured only along a diagonal, where the walls are thick enough, and passes for as wide as the diagonal is long: ranks square to the corridor then have their outer places in the walls. A boulder shorter than that is still passed round. Where no narrow place is found, what stands within the column's width square to the travel is still recorded on its own side (distance less `chokePad`), with no cross-section direction; sides with nothing count as the whole column width plus the largest member radius, so a rank beside a wall has room to move over. A point whose recorded widths add up to less than `narrow` × the column's width counts as narrow too. A point on a solid cell records nothing.
- **Envelope.** Along the trail, the usable width on each side narrows at most `narrowIn` per unit of travel ahead of a narrow place and widens at most `narrowOut` per unit of travel behind it, so ranks change shape without a jump. Where a narrowing reaches, the narrow place's direction goes with it.
- **Cross-section direction.** At each trail point the cross-section is square to the heading, and turns towards the direction of the narrow place as the usable width drops from `axisFrom` to `axisFull` of the column's width.

`narrowB` is the distance from the probe back to the nearest narrow place on the trail (Infinity: none).

## Ranks and places

Each rank stands on a stretch of the trail, the front rank's leading edge `lead` behind the probe and every rank behind starting where the one ahead ends. In the open a rank's stretch is its own depth (`Formation.rowD`). Where the way is narrower than the rank (usable width less twice the rank's largest radius, against the rank's width), each part of the stretch counts for only that share of its length, so the rank takes a stretch as long as its depth divided by the share that fits, at most `stretchMax` times its depth.

**With `wheel`**, a part of the stretch where the cross-section turns (on a bend, or towards the direction of a narrow place) counts for more, multiplied by the rank's **wheel factor** there: 1 + the turn of the cross-section per unit of trail (measured over one `trailStep` either side) × the distance of the rank's furthest place from the trail (its half width as narrowed, plus how far it is moved over). Ranks on a bend thus take a shorter stretch and stand closer together along the trail, so that their outermost places keep their distance along the outside of the bend. A rank's wheel factor for its pace (see "Each step") is the average over its stretch, and exactly 1 where no part of it is on a bend.

A member's place (`marchSlot`):

- **Folding.** A rank stretched to m times its depth folds once per doubling (fold k while 2^k < m): members with bit k of their place in the rank set drop back, the others move forward, by a quarter of the stretch ÷ 2^k; then they close up sideways behind their neighbours. Each half of a fold takes `foldEase` of that doubling, the staggering first, so no two members cross. With `wheel`, m comes from the usable width at the rank's middle instead of its stretch: the rank's width ÷ (usable width less twice its largest radius), 1 where the rank fits, at most `stretchMax`, so a rank on a bend does not unfold for its shorter stretch.
- **Across the way.** At the place's point of the trail, the room on each side is the usable width less the rank's largest radius. A rank wider than the room closes up sideways in proportion; a rank that fits keeps the trail as its middle line, and is moved over only as far as it needs to keep within the room on both sides (beside an obstacle). The place's direction of travel is square to the cross-section there.
- **In the open** the places are exactly the formation (its rank offsets taken in single precision) moved to the front rank and turned to the trail's heading.

## Steering members

`steerMember(ground, march, rules, row, col, lateral, ux, uy, destX, destY, speed, run, free)` is called for each member after `updateMarches`. `row`, `col` and `lateral` come from the formation the march was made with, (`ux`, `uy`) is where the member stands, (`destX`, `destY`) its own spot at the goal, `speed` and `run` its current and full speed, and `free` whether it acts on its own this step. It returns one of five answers and fills `STEER` (`vx`, `vy`, `set`, `speed`, `apart`); `STEER.speed` is the member's `speed` unless stated otherwise, and `STEER.apart` is false unless stated otherwise. A march that is over answers `STEER_LEAVE` before anything else, and `STEER_IDLE` comes next; while the column winds up, a member that should leave gets `STEER_LEAVE` before the remaining answers.

| Answer | Value | When | What the member does |
|--------|-------|------|----------------------|
| `STEER_LEAVE` | 1 | The march is not alive, or has arrived and is not winding up; while winding up, as in "Arriving and winding up". | It has left the march (the game clears its membership) and makes for its own spot. |
| `STEER_IDLE` | 0 | The march is `blocked` or `loose`, or the member is free. | It moves as if it had no march. |
| `STEER_PUSH` | 2 | Its place is more than `waitAhead` behind it while the group is opposed (`opposedT` > 0). | It stays in the march but walks on along its own route at `STEER.speed`. |
| `STEER_APART` | 3 | Neither its place nor its rank's middle is in a straight line from it. | It finds its own way along its route at `STEER.speed`, and rejoins when it can: `run` when its place is ahead; when behind, its rank's pace, but at least `apartTrail` × `speed` and at most `run`. `STEER.apart` is true. |
| `STEER_KEEP` | 4 | Otherwise. | It keeps its place: it moves at (`STEER.vx`, `STEER.vy`). |

With `STEER_KEEP` the member aims at the point to follow moved ahead by its rank's pace × `leadTime`, at that distance ÷ `leadTime`, at most `run`, and `set` is true. Within 0.5 × `scale` of that point the velocity is zero and `set` is false ("as you were": a game that had the member moving for a reason of its own may leave that be). When its place is more than `waitAhead` behind it, it stands still: zero velocity, `set` true. The point to follow is its place when that can be stood on and is in a straight line; otherwise (an obstacle has cut this side narrower) a point between its rank's middle line and its place (the place itself when it can be stood on and is in a straight line from the middle line), at the share of the width left on this side that its offset is of the half width, so the members beside the obstacle close in instead of crowding at its edge; `STEER.apart` is then true.

The pieces of `steerMember`, for games that steer members their own way:

- `marchSlot(march, rules, row, col, lateral)` fills `MARCH_SLOT`: `x`, `y` the place; `hx`, `hy` the direction of travel there; `cx`, `cy` the point of the rank's middle line level with it; `b` its distance behind the probe along the trail; `l` its lateral offset after folding and narrowing; `half` the half width there (half the usable width where that is less than the column's width, at least half the rank's average spacing); `v` the rank's current speed.
- `marchFollow(ground, ux, uy)`, with `MARCH_SLOT` filled, returns `FOLLOW_SLOT` (0, head for the place), `FOLLOW_SQUEEZE` (1, close in beside an obstacle) or `FOLLOW_APART` (2, find your own way) and, for the first two, fills `MARCH_FOLLOW` (`x`, `y`) with the point to head for; with the chosen point out of sight for a moment, that is the rank's middle point.
- `marchRelease(ground, march, ux, uy, destX, destY)`, with `MARCH_SLOT` filled, tells whether a member should leave while the column winds up.

`STEER`, `MARCH_SLOT`, `MARCH_FOLLOW` and `MARCH_POINT` are single shared objects overwritten by every call; copy what is needed before the next call.

## Arriving and winding up

The march has `arrived` when the probe is at the goal and the front rank reaches it. When there is no narrow place on the trail, or the last rank's rear is more than two trail steps past the nearest one, the front rank stands on the goal, its speed drops to 0, and every member gets `STEER_LEAVE`.

Otherwise some ranks have not passed the narrow place yet, and the column winds up (`tail`): the probe coasts straight on along its last heading (no cell checks, no narrow places measured), the front rank keeps going without waiting for anybody, and members leave one by one. A member leaves when its place has passed the goal, or when no narrow place lies ahead of its place and its own spot is in a straight line from it, or when neither its place nor its rank is in reach. Winding up ends after `tailMax` seconds at the latest; the remaining members then leave as after an ordinary arrival. A march whose members have all left ends at the next tally.

## Turning onto a new route

`rerouteMarch(ground, march, rules, destX, destY, destCell, hold, fx, fy)` turns a marching group onto a new goal without forming up again. The new route's first direction is towards the furthest point of the new goal's flow field in sight of the front rank within the look-ahead distance, chosen as the probe chooses where to head, `lookClear` included (see "The probe and the trail"); it is straight for the goal where the line is clear or no such point exists. A flow field still being searched is finished on the spot first.

- When the cosine between that direction and the front rank's heading is below `rerouteCos`, it returns false and the march is unchanged; the game then starts a new march.
- Otherwise it returns true: the goal, flow field, `hold` and facing are replaced, the stretch of trail ahead of the front rank is dropped, the probe returns to the front rank and walks out its lead along the new route. The trail kept has its widths redone from what was measured at each point: narrowing that came from the dropped stretch is gone, narrow places behind still count. `arrived` and `tail` are left as they are.

**A route closed behind the probe.** While following the trail, the front rank rechecks its own step with `probeBlocked`, including the final segment to the goal before arrival or winding up. A newly blocked segment makes the column form up again from the previous front position. The recorded trail point just ahead is also checked with a zero-length query, falling back to `solid` for its recorded cell. If that point has closed, the column forms up again from the front rank. These checks stop once the column is winding up.

## March state

A `March` is a plain object that the game reads and only the march functions write. `createMarch` creates its properties in a fixed order, because games hash their state in property order:

```
id, trail, rowA, rowW, rowD, rowSp, rowRad, rowRun, rowB, rowLen, rowE, rowK,
alive, layer, destX, destY, destCell, speed, run, hold, engaged, free, cEngaged, cFree, cOpposed, fx, fy,
arrived, blocked, loose, opposedT, n, cnt, lagSum, lagApart, over, sx, sy, cap, width, depth, open, ahead,
rows, tail, tailT,
x, y, hx, hy, px, py, phx, phy, head, rec, v, lag, lead, pDone, pBarred, narrowB, endB, field
```

The fields a game reads:

| Field | Content |
|-------|---------|
| `id`, `alive`, `layer` | Index in the marches list; whether it is in use; its movement layer. |
| `x`, `y`, `hx`, `hy` | The front rank's position and heading (a unit vector). |
| `px`, `py`, `phx`, `phy`, `pDone`, `pBarred` | The probe's position and heading; it has reached the goal; it waits in front of a barred cell. |
| `lead`, `ahead` | How far the front rank is behind the probe along the trail, and how far the probe should lead. |
| `destX`, `destY`, `destCell`, `fx`, `fy`, `field` | The goal, the facing at the goal, and the goal's flow field (null while the straight line was clear). |
| `speed`, `run`, `hold`, `v` | The marching and full speed, whether the group holds, and the front rank's current speed (0 while waiting). |
| `arrived`, `tail`, `tailT`, `blocked`, `loose` | Arrived; winding up and for how long; stopped at a barred cell; not marching in ranks for now. |
| `n`, `lag`, `engaged`, `free`, `cOpposed`, `over`, `opposedT` | From the last tally: member count, average lag, shares engaged and free, opposed count, places over; seconds the group still counts as opposed. |
| `width`, `depth`, `rows` | The column's width and depth unfolded, and its rank count. |
| `narrowB` | Distance from the probe to the nearest narrow place on the trail. |

The other fields are working state. A march's buffers are kept when `createMarch` reuses it.

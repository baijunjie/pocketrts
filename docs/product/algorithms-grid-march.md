# Algorithms: column march (@pocketrts/grid)

The column march system of `@pocketrts/grid`. The package's grid conventions, flow fields and formations are described in `docs/product/algorithms-grid.md`.

A group ordered somewhere together marches as an elastic column. An invisible **probe** walks ahead along the route a single unit would take and records where it went as a **trail**. The **front rank** follows the trail a stretch behind the probe, and the ranks behind it follow one after another, so the column bends round corners. Ahead of a place narrower than the column (a gate, a bridge) the ranks close up and fold into several short ranks, and spread out again behind it.

The march system knows nothing about the game: no sides, buildings, combat or weather. The game describes its map as a `MarchGround` per movement layer (or uses `GridGround`), its units as `MarchMembers`, and rule values as `MarchRules`. Whether a group marches at all (whether it is compact enough to march together), the members' own spots at the goal, unit collisions and how a member walks when it finds its own way stay the game's.

March trajectories and checksums may change between grid versions: see `docs/product/algorithms-determinism.md` "Versions and results".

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
| `pushAhead` | Infinity | yes | While the group is opposed, a member more than this distance ahead of its place may continue on its own route. The default keeps members following their places. |
| `turn` | 1.4 | | The most the probe's heading turns per second. |
| `turnR` | 40 | yes | The column's turning radius is at least this (see "The probe and the trail"). |
| `slide` | 0.6 | | The most the probe walks off its heading, and the most its heading is turned away from the direction it walks where the ranks face along the route further on (see "The probe and the trail"). |
| `lookK`, `lookMin` | 0.75, 320 | `lookMin` | How far the probe looks along the route: width × `lookK`, at least `lookMin`. |
| `probePad` | 48 | yes | Added to the probe's lead over the front rank. |
| `holdEngaged` | 0.15 | | A holding group stops while more than this share of its members are engaged. |
| `trailStep` | 12 | yes | Distance between trail points. |
| `overMin` | 0.03 | | With more than this share of places (and more than one) in or behind obstacles, the column counts as draped over an obstacle. |
| `narrowIn`, `narrowOut` | 0.55, 1 | | The most the width across the route, and separately the usable width, on each side shrinks per unit of travel ahead of a place where it is less, and grows per unit of travel behind it (see "Narrow places"). |
| `chokePad` | 1 | yes | Clearance kept from obstacles beside the trail, on each side: from those of a narrow place, those that limit one side, and the first one along a cross-section. |
| `chokeMin` | 32 | yes | The obstacle on each side of a narrow place must run at least this far along the cross-section. |
| `narrow` | 0.95 | | A place counts as narrow when the widths across the route on its two sides add up to less than this share of the column's width. |
| `stretchMax` | 4 | | The most a rank stretches along the trail; narrower still, its members close up sideways. |
| `axisFrom`, `axisFull` | 0.5, 0.3 | | Width across the route, as a share of the column's width, at which a rank's cross-section starts turning towards the direction of the narrow place, and at which it follows it fully, as far as that direction lies across the column (see "Narrow places" "Cross-section direction"). |
| `foldEase` | 0.3 | | The share of a doubling of a rank's stretch each half of a fold takes. |
| `trot` | 0.88 | | No rank's point on the trail is asked for more than this share of its slowest member's full speed; a column with folded ranks trots, the front rank as fast as every rank can follow at that (see "Each step" "The front rank's pace"). |
| `slack` | 2 | | The column may string out by up to this many times its depth: a rank that cannot keep up with the rank ahead of it falls behind, and the front rank slows in proportion to how far the column has strung out, down to a halt at this much. |
| `rerouteCos` | 0 | | A new route keeps the column when the cosine between its first direction and the front rank's heading is at least this (0 = up to a right angle). |
| `tailMax` | 20 | | The longest the column winds up after the front rank arrives. |
| `opposedLinger` | 5 | | How long a group counts as opposed after a member last had an opponent. |
| `leadTime` | 0.4 | | A member keeping its place aims where its place will be this much later. |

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

**Forming up.** On an order, or when a group resumes marching after breaking ranks, the column forms up along the route around the members' centre. When the existing trail is cut, it forms up from the front rank's position. A blocked starting position moves to the middle of the nearest free cell within 20 cells. A zero-length `probeBlocked` query checks that position, falling back to `solid(cell)`.

- **Facing.** Where the goal is visible the column faces it. Otherwise it faces the first stretch selected on the goal's flow field, finishing a pending search immediately. This uses the look-ahead and clearance rules in "The probe and the trail", with the column's full width before any passage width is known. Where that waypoint is no further away than the facing tolerance, the column instead faces along the route further on as described there under "Facing along the route", turned at most `slide` from the direction of the waypoint; here the line counts even where it turns more than the waypoint would, and also near the goal. It faces the goal if no usable waypoint is found.
- **Laying out.** When forming around a centre, the trail starts up to half the column's depth behind it. If the backward walk is obstructed, its length is reduced to the clear distance less half a cell, down to zero. If this step is blocked the trail starts at the centre. From there the probe walks its lead plus one column depth. The front stands one depth along that route, or as far as the probe got. When forming from the front, the probe walks its lead from the front's position.
- **Starting pace.** The march takes the goal's flow field where the straight line from the start of the trail is blocked. Its lag starts at `lagStop`, so the front waits for the first tally.

## Each step

`updateMarches(marches, grounds, members, rules, dt, tick)` advances every march by `dt` seconds; it is called once per simulation step, before the members move. `grounds(layer)` returns the ground of a layer. When `tick` is a multiple of 8 it first tallies the members. Marches that are not alive, or have arrived and are not winding up, are skipped.

**The tally** (every 8 steps), per member with a march and alive:

- A member with `MEMBER_OUT`, or whose march is not alive or has arrived without winding up, is told to `leave`.
- The rest are counted, with their position sum, engaged (`MEMBER_ENGAGED`) and opposed (`MEMBER_OPPOSED` together with engaged) counts. A member with `MEMBER_FREE` keeps no place and counts no lag.
- For other members, a place that cannot be stood on or is cut off from its rank’s middle counts as **over**. Each member contributes its distance to its place, capped at `lagCap`, even when its place is behind it. The tally omits that distance if the member is more than `pushAhead` ahead of its place and `opposedT` is still positive after this tally updates it, that is, while a member is opposed or within `opposedLinger` seconds of the last tally at which one was. Members away from their places (`members.apart`) contribute to a separate sum.

Then per march: a march with no members counted ends (`alive` false). The column is **draped** over an obstacle when more than max(1, count × `overMin`) places are over; the average lag `lag` then leaves out members finding their own way, so the front rank does not wait for them. `engaged` and `free` are the shares of engaged and free members. The group is **loose** (no places kept) while `hold` is set and more than `holdEngaged` of its members are engaged, or more than half are free; when it stops being loose (and has not arrived) it forms up again round where its members are. `opposedT` is set to `opposedLinger` while any member is opposed, and otherwise counts down by 8 × `dt` per tally.

**The front rank's pace.** A rank's **pace** is `trot` × its full speed (`rowRun`), or the marching speed `speed` where that is higher. The front rank's top speed starts as the group's marching speed `speed`, or its full speed `run` once more than half the members are free, and then, in this order:

- **Folded ranks.** With any rank folded (stretched beyond its depth) the column trots. A rank's fold is its stretch divided by its depth. Closed up, a rank moves as much faster than the front rank as its fold is greater than the front rank's, so the front rank's speed at which rank r moves at its own pace is pace(r) × fold(front rank) ÷ fold(r). The trot is the least of these over all ranks, the front rank included: the front rank as fast as every rank can follow closed up. Where the trot is higher than the top speed, the top speed rises towards it by `smooth`(fold − 1) of the most folded rank (`smooth` as in `docs/product/algorithms-determinism.md`), fully once that rank is stretched to twice its depth; the trot never lowers the top speed.
- **Bend.** The top speed is at most the front rank's pace divided by the front rank's wheel factor (see "Ranks and places"), so the front rank's outermost place keeps within its pace on a bend. Only the front rank's own wheel factor counts here. This does not apply once the probe is at the goal and the front rank is less than one column width behind it.
- **Strung out.** The top speed is multiplied by 1 − (the ranks' gaps added up) ÷ (`slack` × the column's depth), and is 0 once the gaps add up to `slack` × depth (gaps: see "Ranks and places" "Moving on and falling behind"). The further the column has strung out, the slower the front rank goes, so the rear closes up.
- **Closing up at the goal.** Once the probe is at the goal and the column is not winding up, while there are gaps, the top speed is also multiplied by max(`lead` ÷ (`lead` + the gaps added up), 0.4), `lead` being the front rank's distance behind the probe. The front rank then arrives together with the rear, or nearly.

The front rank's speed `v` is that top speed × the ground's `speedAt` under the front rank × `speedScale` × a waiting factor:

- The waiting factor is 1 while `lag` is at most `lagFull`, falls linearly to 0 at `lagStop`, is 0 while a holding group has more than `holdEngaged` engaged, and 1 while winding up.
- Where `speedAt` under the front rank is not positive, the goal cell's counts while winding up, otherwise the cell the probe walked through at the nearest trail point; failing that, 1. The front rank never stands for want of ground speed.
- The front rank moves `headingScale(hx, hy)` times as far as `v` says (`v` is reported without that factor), and never past the probe. The probe then walks as far as the front rank did, plus up to one cell more while it is short of its lead.
- Before the first tally the lag counts as `lagStop`, so a new march waits until its members have formed up.

## The probe and the trail

The probe leads the front rank by `ahead` = width ÷ 2 ÷ `narrowIn` + `probePad` along the trail (the distance the ranks need to narrow from full width to nothing, plus the pad). It walks in sub-steps of at most 2 × `scale`:

- **Where to.** Without a flow field the probe heads straight for the goal. With a field, it looks along the route within max(`lookMin`, width × `lookK`). Among visible waypoints it prefers the furthest whose straight walk is clear when offset to each side by a quarter of the lesser of the column width and the width across the route at the newest trail point. If none has that clearance it takes the furthest visible one. A visible goal reached by the search takes precedence. With no usable waypoint, it heads one cell along the known field direction. A field that was evicted is requested again. The field is marked as used every sub-step.
- **Passage waypoints.** Along a flow-field route, a finite cross-section narrower than `narrow` × the column width supplies a candidate waypoint halfway between its edges. The probe uses that midpoint when the straight walk to it is clear, and otherwise considers the original cell centre. At the exit from a measured passage, the last selected midpoint remains the target until it is within one cell. At a junction the ground can return `undefined` to leave that waypoint to the field.
- **Partial cells.** A probe may occupy a coarse blocked cell with no field direction when `probeBlocked` says its world position is open. It can rejoin the field through an open neighbouring cell whose centre is visible and whose field direction is known. Flow-field routes between distant points still come from the game’s cell layer.
- **Facing along the route.** The probe's heading (the direction the ranks face) turns towards the waypoint it walks for, except where the ranks face along the route further on. That applies while the probe follows a flow field and is at least one column width from the goal. The **facing tolerance** is a quarter of the column width, at least one cell. Following the field from the probe's cell, the candidate is the furthest cell (or the goal itself, where the route reaches it) within the look-ahead distance, in sight or not, up to which every cell of the route lies within the facing tolerance of the straight line from the probe to it; cells within the tolerance of the probe itself do not count. The heading turns towards that line instead of the waypoint only when its cell lies further along the route than the waypoint (any cell does when the probe has no waypoint from the field, none when the waypoint is the goal) and when the line turns the heading less than the waypoint would, so the column never turns ahead of its walk and real corners are turned towards the waypoint. The line is then taken at most `slide` from the direction of the waypoint. The probe still walks for the waypoint and the ranks sidestep the difference.
- **Turning.** The heading turns at most `turn` radians per second at the speed of travel. The minimum turning radius is max(`turnR`, half the lesser of the column width and the width across the route at the newest trail point). Within one column width of the goal the radius limit drops to `scale`. The probe walks for its waypoint at most `slide` radians off its heading, so the ranks sidestep onto the route while the heading still turns, or where it faces along the route further on.
- **Obstacles.** A sub-step uses `probeBlocked`, including moves inside one cell. The grid fallback checks `blocked` and `canStep` on entering another cell. When the intended sub-step is blocked, the probe tries its cell's flow-field direction if it has one. If it still cannot advance, it takes the goal’s field for the next step or waits in front of a `barred` cell (`pBarred`) when it already has a field.
- **Waiting.** When it has no field direction or visible neighbour to rejoin, it waits for a pending search or heads straight for the goal if the search has finished. It also waits in front of a barred cell. Once the front rank has closed up to a waiting barred probe (within `scale`), the march counts as `blocked`; it walks on when the cell opens.
- **Goal.** Within one sub-step plus `scale` of the goal it moves onto the goal and is done (`pDone`), provided any world-space probe check permits the final segment.

Every `trailStep` of the probe's walk a trail point is recorded, with the probe's heading and the narrow place measured there; the widths each point carries are described in "Narrow places". The trail holds enough points for the column stretched to `stretchMax` times its depth and strung out by `slack` times its depth, plus the probe's lead (at most 2048 points); further back than the trail, positions continue in a straight line behind its oldest point.

`marchTrailAt(march, rules, b)` fills `MARCH_POINT` with the trail point `b` behind the probe along the trail, interpolated between trail points: `x`, `y` the position, `hx`, `hy` the heading, `L`, `R` the usable width on the left and right (see "Narrow places" "Usable width"), `lx`, `ly` the direction of the right half of the cross-section and `llx`, `lly` that of its left half. Both directions point right of travel: a place `d` to the right of the trail (negative: to the left) is at the point plus `d` times the direction of its side. They are the same except where one half stays on a wall end (see "Narrow places" "Usable width"). A negative `b` is ahead of the probe along its heading. Between the newest trail point and the probe, and ahead of the probe, the cross-section is the newest point's where a narrow place's direction reaches that point; otherwise each half is turned from the line square to the probe's heading as the newest point's half is turned from the line square to its own heading.

## Narrow places

Each trail point carries two kinds of width on each side. The **width across the route** is what is measured across the probe's route there (below); the probe (its look-ahead clearance and turning radius, see "The probe and the trail") and the direction of the cross-section go by it. The **usable width** is the room along the point's cross-section (see "Usable width" below); the ranks go by it: their stretch, folding and places (see "Ranks and places"), and `L`, `R` of `MARCH_POINT`.

A narrow place is measured where the probe records a trail point, travelling in the direction from the previous trail point:

- **Supplied cross-section.** `MarchCrossSection` gives a transverse unit vector `(axisX, axisY)`. From the query point, `positive` is the physical distance to the edge along that vector and `negative` the distance in the opposite direction. Distances are non-negative and in world units. Either orientation of the axis is valid. On reversing travel the march assigns the two distances to the corresponding sides of the new heading.
- **Clearance.** Supply the physical edge distances before padding and body radii. Each finite side loses `chokePad` for the width across the route, down to zero. Each rank then reserves its own largest member radius when placing its members. A single `Infinity` leaves room on that side for the whole rank to shift away from the other edge. Two infinite distances denote open ground. A finite section with total physical width below `narrow` × column width supplies its axis to the ranks.
- **Grid fallback.** Without a `crossSection` result, a point on a solid cell measures nothing: it records open widths and is not narrow. Elsewhere the grid measures across four axes (east–west, north–south and both diagonals), skipping axes whose absolute cosine with the travel direction exceeds 0.8. The selected cross-section has obstacles on both sides and the shortest total length below `narrow` × the column width. Each obstacle must block its wing out to half the column width and at least `chokeMin` beyond the hit, or form a wall running across the measurement axis for at least max(`chokeMin`, half the column width). This lets a corridor between thin walls supply a cross-section perpendicular to the walls. The trail records the width to each obstacle less `chokePad`, down to zero.
- **One-sided clearance.** Where no cross-section qualifies, obstacles within one column width perpendicular to travel still limit their respective sides. The trail records an unobstructed side as one whole column width plus the largest member radius. Ranks can then shift away from a wall while staying square to their heading. A trail point whose two recorded widths total less than `narrow` × column width also counts as narrow.

- **Envelope.** Along the trail, the width across the route on each side narrows at most `narrowIn` per unit of travel ahead of a narrow place and widens at most `narrowOut` per unit of travel behind it. Where a narrowing reaches, the narrow place's direction goes with it.
- **Cross-section direction.** At each trail point the cross-section is square to the heading, and turns towards the direction of the narrow place as the width across the route drops from `axisFrom` to `axisFull` of the column's width. That share is further scaled by how far the narrow place's direction lies across the column there: with c the absolute cosine between that direction and the line square to the heading, by `smooth`((c − 0.15) ÷ 0.3) (`smooth` as in `docs/product/algorithms-determinism.md`; fixed values, not rules). The direction is thus followed fully within about 63° of the line square to the heading and not at all beyond about 81°: a direction carried along the trail from a narrow place further on, or measured while the heading still lags the travel, can run nearly along the heading, and following it would stand a rank along the route, with neighbouring points whose headings lie either side of it getting cross-sections end for end. This is the direction of both halves of the cross-section, except where one half is turned back at a wall end (see "Usable width" below).

**Usable width.** A rank stands on the cross-section, which is square to its heading or turned towards a narrow place, while the widths across the route are measured square to the travel or across the narrow place; while the column turns round the end of a wall the two lines differ. The usable width on each side is therefore taken along the cross-section itself:

- **Room along the cross-section.** Each half of the cross-section (left and right of the trail point) is a line of its own, along the cross-section's direction except where it is turned back at a wall end (below). The room on a side is from the trail point along its half to the first cell that is `solid` or off the map within one column width, less `chokePad`, down to zero. Where nothing stands that way within one column width, the room is that of an unobstructed side (one column width plus the largest member radius).
- **Wall ends.** Just past the end of a wall, a half's line has swept clear of the wall and would find everything behind it. Instead, a wall end lying up to 0.6 radians behind the half's line (the angle seen from the trail point, towards the rear; a fixed value, not a rule) still holds the rank's end on that side, with a share of 1 − angle ÷ 0.6: the half reaches no further than the wall end's distance divided by that share. Of several such obstacles the one giving the least reach counts, and only while that reach is less than what the line itself meets (one column width where it meets nothing); where the reach grows to that, the wall end lets go.
  - Only a wall holds a rank's end: the obstacle must run on for at least max(`chokeMin`, half the column width) along one of the four measurement axes, as for narrow places (see "Grid fallback" above). Nothing smaller, which a rank passes on both sides, holds it. Nor does a wall end while an obstacle stands square to the half's line towards the rear, within the wall end's distance: there the trail comes out of solid ground.
  - While the wall end holds, the half is turned back towards it, by the angle the wall end lies behind the line, less in proportion to the share that angle is of the angle at which a wall end at that distance lets go; the half is thus back on the line by the time the wall end lets go, without a jump. Where the half so turned meets nothing within its reach and the wall has a far face (a line just short of the wall end meets it within the reach), the half is turned further, towards the least turn at which it meets that face within its reach: fully while the wall end is close behind the line, less and less (by `smooth` of that same share) as it goes towards letting go. The end of the rank then stands on the wall's far face.
  - The room on that side is what the turned half meets, at most its reach, less `chokePad`, down to zero. This applies at any wall end beside the trail, including the posts of a gate in a wall that the column comes straight out of. While one half is turned, the rank is slightly kinked at its trail point.
- **Where the grid does not tell.** Both halves keep the cross-section's one direction, and the room is the width across the route on that side, at a trail point the probe did not walk (laid out when forming up or when a new route drops the stretch ahead, or recorded while coasting as the column winds up), at a trail point on a solid cell, and at a trail point where the ground's `crossSection` supplied the cross-section.
- **Inside of a turn.** On the inside of a turn the room counts no further than the trail's turning radius at that point (from the change of heading between the two neighbouring trail points; a turn of a right angle or more between them counts as the tightest), unless the width across the route on that side is more: a rank end beyond the centre of the turn would walk backwards while the column wheels.
- **Envelope.** Over the whole trail, the usable width on each side narrows at most `narrowIn` per unit of travel ahead of a place with less room and widens at most `narrowOut` per unit of travel behind it, so ranks change shape without a jump. It is redone whenever a trail point is recorded and when the trail is cut for a new route.

`narrowB` is the distance from the probe back to the nearest narrow place on the trail (Infinity: none).

## Ranks and places

Each rank stands on a stretch of the trail, the front rank's leading edge `lead` behind the probe and every rank behind starting where the one ahead ends, or further back by its gap where it has fallen behind (see "Moving on and falling behind" below). In the open a rank's stretch is its own depth (`Formation.rowD`). Where the way is narrower than the rank (usable width less twice the rank's largest radius, against the rank's width), each part of the stretch counts for only that share of its length, so the rank takes a stretch as long as its depth divided by the share that fits, at most `stretchMax` times its depth.

A part of the stretch where the cross-section turns (on a bend, or towards the direction of a narrow place) counts for more, multiplied by the rank's **wheel factor** there: 1 + the turn per unit of trail (measured over one `trailStep` either side) of the half of the cross-section on one side × how far the rank reaches on that side of the trail (its half width as narrowed, plus or minus how far it is moved over towards or away from that side), taking the side where this is more. Ranks on a bend thus take a shorter stretch and stand closer together along the trail, so that their outermost places keep their distance along the outside of the bend. The wheel factor that limits how fast a rank moves (the front rank's top speed in "Each step", a rank catching up below) is the average over the rank's stretch, and exactly 1 where no part of it is on a bend.

**Moving on and falling behind.** Each step, after the front rank has moved, every rank moves on at its own pace (see "Each step" "The front rank's pace"); the ranks are not rigidly coupled.

- **How far a rank may move.** A rank's point on the trail may move at most its pace × `speedScale` × the waiting factor × `headingScale` × the step's seconds. The ground's `speedAt` does not enter for the ranks: only the front rank's speed follows the ground under it, and members slowed by their ground show in the lag, which slows the whole column.
- **Closing up.** A rank moves to where it stands closed up behind the rank ahead of it when it can get there this step.
- **Bend limit.** A rank behind the front rank that would have to move further than that, and is stretched to less than twice its depth, is limited further on a bend: its outermost place may move at most its full speed (or the marching speed where higher) × the same factors, so its point on the trail moves at most that divided by its wheel factor where it stands. The wheel factor counts in full for a rank no longer than its depth, fades by `smooth`(stretch ÷ depth − 1) as it stretches further, and is gone from twice its depth on (a folded rank's cross-section turns because a narrow place is taking it in, which is over in a moment).
- **Falling behind.** A rank behind the front rank that cannot get there moves as far as it may and falls behind: its **gap** is how far it is behind where it would stand closed up. Its front edge goes the same share of its way as its middle may go of its own, so a rank that is growing shorter at the same time (coming out of a narrow place) may move slightly more. The ranks behind it follow it, not the ranks ahead, and it closes the gap on later steps at the same pace. The front rank never falls behind.
- **Standing.** While the waiting factor or `speedScale` is 0, the ranks stand as they are and their speeds are 0. A front rank halted only by the gaps (see "Strung out" under "Each step") still lets the ranks behind move and close up.
- **Speed.** A rank's current speed (`rowV`) is how far it moved along the trail this step per second, reported without the heading factor, like the front rank's `v`.
- **Forming up and new routes.** Forming up afresh clears the gaps; turning onto a new route (`rerouteMarch`) keeps them.

A member's place (`marchSlot`):

- **Folding.** Fold depth depends on the usable width at the rank's middle. The folding ratio m is the rank width divided by the room left after reserving the largest member radius on both sides, bounded between 1 and `stretchMax`. If no room remains, m is `stretchMax`. For each fold k with 2^k < m, members whose place index has bit k set drop back and the others move forward, by a quarter of the stretch ÷ 2^k. Members then close sideways behind their neighbours. Each half of a fold takes `foldEase` of that doubling. This keeps the fold consistent when wheeling shortens a rank on a bend.
- **Across the way.** At the place's point of the trail, the room on each side is the usable width less the rank's largest radius. A rank wider than the room closes up sideways in proportion; a rank that fits keeps the trail as its middle line, and is moved over only as far as it needs to keep within the room on both sides (beside an obstacle). The place lies along the half of the cross-section on its own side of the trail, and the point of the rank's middle line along the half on the middle's side; the place's direction of travel is square to the half it lies on.
- **In the open** the places are exactly the formation (its rank offsets taken in single precision) moved to the front rank and turned to the trail's heading.

## Steering members

`steerMember(ground, march, rules, row, col, lateral, ux, uy, destX, destY, speed, run, free)` is called for each member after `updateMarches`. `row`, `col` and `lateral` come from the formation the march was made with, (`ux`, `uy`) is where the member stands, (`destX`, `destY`) its own spot at the goal, `speed` and `run` its current and full speed, and `free` whether it acts on its own this step. It returns one of five answers and fills `STEER` (`vx`, `vy`, `set`, `speed`, `apart`); `STEER.speed` is the member's `speed` unless stated otherwise, and `STEER.apart` is false unless stated otherwise. A march that is over answers `STEER_LEAVE` before anything else, and `STEER_IDLE` comes next; then a member that should leave (while the column winds up, as in "Arriving and winding up", or on passing its own spot, below) gets `STEER_LEAVE` before the remaining answers.

| Answer | Value | When | What the member does |
|--------|-------|------|----------------------|
| `STEER_LEAVE` | 1 | The march is not alive, or has arrived and is not winding up; while winding up, as in "Arriving and winding up"; on passing its own spot, as below. | It has left the march (the game clears its membership) and makes for its own spot. |
| `STEER_IDLE` | 0 | The march is `blocked` or `loose`, or the member is free. | It moves as if it had no march. |
| `STEER_PUSH` | 2 | Its place is more than `pushAhead` behind it while the group is opposed (`opposedT` > 0). | It stays in the march but walks on along its own route at `STEER.speed`. |
| `STEER_APART` | 3 | Its place is unreachable by a straight walk and the straight line to its rank’s middle is blocked. | It finds its own way at the supplied `run` speed and rejoins when it can. `STEER.apart` is true. |
| `STEER_KEEP` | 4 | Otherwise. | It keeps its place: it moves at (`STEER.vx`, `STEER.vy`). |

**Leaving on passing its spot.** At any time during the march, not only while the column winds up, a member leaves for its own spot (`STEER_LEAVE`) when all of these hold:

- the spot is not ahead of the member along its place's direction of travel (`MARCH_SLOT` `hx`, `hy`; level with it counts as not ahead);
- the spot is nearer than the column's `width`;
- the straight walk from the member to the spot is clear (`lineBlocked` is false);
- no place the member would have with its rank further along the trail, by ½, 1, 1½ and 2 times the member's distance to the spot (the rank keeping its current fold and stretch), is nearer to the spot than the member is now. On a wheel the spot can be behind a member for a moment and ahead of it again once the rank has turned; the member then keeps its place.

A narrow place ahead of its place does not hold it. The column marches on without it.

**Aiming.** With `STEER_KEEP` the member aims at where the point to follow will be `leadTime` later: the point to follow moved on as its place moves while its rank covers its current speed (`MARCH_SLOT.v`) × `leadTime` along the trail. That movement is taken over at most `trailStep` of the rank's way and scaled up to the whole distance. On a straight stretch this is the distance along the facing. On a bend a place on the inside of the wheel hardly moves and one on the outside moves further than the rank's point on the trail, so a member on its place moves as its place does. With `leadTime` 0, or a rank standing, nothing is added. The member moves at the distance to the aim ÷ `leadTime`, at most `run`, and `set` is true. Within 0.5 × `scale` of the aim the velocity is zero and `set` is false ("as you were": a game that had the member moving for a reason of its own may leave that be). A member ahead of the aim moves back toward it, including immediately after the group turns around. The point to follow is its place when that can be stood on and is in a straight line; otherwise (an obstacle has cut this side narrower) a point between its rank's middle line and its place (the place itself when it can be stood on and is in a straight line from the middle line), at the share of the width left on this side that its offset is of the half width, so the members beside the obstacle close in instead of crowding at its edge; `STEER.apart` is then true.

The pieces of `steerMember`, for games that steer members their own way:

- `marchSlot(march, rules, row, col, lateral)` fills `MARCH_SLOT`: `x`, `y` the place; `hx`, `hy` the direction of travel there; `cx`, `cy` the point of the rank's middle line level with it; `b` its distance behind the probe along the trail; `l` its lateral offset after folding and narrowing; `half` the half width there (half the usable width where that is less than the column's width, at least half the rank's average spacing); `v` the rank's current speed along the trail (`rowV`, see "Ranks and places" "Moving on and falling behind").
- `marchFollow(ground, ux, uy)`, with `MARCH_SLOT` filled, returns `FOLLOW_SLOT` (0, head for the place), `FOLLOW_SQUEEZE` (1, close in beside an obstacle) or `FOLLOW_APART` (2, find your own way) and, for the first two, fills `MARCH_FOLLOW` (`x`, `y`) with the point to head for; with the chosen point out of sight for a moment, that is the rank's middle point.
- `marchRelease(ground, march, ux, uy, destX, destY)`, with `MARCH_SLOT` filled, tells whether a member should leave while the column winds up.

`STEER`, `MARCH_SLOT`, `MARCH_FOLLOW` and `MARCH_POINT` are single shared objects overwritten by every call; copy what is needed before the next call.

## Arriving and winding up

The march has `arrived` when the probe is at the goal and the front rank reaches it. When there is no narrow place on the trail, or the last rank's rear is more than two trail steps past the nearest one, the front rank stands on the goal, its speed drops to 0, and every member gets `STEER_LEAVE`.

Otherwise some ranks have not passed the narrow place yet, and the column winds up (`tail`): the probe coasts straight on along its last heading (no cell checks, no narrow places measured), the front rank keeps going without waiting for anybody, and members leave one by one. A member leaves when its place has passed the goal, or when no narrow place lies ahead of its place and its own spot is in a straight line from it, or when neither its place nor its rank is in reach. Before and during winding up, a member also leaves on passing its own spot (see "Steering members" "Leaving on passing its spot"). Winding up ends after `tailMax` seconds at the latest; the remaining members then leave as after an ordinary arrival. A march whose members have all left ends at the next tally.

## Turning onto a new route

`rerouteMarch(ground, march, rules, destX, destY, destCell, hold, fx, fy)` turns a marching group onto a new goal without forming up again. The new route's first direction is towards the furthest point of the new goal's flow field in sight of the front rank within the look-ahead distance, chosen with the same clearance preference as the probe (see "The probe and the trail"); it is straight for the goal where the line is clear or no such point exists. A flow field still being searched is finished on the spot first.

- When the cosine between that direction and the front rank's heading is below `rerouteCos`, it returns false and the march is unchanged; the game then starts a new march.
- Otherwise it returns true: the goal, flow field, `hold` and facing are replaced, the stretch of trail ahead of the front rank is dropped, the probe returns to the front rank and walks out its lead along the new route. The trail kept has its widths redone from what was measured at each point: narrowing that came from the dropped stretch is gone, narrow places behind still count. `arrived` and `tail` are left as they are.

**A route closed behind the probe.** While following the trail, the front rank rechecks its own step with `probeBlocked`, including the final segment to the goal before arrival or winding up. A newly blocked segment makes the column form up again from the previous front position. The recorded trail point just ahead is also checked with a zero-length query, falling back to `solid` for its recorded cell. If that point has closed, the column forms up again from the front rank. These checks stop once the column is winding up.

## March state

A `March` is a plain object that the game reads and only the march functions write. `createMarch` creates its properties in a fixed order, because games hash their state in property order:

```
id, trail, rowA, rowW, rowD, rowSp, rowRad, rowRun, rowB, rowLen, rowE, rowV, rowGap,
alive, layer, destX, destY, destCell, speed, run, hold, engaged, free, cEngaged, cFree, cOpposed, fx, fy,
arrived, blocked, loose, opposedT, n, cnt, lagSum, lagApart, over, sx, sy, cap, width, depth, open, ahead,
rows, tail, tailT,
x, y, hx, hy, px, py, phx, phy, head, rec, v, lag, lead, pDone, pBarred, narrowB, endB, field
```

The fields a game reads:

| Field | Content |
|-------|---------|
| `id`, `alive`, `layer` | Index in the marches list; whether it is in use; its movement layer. |
| `x`, `y`, `hx`, `hy` | The front rank's position and interpolated trail heading. |
| `px`, `py`, `phx`, `phy`, `pDone`, `pBarred` | The probe's position and heading; it has reached the goal; it waits in front of a barred cell. |
| `lead`, `ahead` | How far the front rank is behind the probe along the trail, and how far the probe should lead. |
| `destX`, `destY`, `destCell`, `fx`, `fy`, `field` | The goal, the facing at the goal, and the goal's flow field (null while the straight line was clear). |
| `speed`, `run`, `hold`, `v` | The marching and full speed, whether the group holds, and the front rank's current speed (0 while waiting). |
| `arrived`, `tail`, `tailT`, `blocked`, `loose` | Arrived; winding up and for how long; stopped at a barred cell; not marching in ranks for now. |
| `n`, `lag`, `engaged`, `free`, `cOpposed`, `over`, `opposedT` | From the last tally: member count, average lag, shares engaged and free, opposed count, places over; seconds the group still counts as opposed. |
| `width`, `depth`, `rows` | The column's width and depth unfolded, and its rank count. |
| `rowV`, `rowGap` | Per rank: its current speed along the trail (without the heading factor), and its gap behind the rank ahead of it (see "Ranks and places" "Moving on and falling behind"). |
| `narrowB` | Distance from the probe to the nearest narrow place on the trail. |

The other fields are working state. A march's buffers are kept when `createMarch` reuses it.

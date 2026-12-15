# Column march: how RTS games march large armies through difficult terrain

Research behind the rebuild of the column march of `@pocketrts/grid` (see `docs/product/algorithms-grid-march.md`) for large armies: what is known about how Age of Empires IV and related games handle turning back, narrow crossings, towns and scattered obstacles, the takeaways for a deterministic grid march, and why the march as it stood before the rebuild (grid 0.7) failed on each of these terrains.

## Sources and labels

Labels: **[dev]** stated by developers or official patch notes; **[data]** a value in Age of Empires IV's attribute data (community export at https://github.com/aoemods/attrib, field names only, so what they do is inferred); **[players]** observed by players; **[inference]** our reading.

No developer has published how Age of Empires IV moves formations. The attribute data is the best primary source; one of its values (catch-up speed 40%) matches the patch notes, so the export is trustworthy.

## General movement

- **Formations are parametric grids per unit class** [data]: generators `land_box_fill` (default), `land_line`, `land_spread` (zigzag rows), `land_wedge`; each rank binds a set of unit classes with a column count, spacing, offset from the previous rank and zigzag flag. Line order front to back: scouts, rams and elephants, cavalry, infantry and ranged, siege, monks, heroes. Wider armies add rows, not columns.
- **Marching formation and arrival formation are separate layouts** [data] (`destination_formations` with `place_behind_previous_rank`). Age of Empires II switches orders over 10 tiles to an unselectable *Marching* formation (the line turned 90°, a column), narrow enough for gaps in trees and walls, and back to the chosen formation near the goal [dev, via openage reverse engineering: https://simonsan.github.io/openage-webdocs/sphinx/doc/reverse_engineering/game_mechanics/formations.html].
- **A virtual leader carries the group path** [data]: a separate `formation_leader` agent with no avoidance; every member follows its own spot relative to it. Members steer by weighted influences: goal, flow field, avoidance, separation (0.8 m), formation spot.
- **Speed matching** [dev + data]: members ahead of their spot slow to 50%, members behind speed up by at most 40% (`spot_catchup_speed_increase_factor=0.4`, patch 11009 and Season Four notes); a member more than 50 m from its spot stops following it (`max_follow_distance_metres=50`); a formation stuck for 2 s counts as stalled.
- **No gathering before moving** [data + inference]: selected units are clustered by distance (5 m), each cluster forms its own formation, clusters merge when they come close (0.5 s delay), and a formation regroups 2 s after losing a member. Units hold 0.125–0.75 s after an order, then go.

## Turning back

- **Spots are reassigned instead of rotating the formation** [data + inference]: `cone_angle_in_degrees_for_spot_reassignment=110`. A new heading more than about 110° off the current one reassigns spots so the rear becomes the front; smaller turns rotate the formation at a limited rate (`rotation_degrees_per_second=120`).
- Pottinger (Age of Empires programmer) [dev, https://gamedeveloper.com/programming/implementing-coordinated-movement]: a box ignores direction changes; a line stops, turns, recomputes spots and re-forms, filling spots from the centre outwards with a greedy choice by distance and expected collisions.
- The failure to avoid [players, https://forums.ageofempires.com/t/pathfinding/242699]: large groups that "fold back on themselves over and over" and "keep going straight for a while" on a 180° turn.

## Wide formations on bends

A rank of width W turning on a bend of radius R (measured at its middle) sweeps a fan: its outer end walks (R + W/2) ÷ R as far as its middle, and once R < W/2 its inner end walks backwards. A large army in a line formation is wide, so every bend of the route either slows the whole column to its outer end's pace or tears the ranks. Games and drill avoid this rather than solve it:

- **Cap the marching width; armies grow in depth** [data]: Age of Empires IV's formation ranks have a fixed column count per unit class (16 for infantry, 8 for cavalry, 5 for siege); a larger army adds rows, not columns, so a marching block never gets wider than about 16 files. Age of Empires II marches long orders as a column [dev, reverse engineering]; tabletop rules and historical armies reform into a march column deeper than wide to move ([Warhammer: The Old World marching columns](https://warhammer-community.com/2023/11/06/old-world-almanack-the-movement-phase-introduces-marching-columns)); Company of Heroes uses a staggered column on roads.
- **Deploy at the goal, not on the way** [dev + data]: the arrival formation is a separate layout (Age of Empires IV `destination_formations`, Pottinger's line that stops and re-forms), so the wide line exists only where the army stops.
- **Successive pivots** [drill]: in a column turn every rank turns on the same pivot point as the rank ahead of it, each member lengthening or shortening its step to reach it ([Army column movement](https://thedrillmaster.org/2012/10/15/the-column-movement-for-each-service/), [Civil Air Patrol columns](https://www.capmembers.com/media/cms/LDG6_Columns_DC351C2EA653B.pdf)). This works because the column is a few files wide; a wide line wheels only slowly.
- **Limit the rotation, cap the catch-up** [data]: Age of Empires IV rotates a formation at most 120° per second and lets a member behind its spot go at most 40% faster, so on a bend the outer members fall behind and catch up rather than sprinting; past 110° spots are reassigned instead.
- **Slow the wheel to the outer file's pace**: one small project caps the wheel so the outer file never exceeds walking pace, inner files taking shorter steps ([Breach PR #126](https://github.com/SSidey/Breach/pull/126)); another treats turns as re-forms ([Breach PR #78](https://github.com/SSidey/Breach/pull/78)). Correct, but a wide formation then crawls on every bend.
- **Size the line from the free width ahead**: a Spring RTS AI sizes an attack group's line from the free width across the path about 3 seconds ahead and falls back to plain path following below 2 files ([CircuitAI PR #82](https://github.com/tellistone/CircuitAI-wires3/pull/82)).

Taken together: the march width should be bounded by the route (its room and its bends) and by an absolute cap, the army made deep instead, and the chosen formation laid out only at the goal.

## Narrow crossings (bridges, gates, passes)

- Pottinger's three tools [dev]: **scaling** (close up the spacing), **ordered obstacle avoidance** (break the formation at the obstacle, re-form behind it), **halving and rejoining** (split the formation in two at a chosen point and merge after the obstacle). Collisions are resolved pairwise from the highest priority down, the pushed unit inheriting the pusher's priority; "without a solid, well-defined priority system, you're likely to see units doing a merry-go-round dance".
- Age of Empires IV resolves contested clearance by rank: a winner chosen by rank counts as infinite mass and the loser is pushed aside (`rank_winner_is_infinite_mass`), with soft collisions, lateral slip, and stationary units written into path costs so later units route round them [data].
- Gates jam in Age of Empires IV when a walled base is crowded [players, https://steamcommunity.com/app/1466860/discussions/0/3426697823607751704]. There is no explicit column scheduling at a choke in the data [inference]: the queue emerges from spots, flow field and pushing, which is where the jams come from.

## Towns: several streets and gates

- Pathfinding is a portal graph over tiles with Fast Marching flow-field "cards" cached per tile [data], the architecture of Supreme Commander 2's flow-field tiles (Emerson, Game AI Pro ch. 23).
- The group shares one path through its leader; members leave their spot locally to use a neighbouring gap [inference]. Nothing in the data splits a group across several gates on purpose; units pushed aside may use a neighbouring one. Splitting by capacity looked like a place to do better; the rebuild keeps to the one route (takeaway 7).

## Scattered obstacles (forest)

- Age of Empires II breaks a formation round a single small obstacle and lets each unit walk round it [dev, reverse engineering]; its marching column exists to pass gaps in trees.
- Age of Empires IV avoidance aims at the centre of gaps between obstacles (`m_gap_detection_use_gap_center`) and treats stationary obstacles, moving units and boundary cells separately [data].
- Company of Heroes switches the formation by the terrain under the squad leader: wide wedge in the open, tight wedge in confined ground, staggered column on roads [dev, second-hand summary of Jurney's talk].

## Takeaways for a deterministic grid march

1. One group route, members following spots relative to it; a member far from its spot finds its own way and rejoins.
2. The marching shape is not the arrival shape: the column's width is bounded by the room, by the bends of the route and by an absolute cap (down to single file), the army growing in depth instead; the arrival formation is laid out at the goal.
3. Past about 110° the column reverses (spots reassigned, rear becomes front), it does not wheel round itself.
4. Narrow places are crossed by an explicit, deterministic queue, not by pushing. The rebuild decided otherwise: the column files through in its own flow order (block by block, row by row), so the order is the column's, but units on their own way do not queue for each other: friendly units collide softly and pass through each other, which no army can jam.
5. A strict priority breaks every contest for room; a timeout replans. The rebuild decided otherwise, with soft friendly collision as in 4: a unit gives way by how firmly the other stands (on its spot, keeping its place in a column, or neither) and by size, and nobody waits for a contest to be broken (see `docs/product/algorithms-grid-march.md` "Unit motion").
6. Speed matching: wait at 50%, catch up by at most 40%, detach beyond a distance. The rebuild decided otherwise: the march pace is the slowest unit's full speed and no unit ever goes above its own full speed, so nobody has speed in hand to catch up with. The front rank never stops for a member: it slows smoothly while a member that cannot come up with its place at its own full speed is off it (`MarchRules.catchUp`), and a member further than `MotionRules.detach` from its place that has come no nearer to it for `stuck` seconds leaves the column and walks on to its spot alone (see `docs/product/algorithms-grid-march.md` "Waiting for a member" and "Unit motion").
7. Several openings side by side are the forest's case, not routes to share an army out over: the group keeps its one route and its one column. The rebuild decided that what the column passes on both sides parts it: where the wall between openings is narrower than the column marches wide, its rows stand in parts, one for each opening, every member through the opening nearest it but none given more of the column than its share of their widths, and the parts are one row again behind the wall; openings further apart are not used together (see `docs/product/algorithms-grid-march.md` "Narrow places").

## Why the march of grid 0.7 fails

The design of grid 0.7: one probe walks the route ahead and leaves a trail; every rank of the formation follows that trail, each member keeping its rank, place and lateral offset for the whole march; ahead of a narrow place ranks stretch along the trail and fold into short ranks, at most `stretchMax` (4) times their depth.

| Terrain | Failure | Cause in the design |
|---------|---------|---------------------|
| Bends with a large army | Ranks sweep a wide fan on every bend: the column crawls at the outer end's pace, or the ranks tear and the inner ends walk backwards | The column is as wide as the chosen formation (a line of 549 units), for the whole march; nothing bounds the width by the bends of the route |
| Turning back | The column walks a loop round itself; the rear stands while the front comes round | The probe can only turn at its turning radius; ranks and places are fixed for the march, so the rear rank can never become the front (`rerouteMarch` refuses a reversal and a new march re-forms round the centre) |
| Bridge, narrow gate | Ranks wider than 4× the opening squeeze sideways into each other; the column jams at the entry and members go apart | Folding is capped at `stretchMax`; a rank of 30 cannot become 15 ranks of 2; there is no queue order at the entry |
| Town, several gates | The whole army files through one gate while the others stay empty; streets beside the route are unused | One trail, one route, one column |
| Forest | Places fall in trees, members go apart, the column counts as draped and the front waits | Places are rigid offsets from the trail; the narrow-place measure needs walls on both sides, and scattered trees are neither open nor narrow |

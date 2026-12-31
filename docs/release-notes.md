# Package release notes

## January 2027 exclusive camera gestures

`@pocketrts/input` 0.18.0 changes [`pinchMode: 'exclusive'`](../packages/input/README.md#choosing-how-two-fingers-move-the-camera)
to lock each pair to a pan, zoom or turn. Turning requires `rotate: true` and `camera.twist` enabled.
A zoom or turn stays anchored at the starting midpoint, or at the view centre while following.

Both fingers must move beyond `pinchSlop` before the camera acts in exclusive mode.
Use the default `'combined'` mode for simultaneous gestures or a pinch with one stationary finger.
Forward the full `pinchStep` result. The optional `span0` and `deltaA` fields help the controller
compare turning with other motion in screen units and track both fingers across frames.
Wheel and trackpad controls are unchanged.

## December 2026 animated unit culling

`@pocketrts/three` 0.7.0 adds optional frustum filtering for direct batch submissions.
After choosing a detail level, call `batches.at(level).addIfVisible(draw, frustum)`.
For a separate test, use `unitInFrustum(model, draw, frustum)`.
The model caches frame radii on demand. Two-bone models and transitions still draw.
Keep using `add(draw)` for custom vertex motion and offscreen shadow casters.
Existing submissions and SceneKit picking and detail selection are unchanged.

## December 2026 bucket performance

`@pocketrts/grid` 0.23.1 skips empty spans when rebuilding sparse grids and reduces
the work of narrowing rows and tracking motion on engines without a JIT. The API,
cell and slot order, group rules and contact bounds are unchanged from 0.23.0.

A position just inside the right or bottom edge now stays in the last cell when
division by the cell size rounds up to the grid dimension. Simulations using such
positions can find previously missed neighbours and produce different results.
The save format is unchanged. Keep all peers on one version and use the original
version for replays.

## December 2026 bucket queries

`@pocketrts/grid` 0.23.0 adds optional group indexing, contact bounds for moving bodies
and a reusable `BucketRows` cursor. See [Bucket queries](rts-integration.md#bucket-queries)
for the update order and examples. Rebuild the index after slot reuse and report displacement
from the indexed position after every move. Check that any distance bound includes ties
and all applicable bonuses before using it to prune later rows.

Ordinary in-grid queries retain their order and results. `forEachNear` now clamps very large
ranges, including Infinity, without 32-bit wraparound. Building with more live entities than
capacity throws `RangeError`. Re-test simulations that used oversized ranges or exceeded
capacity. Use one grid version on all peers and replay recordings with their original version.

## December 2026 fixed-step simulation batches

`@pocketrts/sync` 0.3.0 adds [`planStepBatch`](../packages/sync/README.md#optional-fixed-step-batching) for local simulations.
It uses recent tick cost to split a backlog, lets a command get an earlier reply and
reports when another batch can start on a worker reply. Existing clients keep their
scheduling behaviour. The snapshot format and session messages are unchanged.

## December 2026 member steering and line reach

`@pocketrts/grid` 0.22.4 measures the walk from a place to its destination once and skips
clearance probes that cannot change a member's choice. The layout skips detailed checks
behind a place when the whole row fits. `lineReach` reuses sample coordinates and keeps
the same sample positions and directed `stuck` calls, including at corners.

March results and the save format are unchanged from 0.22.3 for consistent ground queries.
Treat `standable`, `lineBlocked` and `lineReach` as queries. Their call counts can change.
For the same walk, `lineBlocked` must agree with `lineReach` below 1.

## December 2026 rejoining a moving column

`@pocketrts/grid` 0.22.3 fixes premature departures from a column. This changes march trajectories and checksums.
With `MoveOrder.assembly` omitted, a member that gives way or takes a detour can keep following its moving place even when the gap grows.
At the `stuck` timeout a member beyond `detach` walks on alone only if it has failed to gain on its place
and its net displacement is at most its radius. Explicit assembly orders keep their existing behaviour.

No order changes are required. Include `Motion.work.lagX` and `lagY` when saving motion state by hand.
Use the same version on all peers, replay recordings with their original version and re-test movement
after upgrading.

## December 2026 column layout performance

`@pocketrts/grid` 0.22.2 skips detailed look-ahead where the entire rank fits throughout
an undivided stretch. It reuses clear sections when checking for narrow passages and
matches obstacles across adjacent trail points in one pass. March results, probe timing,
the public API and the save format are unchanged.

## December 2026 column march performance

`@pocketrts/grid` 0.22.1 reuses obstacle classifications within each probe walk and stops checking
clearance once both sides are obstructed. At passage exits and when choosing a waypoint, it checks
side clearance from the furthest visible candidate back. Treat `MarchGround.solid` and `lineBlocked`
as queries. Their call order and count can change. The route and formation rules, public API and
save format are unchanged.

## December 2026 on-demand flow directions

`@pocketrts/grid` 0.22.0 adds `FlowFields.finishOnDemand(field)` and `flowDirection(field, cell)`.
Supply `FlowLayer.snapshot()` to capture stable costs and step rules for short synchronous routes.
`GridGround` uses this automatically on those layers. Leave it out to keep full synchronous searches.
Both paths use the same direction choices, ties and per-step queue. The save format is unchanged.

`maxOnDemand` defaults to 16 retained searches. Older ones keep settled directions and can restart
when queried farther away. Reading `dirs` or saving fills in the entire result synchronously.
Allow time for that work when saving many fields together.

## December 2026 flow field search performance

`@pocketrts/grid` 0.21.2 reuses distances while removing the shortest route from the heap and checks each
straight neighbour together with the next diagonal neighbour. Both `finish` and `maintain` keep the same
visit order, direction choices, heap pop budget and snapshot format.

## December 2026 flow field and column march performance

`@pocketrts/grid` 0.21.1 skips `canStep` and `canStepDiag` when a route cannot improve a cell's distance.
Treat these callbacks as passability queries. Their call count can decrease even though directions, tie-breaking
and the search budget stay the same.

Column marches reuse the slope of each sampled passage width within a layout. The calculation keeps the same
precision and arithmetic order. The public API and snapshot formats are unchanged.

## December 2026 finger pan and zoom modes

`@pocketrts/input` 0.17.0 adds [`pinchMode`](../packages/input/README.md#choosing-how-two-fingers-move-the-camera)
to `CameraController`. The default `'combined'` keeps simultaneous panning and zooming. Choose `'exclusive'` to
lock each touch gesture to a pan or a zoom after the initial movement exceeds `pinchSlop` (6 screen units by default).
A locked zoom ignores midpoint drift and keeps following. Twist controls, wheel and trackpad behaviour are unchanged.

Forward the full step from `GestureRecognizer` or `pinchStep` so the controller can use the new optional
`spanDelta` and `singlePointer` fields to distinguish staggered finger movements.

## December 2026 page guards

`@pocketrts/input` 0.16.0 adds `@pocketrts/input/page/kit` with three independent, opt-in guards. Existing entry points
are unchanged.

- `mountZoomReset` returns the page to its normal size after a player zooms it. iOS Safari occasionally keeps the zoom
  until the next pinch.
- `mountBackGuard` absorbs an accidental back navigation and tells the game. It needs a press or key from the player before
  it can act, and again after each absorbed one.
- `mountEdgeSwipeGuard` prevents the default of touches at the sides of the screen, where iOS Safari starts its back and forward
  swipes, on the surfaces you choose. Touches it guards produce no click. It has not been tested against the swipe on a
  physical device.

[Mount them for the length of a match](rts-integration.md#keep-the-browser-from-interrupting-a-match).

## December 2026 limit for pushes out of obstacles

`@pocketrts/grid` 0.21.0 adds an optional last argument to `ObstacleContacts.settle`: `maxPush`, in world units. Only
places nearer than that count, and the result is `stuck` if there is none. Without it every result is the same as in
0.20.0.

[Pass it](rts-integration.md#walls-and-blocked-cells) when units move step by step. An unlimited call can move a body
several cells at once, and a unit whose pivot was pressed into a blocked cell can come out behind the building. The limit
changes where units end up, so adopt it on every peer of a match together.

## December 2026 body contacts with walls and HUD scaling

Both additions are opt-in. Existing entry points, wire formats and simulation results are unchanged.

| Package | Version | Adoption |
|---|---|---|
| `@pocketrts/grid` | 0.20.0 | [`ObstacleContacts`](rts-integration.md#walls-and-blocked-cells) moves discs and oriented boxes out of walls along cell chains and out of blocked cells, or reports `stuck`. `bodyRectGap` measures the reach to a building. |
| `@pocketrts/input` | 0.15.0 | [`mountHudScaling`](rts-integration.md#fit-a-dom-hud-to-small-screens) fits a DOM HUD to screens smaller than its layout, and `elementFrame` converts between client and element coordinates. |

- `settle` returns the nearest clear position on the pivot's side of a wall, found in one call. It is meant to run after
  `stepMotion`, which still checks terrain with the unit's radius. Moving units this way changes a game's own
  trajectories, so adopt it on every peer of a match together.
- `mountHudScaling` manages the root's inline position, size and transform while it is scaled and restores them
  afterwards. Replace `100dvh` inside the root with `var(--hud-height, 100dvh)`.

## December 2026 quicker returns to a lockstep match

`@pocketrts/lockstep` 0.7.0 lets a returning player keep its local world in two cases that used to need a snapshot. No
import, message or simulation result changes, so peers on 0.6.0 and 0.7.0 can share a match. The second case works fully
only when every peer runs the new version.

- **Connection lost while a batch is with the simulation.** `AsyncMatch.retained` is now true in this case. `reconnect`
  opens the channel, waits up to five seconds for the batch to be answered and resumes from the slot it reached. It
  resolves false if the simulation fails or stays busy. Fall back to a snapshot then, as `MatchRecovery` does when
  `attach` returns false.
- **Back before the host announced the drop.** The others used to close the replacement link along with the old one, or
  the host refused the recovery with `unavailable`. They now keep the link, and the host answers the request once the
  drop is ordered. The same goes for a former host that is back while the match changes hosts. The `dropped` hook of
  `Lockstep` has a new third argument, `gone`. Games that wire it themselves should close the link only when it is false,
  as in the
  [integration guide](netplay/integration-guide.md#opting-into-match-recovery).

## December 2026 instanced sprites, cached portraits, on-screen controls and room finding

Existing entry points keep working and no wire protocol changes. Every addition is opt-in.

| Package | Version | Adoption |
|---|---|---|
| `@pocketrts/three` | 0.6.0 | `sprites/core` and `sprites/kit` draw health bars, rings, names, particles and trails from one growing atlas. Give the terrain a `renderOrder` below -1 when you use the `ground` layer. `portraits/core` and `portraits/kit` draw portraits with a renderer you already have and cache them by key. Include everything the picture depends on in the key. |
| `@pocketrts/input` | 0.14.0 | `controls/core` and `controls/kit` add a joystick, slider, held button, compass and tap or hold press on elements you own. Remove click listeners for the same action, and call `release()` when the layout switches. |
| `@pocketrts/net` | 0.12.0 | `RoomFinder` owns the room list, the connection and one attempt at a time until a session takes over. `joinRoom` accepts an optional `AbortSignal` as its fifth argument. |

- Sprite positions in the atlas are texels, so a sprite added in the middle of a frame leaves the ones already written
  valid. Atlas textures hold premultiplied display values. Code that blends in another space passes its own `color`
  function to the layer.
- `RoomFinder` verifies the player once for the list and the room together. After a cancelled or half-finished attempt it
  opens a new connection, and a protected service then verifies again.

## December 2026 marching columns keep moving

`@pocketrts/grid` 0.19.0 removes two cases in which a whole marching column crawled or stood still with the way ahead
clear. The API is unchanged. Marching results change: trajectories and checksums differ from 0.18.0, so upgrade every
peer of a match together, pin the same version for replay playback, and recheck saved games and reference runs.

- A place that stands until the ranks ahead have moved on no longer holds the front rank back. Columns filing through
  a gate into a camp, or drawing out between buildings, keep their pace.
- A member behind a place that is itself coming up with the column slows the front rank to no less than half that
  member's speed, where it used to bring it to a stand. After a narrow gate the slowest units can trail the column by
  a few cells for some seconds and close up on the way.
- Winding up at the goal runs its course. It used to end early whenever the column crawled. With the goal on or just
  behind a gate, the ranks still before the gate now wait in formation for the ranks ahead to pass, up to the time
  allowed for winding up, and the last units can arrive several seconds later than before. Behind a door before the
  goal the rear comes up at the pace: the army is in place sooner, with units pressing on each other for a moment
  where they come out of the door.

## December 2026 scene outlines, HUD action menus, directed navigation and match recovery

All four packages retain their existing entry points. No signaling or lockstep protocol change is required.

| Package | Version | Adoption |
|---|---|---|
| `@pocketrts/three` | 0.5.0 | [Screen-space outlines](rts-integration.md#screen-space-outlines) are opt-in. Bind IDs in the application's materials and check support before drawing. Geometry outlines remain available. |
| `@pocketrts/input` | 0.13.0 | [Action menus](rts-integration.md#dynamic-action-menus) hold the displayed choice during a press. Remove duplicate activation handlers and validate the original choice in the application. |
| `@pocketrts/grid` | 0.18.0 | [Directed searches](rts-integration.md#directed-reachability) distinguish a proven obstruction from an exhausted budget. Changing destination selection can change replays. Use the same rules and version on every peer. |
| `@pocketrts/net` | 0.11.0 | [Match recovery](rts-integration.md#coordinate-match-recovery) coordinates retries and snapshot fallback. Keep credentials private and wait for ordered handback before enabling player input. |

## December 2026 pointer lock and HUD controls

`@pocketrts/input` 0.12.0 adds [virtual cursor and HUD](rts-integration.md#virtual-cursor-and-hud) Kits for browser pointer lock,
tooltips, card gestures and horizontal scrolling. All 0.11.0 imports remain available. The HUD Core
also resolves through `@pocketrts/input/hud`. Mount pointer lock before window capture listeners
and remove overlapping gesture handlers when adopting the Kits.

## December 2026 battlefield gestures and batched matches

- `@pocketrts/input` 0.11.0 adds [per-press gestures](rts-integration.md#map-one-press-at-a-time) to the battlefield Core and Kit. Existing mappings remain the default. Use the Kit's `press` option to route a drag, return `null` to leave a button to another binding, and choose when to sample selection modifiers.
- `@pocketrts/lockstep` 0.6.0 adds [batched simulation](rts-integration.md#run-a-batched-simulation) through `connectAsyncMatch` in `/kit`. The synchronous `connectMatch` entry and the wire protocol stay available. Save the authoritative state and its next slot together.

## December 2026 battlefield, scene and match Kits

Existing imports remain available. See the [integration examples](rts-integration.md) for the new entry points.

| Package | Version | Integration notes |
|---|---|---|
| `@pocketrts/input` | 0.10.0 | `battlefield/kit` owns pointer capture and gesture cancellation. Remove competing map listeners, keep hit testing in the game and dispose the binding on unmount. |
| `@pocketrts/three` | 0.4.0 | `scene/kit` manages batches and per-frame picking. Give each model a conservative radius and submit stable IDs. Dispose the scene layer before releasing shared assets. |
| `@pocketrts/lockstep` | 0.5.0 | The new `kit` entry drives synchronous worlds. Core also reports comparisons through the optional `checked` hook. Keep worker scheduling in Core and apply control changes in turn order. |
| `@pocketrts/net` | 0.10.0 | Use `connectSeats` from `lobby/kit` on all peers of a host-authoritative match. Keep the original playing lobby and check `canAct` after reconnecting. |

Use the same match code and return policy on every candidate host. Checksums detect divergence in cooperating clients. They do not prevent cheating. The signaling service is unchanged.

## December 2026 camera reset

`@pocketrts/input` 0.9.0 adds `CameraController.reset(true)`. Call `update(dt)` each frame with elapsed seconds to ease the enabled axes back to their home orientation about the view centre. The shortest turn can end at `homeYaw` plus a whole number of turns. Compare headings modulo 2π. Both `reset()` and `reset(false)` restore the configured angles immediately.

## December 2026 lobby, minimap and audio updates

All existing entry points remain available. The three packages work independently.

| Package | Version | What to check when upgrading |
|---|---|---|
| `@pocketrts/net` | 0.9.0 | Use the same lobby Kit version and return mode on every peer. Listen for request receipts before sending edits. Wait for pending edits to settle before confirming readiness or starting. Automatic return remains the default. Individual return keeps the local match open until that peer calls `backToRoom`. The signaling protocol is unchanged. |
| `@pocketrts/input` | 0.8.0 | The minimap Kit adds client and local coordinate conversion, cached terrain and fog, custom layers and independent signals. If you opt into fog revisions, advance the revision whenever visibility or exploration changes. Submit each alert once, either between frames or on a frame. |
| `@pocketrts/audio` | 0.3.0 | Core adds `SourceField`, count-based gain, pan overrides and rotating recordings. Kit accepts an optional shared output chain. Return fresh, unconnected nodes from the supplied context. Omit the chain to keep direct playback. |

For verified match recovery with `@pocketrts/lockstep` 0.4.0, use the same `mayReturn` policy on every candidate host. Room eligibility alone does not control recovery. Confirm the verified return through `matchHooks` and apply the handback in turn order.

## December 2026 reliability fixes

Upgrade all peers of a match together. Pin the same simulation dependencies for replay playback and recheck saved games and reference runs before upgrading. This release keeps the existing entry points and wire formats. Simulation results can change.

| Package | Version | What to check when upgrading |
|---|---|---|
| `@pocketrts/determinism` | 0.3.0 | Mulberry32 now wraps its state on every draw. Long runs can diverge from older builds after roughly 4.9 million draws. The default property hook also applies to root fields, DataView is rejected as a typed array and float32 NaN has one encoding. Check custom state checksums and command fixtures. |
| `@pocketrts/grid` | 0.17.0 | Rebuilt with the new deterministic operations. Off-map goals stay on the requested edge, including individual column goals. Orders ignore missing and duplicate slots. A nearer free cell in a later square ring can win. Formation fitting checks each candidate once while preserving class and distance priorities. |
| `@pocketrts/units` | 0.3.0 | A zero-width firing arc tolerates roundoff on collinear decimal coordinates. A throwing selection filter preserves the unvisited tail without duplicating units. |
| `@pocketrts/lockstep` | 0.4.0 | A brief lease gap keeps player input and progress. Recovery requests that require an unavailable host fail explicitly. Supply the same optional `mayReturn(id)` policy on every candidate host to enforce exclusions. Dropping a player alone still allows recovery. |
| `@pocketrts/net` | 0.8.0 | Failed initial registrations no longer reappear on reconnect. Joins preserve early messages across links and count admitted members immediately in elections. Each link buffers up to 64 messages per direction during admission. |
| `@pocketrts/input` | 0.7.0 | Trackpad motion follows rig scaling. Detach releases hover and pinch state. Minimap input and drawing use the canvas content box, and fog rejects out-of-world markers and hits. |
| `@pocketrts/sync` | 0.2.1 | Uncloneable calls reject without blocking stepping. A frame send failure ends the session. Fallback failures settle pending calls. Snapshot values and list entries survive delayed delivery. |
| `@pocketrts/measure` | 0.2.1 | A synchronous job serialization failure rejects its own run. A worker failure still closes the pool and keeps the cause for diagnostics. Rebuild the worker to receive its error stack. |
| `@pocketrts/audio` | 0.2.1 | Loop and music fades start at the current level even after long periods of steady playback. |
| `@pocketrts/three` | 0.3.1 | Scene raycasts skip the batch mesh. Pick units using game positions. Previous levels are truncated toward zero and clamped to the available range. NaN counts as zero. |

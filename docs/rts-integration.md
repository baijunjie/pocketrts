# Using the RTS building blocks

Install only the packages you use. No package requires another Pocket RTS package at runtime.
The grid build includes the deterministic operations it uses. The three.js renderer has a
`three` peer. The measurement package runs in Node. These examples use application-selected
numbers and leave the world model, game rules, assets and storage to the caller.

## Choose the level of control

Use **Core** to combine operations in your own loop. Choose **Kit** when the library should
own the corresponding resources and lifecycle. Install the same package for either level.
Existing unsuffixed imports remain available. Use the explicit paths below for new code.
The battlefield and scene examples require `@pocketrts/input` 0.10.0 and `@pocketrts/three` 0.4.0
or later, respectively. For match recovery, use `@pocketrts/lockstep` 0.5.0 or later for synchronous
worlds, 0.6.0 or later for batched simulations, or `@pocketrts/net` 0.10.0 or later for host-controlled seats.

| Task | Core | Kit |
| --- | --- | --- |
| [Measure in Node](#headless-measurements) | `runBatch` from `@pocketrts/measure/core` | `createPool` from `@pocketrts/measure/kit` |
| [Play sound](#spatial-sound-and-voice-limits) | `VoiceMixer` from `@pocketrts/audio/core` | `BrowserAudio` from `@pocketrts/audio/kit` |
| [Command units](#battlefield-input) | `BattlefieldInput` from `@pocketrts/input/battlefield/core` | `mountBattlefield` from `@pocketrts/input/battlefield/kit` |
| [Lock the mouse](#virtual-cursor-and-hud) | `moveVirtualCursor` and `clickCount` from `@pocketrts/input/pointer-lock/core` | `mountPointerLock` from `@pocketrts/input/pointer-lock/kit` |
| [Bind a HUD](#virtual-cursor-and-hud) | `HudLayout`, `HudButtons` and `placeTooltip` from `@pocketrts/input/hud/core` | `mountCards`, `mountTooltips` and `mountHorizontalScroll` from `@pocketrts/input/hud/kit` |
| [Draw a battlefield](#scene-lifetime-and-picking) | `staticBatches` from `@pocketrts/three/scene/core` | `SceneKit` from `@pocketrts/three/scene/kit` |
| [Draw sprites](#sprites-and-cached-portraits) | `SpriteAtlas` and `SpriteBatch` from `@pocketrts/three/sprites/core` | `SpriteKit` from `@pocketrts/three/sprites/kit` |
| [Show unit portraits](#sprites-and-cached-portraits) | `PortraitRenderer` and `PortraitCache` from `@pocketrts/three/portraits/core` | `PortraitKit` from `@pocketrts/three/portraits/kit` |
| [Recover a match](#verified-match-return) | `Lockstep` from `@pocketrts/lockstep/core` | `connectMatch` and [`connectAsyncMatch`](#run-a-batched-simulation) from `@pocketrts/lockstep/kit` |
| [Move the camera on a touchscreen](#on-screen-camera-controls) | `JoystickInput`, `SliderInput` and `PressInput` from `@pocketrts/input/controls/core` | `mountJoystick`, `mountSlider`, `mountHoldButton`, `mountCompass` and `mountPress` from `@pocketrts/input/controls/kit` |
| [Show a minimap](#minimap-and-gestures) | `Minimap` from `@pocketrts/input/minimap/core` | `mountMinimap` from `@pocketrts/input/minimap/kit` |
| [Run a lobby](#seats-match-control-and-chat) | `reduceLobby` from `@pocketrts/net/lobby/core` | `connectLobby` and [`connectSeats`](#host-authoritative-seats) from `@pocketrts/net/lobby/kit` |

### Additional controls and queries

| Task | Entry point |
| --- | --- |
| [Skip groups and bound neighbour searches](#bucket-queries) | `BucketGrid` and `BucketRows` from `@pocketrts/grid` |
| [Compare routes and pick a fallback](#directed-reachability) | `GridReach` from `@pocketrts/grid` |
| [Keep a choice stable during a press](#dynamic-action-menus) | `mountActionMenu` from `@pocketrts/input/hud/kit` |
| [Undo page zoom and absorb accidental back navigation](#keep-the-browser-from-interrupting-a-match) | `mountZoomReset`, `mountBackGuard` and `mountEdgeSwipeGuard` from `@pocketrts/input/page/kit` |
| [Filter animated units](#filter-animated-units) | `UnitBatch.addIfVisible` and `unitInFrustum` from `@pocketrts/three` |
| [Draw outlines at a screen-space width](#screen-space-outlines) | `ScreenOutline` from `@pocketrts/three/scene/core` or `SceneKit.setOutline` from `@pocketrts/three/scene/kit` |
| [Find, create or join a room](netplay/integration-guide.md#minimal-usage) | `RoomFinder` from `@pocketrts/net` |
| [Reconnect across attempts](#coordinate-match-recovery) | `MatchRecovery` from `@pocketrts/net` |

### Verify a local build before release

From the workspace root, install the archives in a temporary consumer. This uses the
published JavaScript entry points without workspace aliases or source conditions.
For each rebuild of the same version, use a new archive path or a fresh consumer.
When reusing an installation, compare its loaded `dist` files with the archive
to catch cached copies of an earlier build.

```sh
set -e
out=$(mktemp -d)
pnpm --dir packages/determinism build
for pkg in measure audio grid input net three lockstep; do
  pnpm --dir "packages/$pkg" pack --pack-destination "$out"
done
(
  cd "$out" || exit 1
  npm init -y
  npm install --ignore-scripts --no-audit three@0.187.0 ./*.tgz
  node --input-type=module <<'JS'
import assert from 'node:assert/strict'
for (const [path, symbol] of Object.entries({
  grid: 'GridReach', net: 'MatchRecovery', 'input/hud/kit': 'mountActionMenu',
  'input/controls/core': 'JoystickInput', 'input/controls/kit': 'mountJoystick',
  'input/page/kit': 'mountBackGuard',
  'three/scene/core': 'ScreenOutline',
})) assert.equal(typeof (await import('@pocketrts/' + path))[symbol], 'function')
for (const [feature, entry] of Object.entries({
  measure: 'createPool', audio: 'BrowserAudio',
  'input/pointer-lock': 'mountPointerLock', 'input/hud': 'mountCards',
  'input/minimap': 'mountMinimap', 'net/lobby': 'connectLobby',
  'input/battlefield': 'mountBattlefield', 'three/scene': 'SceneKit', lockstep: 'connectMatch',
  'three/sprites': 'SpriteKit', 'three/portraits': 'PortraitKit',
})) {
  const path = '@pocketrts/' + feature
  const core = await import(path + '/core')
  if (feature === 'lockstep') assert.equal(typeof (await import(path + '/kit')).connectAsyncMatch, 'function')
  if (feature === 'net/lobby') assert.equal(typeof (await import(path + '/kit')).connectSeats, 'function')
  if (feature === 'input/battlefield') assert.equal(typeof core.BattlefieldInput, 'function')
  else if (feature === 'input/pointer-lock') assert.equal(typeof core.moveVirtualCursor, 'function')
  else assert.equal(await import(path), core)
  assert.equal(typeof (await import(path + '/kit'))[entry], 'function')
}
JS
)
```

## Battlefield input

Pass a focusable map and a camera controller using the same screen coordinates. The
application supplies projection, hit testing and the meaning of an empty tap.

```ts
import { mountBattlefield } from '@pocketrts/input/battlefield/kit';

const field = mountBattlefield(surface, {
  camera,
  intent(event) {
    if (event.kind === 'box') return selectInRect(event.from, event.to, event.extend);
    if (event.kind === 'tap') {
      const id = hitTest(event.at);
      if (id !== undefined) return selectUnit(id, event.extend);
    }
    moveSelection(unproject(event.at));
  },
});
// In the display loop, draw the current selection preview from field.box.
// On teardown
field.dispose();
```

The Kit tracks active pointers, captures, hold timing, selection modifiers, camera
gestures and cancellation. A second finger interrupts the selection. Call
`field.cancel()` when switching modes. Use Core directly for another event source.
The [input demo](../apps/input-demo) supplies six drones, their routes, the keyboard
commands and the radar overlay. Selection membership and movement stay in the game.

### Map one press at a time

With input 0.11.0, a map can use immediate finger selection and secondary drags
to give movement orders with a facing direction. Keep the world destination
from the press so the camera can move while the pointer is down.

```ts
const field = mountBattlefield(surface, {
  camera,
  extendAt: 'release',
  keyboard: false,
  press(event, at, defaults) {
    if (event.button === 1) return null;
    if (event.pointerType === 'touch') {
      return { ...defaults, mode: 'select', drag: targeting ? 'none' : 'box' };
    }
    if (event.button !== 2) return defaults;
    const destination = unproject(at);
    return {
      ...defaults, tapAt: 'press', tapSlop: 12,
      drag: {
        preview: drag => showArrow(drag && { destination, toward: unproject(drag.to) }),
        commit: drag => faceAndMove(destination, unproject(drag.to)),
      },
    };
  },
  intent(action, event) {
    if (action.kind === 'box') selectInRect(action.from, action.to, action.extend);
    else if (action.kind === 'order') contextOrder(action.at, event.ctrlKey);
    else primaryTap(action.at, action.extend);
  },
});
```

Here the game handles Space and Escape, including calling `field.cancel()` on
interruption. A separate camera binding can handle the middle button. The
drag preview receives `null` when cleared, including when a pinch takes over.
A click still uses the normal intent callback.

## Scene lifetime and picking

Use a shared baked model and a fresh material per detail level. Set the bounds to
cover all poses. The example assumes a three-level model and a world-space ray.

```ts
import * as THREE from 'three';
import { SceneKit } from '@pocketrts/three/scene/kit';

const layer = new SceneKit<number>();
scene.add(layer.group);
layer.addStatic(trees);
layer.addModel(model, () => new THREE.MeshStandardMaterial(), {
  radius: 2, thresholdsPx: [64, 24],
});
// Each frame, after updating the camera projection
camera.updateMatrixWorld();
layer.begin(camera, renderer.domElement.height);
for (const unit of units) layer.add(unit.id, model, unit.draw);
layer.end();
renderer.render(scene, camera);
const selectedId = layer.pick(ray);
// When unloading the world
layer.dispose();
```

Submit each stable ID once per frame. The Kit culls bounds, tracks detail levels,
updates batches and forgets missing pick targets. The [WebGL demo](../apps/three-demo)
chooses the fog, highlight, lighting, animation and portraits. The caller releases
shared models, static geometry and materials, and the renderer when their last user
is gone. Use Core to group just the static props.

### Submit already visible instances

If the game already filters visibility and performs screen-space selection,
keep the batches returned by `addModel`. This is useful for multipart figures
whose parts share one detail level, or effects that never participate in picking.

```ts
const bodies = layer.addModel(body, makeBodyMaterial, { radius: 2 });
const riders = layer.addModel(rider, makeRiderMaterial, { radius: 2 });
// Each frame
layer.begin(camera, renderer.domElement.height);
for (const unit of visibleUnits) {
  bodies.at(unit.level).add(unit.bodyPose);
  riders.at(unit.level).add(unit.riderPose);
}
layer.end();
```

The layer still begins, uploads and disposes every registered batch. Direct
writes skip the Kit's sphere test, ID tracking, detail history and ray picking.
Clear any game-owned detail history when an ID is reused. Use `layer.add`
with an explicit level when the Kit should still cull and pick the instance.
Submit each part through only one path.

### Filter animated units

With `@pocketrts/three` 0.7.0, direct batches can skip models whose current pose
lies wholly outside the view. Keep updating animation, effects and detail as usual.
This example uses a WebGL camera and batches at the world origin with identity
transforms. Each part already has a chosen level and a `UnitDraw`.

```ts
import * as THREE from 'three';
import { UnitLodBatches } from '@pocketrts/three';

const batches = new UnitLodBatches(model, makeMaterial, { castShadow: false });
scene.add(batches.group);
const view = new THREE.Frustum(), clip = new THREE.Matrix4();

// Once per frame, after updating the camera projection
camera.updateMatrixWorld();
view.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
batches.begin();
for (const part of parts) {
  const batch = batches.at(part.level);
  batch.addIfVisible(part.draw, part.customMotion ? undefined : view);
}
batches.end();
```

`addIfVisible` returns the instance index or `undefined` when skipped. For a separate
decision call `unitInFrustum(model, draw, view)`. Both test normalized planes in
batch mesh space. For a transformed mesh include its world matrix on the right of
the view-projection product. Allow extra room if projection precision is limited,
especially with a very large far-to-near ratio.

`model.poseRadius(row)` bounds the unscaled pose about the model origin across
all detail levels. The first query scans vertices and each needed frame is computed
once. Keep geometry and bones immutable until model disposal. Transitions and
two-bone models always pass the filter. Omit the frustum or use `add` for custom
deformation, expanded shells or offscreen casters needed by another pass. Measure
the trade-off in dense views where almost every instance is visible.

### Screen-space outlines

With `@pocketrts/three` 0.5.0, use the optional scene pass for silhouettes that keep a CSS-pixel
width as the camera moves. Keep `outlineMaterial` for geometry shells. For the
screen pass, use an opaque sRGB canvas with ordinary depth. Give outlined objects
an additional ID layer. Put foreground effects on their own layer and enable it on
the camera. Leave other objects on their normal layers.

```ts
const mode = { value: 0 };
const idLayer = 1, foregroundLayer = 2;
camera.layers.enable(foregroundLayer);
soldier.layers.enable(idLayer);
shield.layers.set(foregroundLayer);
// Bind mode to every outlined material before its first draw.
const issue = layer.setOutline(renderer, {
  mode, idLayer, foregroundLayer, radiusCssPx: 1.25,
  color: [1, 0.9, 0.6], maxIdPixels: 4_000_000,
});
if (issue) showUnsupported(issue.reason);
// After layer.end() each frame, in place of the direct scene draw
layer.render(renderer, scene, camera, 4);
// To switch off and free just the outline targets
layer.setOutline(renderer);
```

The application supplies the material logic. At mode 0, draw normally. At mode 1,
write display color with zero alpha for outlined opaque fragments and one for the
other opaque surfaces. Use ordinary alpha blending for translucent surfaces. At
mode 2, write a stable, nonblack RGB8 object ID with no lighting or color conversion.
Match the same geometry, animation and cutouts in both passes. The ID target is
single-sampled. The last render argument requests color MSAA samples. Set the
renderer pixel ratio to include dynamic scaling. The sampling radius is capped at
eight drawing-buffer pixels and eight ID texels. Reconfigure between frames. A failed capability check leaves direct rendering active. The
[scene demo](../apps/three-demo) shows occlusion, foreground blending and cleanup.

## Verified match return

Supply a reliable ordered channel, the original member IDs, a command codec and a
synchronous deterministic world. Every candidate host must use the same eligibility
policy. The game rejects system commands from players and gates local host input.

```ts
import { connectMatch } from '@pocketrts/lockstep/kit';

const match = connectMatch<Command>(channel, {
  ...codec,
  authorize: (from, cmd) => cmd.kind === 'move' && cmd.owner === from,
  step: commands => world.step(commands),
  checksum: () => world.checksum(),
  takeover: owner => [{ kind: 'takeover', owner }],
  handback: owner => [{ kind: 'handback', owner }],
  save: () => world.save(),
  restore: data => world.restore(data),
}, { members, now: () => performance.now(), mayReturn });
match.ready();
// Each frame, including while recovering
match.frame(elapsedMs);
// After connection loss
await match.reconnect(openReplacementChannel);
// On teardown
match.dispose();
```

The Kit drives turns, checksums, replay and snapshot recovery. A connection is
only a transport. Apply takeover and handback inside the ordered world step.
Use `match.stage` for progress and `match.submit(command)` for player input.
The game owns transport credentials, the replacement channel factory, validation,
the stand-in's behavior and the visible event log. The [match lab](../apps/lockstep-demo) uses an in-memory
network and independent worlds. The [room demo](../apps/netplay-demo) also
exercises real WebRTC clients. Neither library imports the other.

### Run a batched simulation

Use `connectAsyncMatch` when the authoritative world runs in a worker or replies
asynchronously on the same thread. Open the channel when play starts so messages
can arrive during loading. The example uses the optional `@pocketrts/sync` client.
Its simulation implements two calls, `save` and `restore`.

```ts
import { connectAsyncMatch } from '@pocketrts/lockstep/kit';
import type { MatchSnapshot } from '@pocketrts/lockstep/core';
import { SimClient } from '@pocketrts/sync';

const match = connectAsyncMatch<Command>(channel, {
  ...codec,
  authorize, takeover, handback,
  snapshot: {
    async save(): Promise<MatchSnapshot> {
      return await sim.call('save') as MatchSnapshot;
    },
    async restore(data, slot) {
      await sim.call('restore', { data, slot });
    },
  },
}, { members, now: () => performance.now(), mayReturn });
const sim: SimClient<Options, Command, World> = new SimClient({
  ...simulationOptions, commands: match, tickTime: 1 / 30,
});
await sim.ready;
match.ready(sim);

function draw(elapsedMs: number) {
  match.frame(elapsedMs);
  render(sim.replica, sim.alpha(match.accMs / 1000));
}
```

Use the simulation step duration for `tickTime` (here the default 30 slots per
second). Keep calling `frame` while the worker is busy. The Kit takes no further
slots until the previous batch completes. It owns `sim.onChecksum` and resolves
checkpoint labels to turns. Observe digests with the game's optional
`onChecksum(turn, value)`. A paused slot still executes its commands.

Capture the bytes and the absolute next slot together in the simulation. Restore
both before resolving. The rendering replica may omit state and lag behind the
simulation. For a retained world use `match.reconnect(openReplacementChannel)`.
For a fresh world pass `resume: true` and call `ready(sim)` after loading.
Wait for `playing` before submitting. If a lobby already encodes system commands,
pass its authorization and control hooks as `control` in place of the three typed
hooks above. The Kit confirms ordered returns through the session. On teardown
call `match.dispose()`, then `sim.destroy()`.

### Coordinate match recovery

Use `@pocketrts/net` 0.11.0 for retries across connections. Each `resumeMatch` opens one
transport. A scheduler still verifies the state and orders the return. Create one
coordinator per local match. The callbacks below are game adapters.

```ts
import { MatchRecovery, browserRoomDeps, resumeMatch } from '@pocketrts/net';

const recovery = new MatchRecovery({
  open: (ticket, signal) => resumeMatch(browserRoomDeps(config), ticket, signal),
  attach(session, source) {
    const channel = openGameChannel(session);
    return source === 'retained'
      ? continueFromCheckpoint(session, channel)
      : restoreFromSnapshot(session, channel);
  },
  failed: reason => showLobby(reason),
  maxFailures: 6,
});
recovery.onStatus = () => showProgress(recovery.stage, recovery.retryInMs);
recovery.track(session, ticket);
// On loss, after capturing the authoritative worker boundary
recovery.lost(session, { retained: true });
```

Open and buffer the channel before awaiting any worker response. Use a fresh
session identity in every callback. A failed connection leaves the retained
world available. If restoration rejects it, return `false` from `attach` or
report `lost(replacement, { transient: false })` to fall back to a snapshot.
Keep controls blocked until the host verifies the state and the simulation
applies the ordered handback. Call `recovery.returned(replacement)` for the
local peer there. The host still calls `confirmReturn` for verified members.

After a reload, validate the saved ticket and build in the application and call
`resume(ticket)` on a new coordinator. Use `retry()` to end a wait early,
`finish()` to keep the connection for the room, or `cancel()` to leave.
Clear private storage when leaving. Keep eligibility, snapshot validation and
takeover orders in the game. See the [network guide](netplay/integration-guide.md#opting-into-match-recovery).

## Host-authoritative seats

For a game where the host broadcasts the entire state, keep the original playing
lobby and open a dedicated channel on each new or replacement connection.

```ts
import { connectSeats } from '@pocketrts/net/lobby/kit';

const seats = connectSeats(channel, playingLobby, game, { mayReturn });
// Read this again when state changes, before accepting player input.
const controlled = seats.canAct;
// On teardown
seats.dispose();
```

The game supplies the initial state, action reducer, state validator, local
rebuild and checksum. The Kit tracks absent players and checks the rebuilt
state before returning control. The [simulated room](../apps/netplay-demo/src/simulation.ts)
shows how to play for an absent member and retry a refused return. Select
**Real WebRTC** to load two clients that use a signaling service.

## Complete saves and recovery

Replace a graph serializer in the authoritative simulation with `@pocketrts/sync/save`.
Keep the existing replica schema for drawing. A full replica snapshot can still omit AI,
pending navigation, command ownership and the random stream.

```ts
import { packState, unpackState } from '@pocketrts/sync/save';

const path = { cells: Uint16Array.of(33, 65535) };
const state = { slot: 87, orders: [path, path], cache: new Map([[7, path]]), active: new Set([path]) };
const saved = { slot: state.slot, data: packState(state) };
const decoded = unpackState(saved.data); // unknown until the game checks it
```

After validation, both orders, the cache entry and the set member refer to one restored path.
Use dense arrays, plain records with enumerable string keys, maps, sets and typed arrays.
Save class fields as data and rebuild instances yourself. Distinct views do not retain a shared
backing buffer. Use matching builds and byte order. Apply size limits before decoding. The
container checksum detects accidental damage and cannot establish who sent a save.

For a worker, implement simulation calls for capture and restore. Capture the next absolute
slot and state together, including paused slots. On a fresh simulation verify the build, seed,
slot and field schema, restore AI, control, random state, navigation and march memory, then
verify the world checksum. Reject the entire attempt on failure. Supply these calls to the
scheduler's snapshot provider. Old application-specific bytes need their original reader.

## Bucket queries

With `@pocketrts/grid` 0.23.0, build once per step. Keep the indexed centres available
while the simulation changes the live positions. This example uses the game's existing
previous-position arrays and a stable numeric group per slot.

```ts
import { BucketGrid, BucketRows } from '@pocketrts/grid';

const grid = new BucketGrid(width, height, cellSize, capacity);
const rows = new BucketRows(grid);
const groupOf = (i: number) => group[i];

function beginStep(n: number, maxRadius: number) {
  grid.build(n, buildX, buildY, alive);
  grid.indexGroups(groupOf);
  grid.resetExtent(maxRadius);
}

function moved(i: number) {
  grid.includeExtent(radius[i], x[i] - buildX[i], y[i] - buildY[i]);
}

function contacts(i: number, extra: number) {
  rows.reset(x[i], y[i], grid.contactRange(radius[i], extra));
  while (rows.next()) {
    for (let k = rows.start; k < rows.end; k++) {
      const j = grid.items[k];
      if (j === i || !alive[j]) continue;
      const dx = x[j] - x[i], dy = y[j] - y[i], reach = radius[i] + radius[j] + extra;
      if (dx * dx + dy * dy <= reach * reach) recordPair(i, j);
    }
  }
}
```

Use an upper bound on every indexed radius for `maxRadius`. Report each move, push or
radius change before the next query. After several pushes, `moved` still measures from the
same build position. Include any additional interaction distance in `extra`. Collect pairs
before moving bodies again. A smaller hard cap on the search square can exclude contacts
unless it independently covers all relevant build positions.

This nearest-centre search keeps the first equal-distance match in grid order. It checks
the group only at the start of a run or when entering one midway. Each skipped run can
carry the item offset `k` into later rows. For included runs the example still checks
individual entities for liveness.

```ts
function nearestOutsideGroup(i: number, range: number) {
  const ends = grid.groupEnd, mine = groupOf(i);
  let best = range, found = -1, k = 0, check = 0;
  rows.reset(x[i], y[i]);
  while (rows.next(best + grid.maxDisplacement, k)) {
    for (k = rows.start; k < rows.end; k++) {
      const j = grid.items[k];
      if (k >= check) {
        check = ends ? ends[k] : k + 1;
        if (groupOf(j) === mine) {
          k = check - 1;
          continue;
        }
      }
      if (!alive[j]) continue;
      const dx = x[j] - x[i], dy = y[j] - y[i];
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < best || (found < 0 && d === best)) {
        found = j;
        best = d;
      }
    }
  }
  return found;
}
```

If a key changes, call `invalidateGroups()` or `indexGroups(groupOf)` before the next
search. Rebuild for new or reused slots. Indexing takes one pass over live items and
allocates four bytes per capacity slot on first use. Alternating groups give little
opportunity to skip. Movement tracking and a reusable cursor need constant space.
Both loops read item offsets directly and allocate nothing per candidate.

Keep a distance bound large enough for every result, including equal scores, movement
and any scoring bonuses. A query seeking two answers needs the larger of their bounds.
For a score with no safe distance bound, use `rows.next(undefined, k)` throughout.
Narrowing is permanent until `reset`. Filtering and tie-breaking belong to the caller.
`@pocketrts/units`'s `acquireTarget` chooses the smaller stable ID on equal scores.

## Oriented contacts

```ts
import { bodyContact, orientBody } from '@pocketrts/grid';

const truck = orientBody({ halfLength: 3, halfWidth: 1, cornerRadius: 0.5, forwardOffset: 1 }, Math.PI / 4);
const soldier = orientBody({ radius: 0.4 });
const hit = bodyContact(truck, soldier, -2, -1, 'separate');
const push = hit.gap < 0 ? { x: -hit.gap * hit.x, y: -hit.gap * hit.y } : null;
const range = bodyContact(truck, soldier, -2, -1).gap;
```

Pass the first pivot minus the second in world units. Keep prepared bodies per simulation and
refresh them when headings change. The axis-aligned bounds are the pivot plus the offset,
expanded by the two extents. Use `separate` to reject distant pairs and resolve overlap.
Use the default exact distance for ranges. Supply a reusable output object as the last argument
in a hot loop. In motion, set `contacts.body = i => bodies[i]` and declare radii enclosing
each body's `bound`. The disc still controls neighbour search, terrain clearance and spacing.
The game chooses solid pairs, yield, crushing and turning.

### Walls and blocked cells

With `@pocketrts/grid` 0.21.0, `ObstacleContacts` keeps the same prepared bodies out of walls and blocked cells.
Create one per map and movement layer. It reads your arrays on every call, so edits need no notification.

```ts
import { ObstacleContacts, orientBody } from '@pocketrts/grid';

// Half the thickness of the wall in each cell, 0 for none. Leave out gates, so no wall reaches into the passage.
const obstacles = new ObstacleContacts({ w, h, cellSize, walls, blocked });
const at = { x: 0, y: 0 };
// The most a contact may move a unit in one step, in world units
const maxPush = cellSize / 2;

function afterStep(i: number, heading: number) {
  const turned = orientBody(shapes[i], heading);
  if (obstacles.settle(turned, motion.x[i], motion.y[i], at, 'all', maxPush) !== 'stuck') bodies[i] = turned;
  else if (obstacles.settle(bodies[i], motion.x[i], motion.y[i], at, 'all', maxPush) === 'stuck') return backOut(i);
  motion.x[i] = at.x;
  motion.y[i] = at.y;
}
```

Call it for each unit after `stepMotion`, or after your own movement. `stepMotion` itself keeps checking terrain with
the unit's radius. On `stuck` the position is unchanged, so decide there: refuse the turn, reverse or wait. Skip units
that stand on a wall. The outside of the map is open, so block its outer ring.

Always limit the push when units move step by step. Without a limit, `settle` returns the nearest clear place even if it
is several cells away. When a crowd has pressed a unit's pivot into a blocked cell, that place can lie behind the
building. Keep `maxPush` below the thickness of your thinnest building, less the farthest a pivot can get into one before
it is settled. It must also leave room for one step's movement and the swing of the nose, or ordinary contacts end in
`stuck`, so spread large turns over several steps. Blocked cells that touch only at their corners have no thickness
there, and no limit keeps a small unit on its side: block a cell beside each such corner.

A unit that has come to rest overlapping an obstacle may need more: call `settle` without the limit for the direction and
let the unit move a little that way each step. If its pivot is in a blocked cell, that direction may lead through the
building, so treat it as `stuck` and back it out along the way it came.

Walls join each other as `chainLinks` reports, so draw them from the same links. They also join neighbouring blocked
cells, water and cliffs included. A diagonal one is joined only where neither cell in between has a wall or is blocked.
Pass `'walls'` in place of `'all'` where the game manages the cells itself, such as beside a bridge: blocked cells and
the joints to them then do not count.

For a point that must keep a distance from walls, ask `isClear` with a disc of that radius. For the reach to a building,
use `bodyRectGap(body, x, y, minX, minY, maxX, maxY)`. The [grid demo](../apps/grid-demo/src/driving.ts) drives a tank and
a truck this way.

## Device tiers and resolution

```ts
import { deviceTier, DynamicRes, pixelRatioFor } from '@pocketrts/three/quality';

const cap = deviceTier({ cores: 6 }, [
  { value: 2, minCores: 8, minMemoryGB: 6 }, { value: 1.5, minCores: 4 },
], 1);
const res = new DynamicRes({
  minScale: 0.6, step: 0.1, fastMs: 14, slowMs: 22, windowFrames: 30,
  cooldownMs: 1000, raiseAfterMs: 3000, minGain: 0.08, retryMs: 20000, maxFrameMs: 250,
});
const ratio = pixelRatioFor(2, cap, res.update(24));
```

Supply reliable device readings and persist preferences outside the library. Pass each elapsed
frame in milliseconds, resize the renderer only on changes and reset on restart. A failed
decrease restores the prior scale and suspends further trials. Shadow maps, antialiasing,
outlines and the threshold budget are renderer choices.

## Map generation and mobility

```ts
import { terrainLayer, riverChannel, scatterCells, sitesConnected, roadNetwork } from '@pocketrts/grid';

const map = { w: 96, h: 64 };
const height = terrainLayer(map, 42, 24);
const river = riverChannel(map, 73, {
  along: 'y', radius: 2, meander: 10, wavelength: 18, fords: [12, 13, 46],
  bank: c => height[c] < 0.85,
});
const deck = new Set(river.bridges[0] ?? []);
const land = (c: number) => !river.deep[c] && !river.shallow[c];
const infantry = (c: number) => !river.deep[c] || deck.has(c);
const truck = (c: number) => land(c) || deck.has(c);
const sites = scatterCells(map, 11, 2, 30, c => land(c) && !deck.has(c));
const props = scatterCells(map, 19, 80, 3, c => land(c) && !deck.has(c), sites);
if (sites.length === 2 && sitesConnected(map, sites, truck)) {
  const roads = roadNetwork(map, [[sites[0], sites[1]]],
    (c, paved) => !truck(c) ? 0 : paved ? 0.25 : 1 + height[c]);
}
```

Generate independent layers for other terrain properties. Choose crossing candidates, reserve
their clearance and assign terrain codes in the game. Check connectivity separately for each
movement rule, such as `infantry`, `truck` and `land` for heavy vehicles. Spacing can exhaust
the candidates. Provide road edges in priority order and check for null paths. Later edges
see discounted paved costs only if your callback grants them. Retry or adjust placements
deterministically. Rebaseline seeded layouts when switching algorithms.

### Directed reachability

Use `@pocketrts/grid` 0.18.0 when stepping from A to B may differ from stepping back. Reuse
the same `FlowLayer` and `FlowFields` as the movement loop. Keep the outer ring
impassable. Invalidate the fields after changing costs or step rules.

```ts
import { GridReach } from '@pocketrts/grid';

const reach = new GridReach(width, height, fields, 512);
const result = reach.check(layer, start, [gate, dock]);
if (result === 'cut-off') {
  const fallback = reach.nearestReachable(layer, start, gate, 12, canStand);
  if (fallback !== -1) orderMove(fallback);
} else if (result === 'over-limit') {
  requestFullRoute();
}
```

The reverse search follows incoming edges, including diagonal rules. Its limit
counts cells. Exceeding it leaves the question open. Use `area(layer, goals)`
for the complete set of starts that can reach any goal, or `null` when it
exceeds the limit. For custom scoring, obtain `reach.from(layer, start)` and
test candidates with `reaches(cell)` before another search or grid change.
This forward walk can explore the whole grid. For other derived answers, use
`new RevisionMemo(fields)` with a key covering the movement layer and query.
Its entries expire on both invalidation and restore, even when a saved version
number repeats. For undirected four-neighbour
labels, use `gridRegions`. The [grid demo](../apps/grid-demo) lets you change
passage access without changing the goal.

## Alliance visibility and memory

```ts
import { LastSeen, SideVision } from '@pocketrts/grid';

const sim = new SideVision<number>(16, 12, 2);
const view = new LastSeen<number, { hp: number }>(16, 12, 2, structuredClone);
sim.clear();
sim.reveal(1, 3, 4, 2);
sim.reveal(1, 7, 4, 1); // another ally
sim.detect(90, 4 * 16 + 7, (side, visible) => side === 1 && visible);
view.update(sim, 1, key => key === 90 ? { hp: 50 } : undefined);
view.fog.watch(1);
const known = view.get(90);
```

Clear, stamp every viewer, then detect once per stable entity id. Detection can apply stealth
or reveal an entity outside the visible area. In a worker game send the visible masks and
detected ids, reconstruct the sets locally and keep the observer out of the simulation.
Advance the observation version for every changed observation. Read only the fields that side
may learn. Hidden changes and disappearance leave the previous record intact. For a witnessed
destruction, include the id in detection and return undefined. Watch side zero only when
authorized to show live data. Reset local history on a new match.

## Seats, match control and chat

```ts
import { createLobby, reduceLobby, matchHooks, applyControl, ChatGate } from '@pocketrts/net/lobby/core';

const rules = {
  capacity: 3, settings: 123,
  isSettings: (v: unknown): v is number => Number.isSafeInteger(v),
};
const room = createLobby(rules, [0, 4]);
const ready = reduceLobby(room, 0, 4, { type: 'ready', ready: true, host: 0, revision: room.revision }, rules)!;
const playing = reduceLobby(ready, 0, 0, { type: 'start' }, rules)!;
const chat = new ChatGate(4, 5000, 160);
const show = chat.accept(4, 'Ready', 200);
```

For online play replace the standalone reducer calls with
`lobbyStore(channels(session).channel('seats'), rules)` and `store.request(...)`.
Use the host id and revision from the same displayed state for readiness. Reject stale UI
actions while a host is changing. Settings must be JSON data. Inject game-specific start
conditions with `canStart`. Open and close vacant seats, set bot profiles with `ai`, change
a color and alliance with `team`, or vacate a seat with `spectate`. The session member limit
also counts spectators. Check recipients and membership before chat delivery and apply
`chat.mute(id, true)` for muted or eliminated speakers.

```ts
// The game supplies a codec, the session, and the AI handover function.
const hooks = matchHooks(playing, encodeControl, decodePlayerSeat, id => session.confirmReturn(id));
const config = {
  authorize: hooks.authorize, dropCommands: hooks.dropCommands,
  returnCommands: hooks.returnCommands, canAdvance: () => session.canAdvance(),
};
const control = { paused: false, delegated: [] as number[] };
applyControl(control, { type: 'takeover', seat: 1 }, setTemporaryAI);
```

Pass the config fields to the scheduler and `hooks.returned` to its event hooks. Decode only
valid player commands to a zero-based seat. Return null for malformed and system commands.
Gate local host input too, as the scheduler trusts it. Submit the encoded result of
`hooks.pause(self, host, paused)` only if non-null. Apply control events only when executing
their ordered slot, including during replay. Continue consuming slots while paused.

Follow the [recovery sequence](netplay/integration-guide.md#opting-into-match-recovery)
for channels, tickets, retained slots and full snapshots. Keep the original playing setup
with the ticket, pass it to a replacement lobby store and retain the original scheduler
roster including spectators. A transport return alone cannot hand back a seat. The game
determines victory, finishes the scheduler and requests `finish` on the host. Coordinate
`backToRoom` on the session and request `back` on the host to reconcile membership and clear
readiness. Lobby transitions do not open sockets or decide victory.

### Kit — one state for the room and match

Open the lobby channel on each peer. Render `lobby.state` once if available, then subscribe.
This example uses a minimum map size and a per-seat role. The application provides the
session, fresh signaling client and scheduler setup.

```ts
import { channels } from '@pocketrts/net';
import { type LobbyRules } from '@pocketrts/net/lobby/core';
import { connectLobby } from '@pocketrts/net/lobby/kit';

const setupRules: LobbyRules<number, 'scout' | 'armor'> = {
  capacity: 6, settings: 2,
  isSettings: (n): n is number => typeof n === 'number' && [2, 4, 6].includes(n),
  fitSettings: (size, count) => Math.max(size, Math.ceil(count / 2) * 2),
  invalidate: (a, b) => a.settings === b.settings ? 'changed' : 'all',
  seatData: {
    initial: () => 'scout',
    valid: (v): v is 'scout' | 'armor' => v === 'scout' || v === 'armor',
  },
};
const lobby = connectLobby(channels(session).channel('seats'), setupRules, {
  match: { enter: setup => startScheduler(setup), signal: newSignalClient },
});
if (lobby.state) renderRoom(lobby.state);
lobby.onChange = renderRoom;
// In the ready button handler, after synchronization
if (lobby.canEdit && !lobby.pending) lobby.request({ type: 'ready', ready: true });
```

Remove parallel owner and ready arrays, seat conversion, request stamping, setup broadcasts,
membership reconciliation and phase listeners. Use the same Kit protocol on all peers.
The host requests `start`, then `finish` and `back` when appropriate. Kit calls the session
phase methods for you when `match` is supplied. Call `lobby.dispose()` when leaving the channel.
Keep room discovery, UI, start restrictions, chat audience rules and command codecs in the game.
For compact player numbers pass `'occupied'` as the fifth argument to `matchHooks` to skip
open and closed seats. Use the authenticated sender and a per-sender sequence as the fourth
argument of `chat.accept(sender, text, nowMs, sequence)` on an ordered channel.

Install `onReceipt` before sending an edit because a rejection or a host decision can be
synchronous. Use a request builder for edits that depend on the latest confirmed roster.
For independent results screens, use [individual return](../packages/net/README.md#returning-and-reconnecting)
on all peers and keep the local setup until `backToRoom(freshSignal)` succeeds.

For recovery set `match.resumable`, open match channels synchronously in `enter` and handle
its second argument, the ticket promise. Retain the original playing setup for the replacement
connection's `resume` option. Restore the scheduler separately and wait for its verified
return event before handing control back.

## Minimap and gestures

```ts
import { Minimap, CombatPings, fogLayer, minimapGestures } from '@pocketrts/input/minimap/core';

const map = new Minimap(800, 600, 200, 200, Math.PI / 2);
const at = { x: 200, y: 300 };
const p = map.project(at);
const world = map.toWorld(p.x, p.y);
const frame = map.path([at, { x: 400, y: 300 }, { x: 400, y: 500 }, { x: 200, y: 500 }]);
const mask = fogLayer([1, 0, 0], [1, 1, 0]);
const icons = map.markers([{ layer: 'group', at, data: 2 }]);
const flashes = new CombatPings(1200, 8);
const hits = flashes.update(map, 100, 1, [at], point => point.x < 300);
const gestures = minimapGestures(() => map, 'order', (action, target) => console.log(action, target));
gestures.down(7, 100, 100);
gestures.up(7, 100, 100);
```

Use matching local pixel coordinates for events and drawing. Recreate the transform on resize
or rotation. Project selection, group and order markers after filtering by the current view.
Use `path` for routes and the camera polygon. The caller paints the mask in map space,
chooses icons, receives positioning drags and turns taps into game commands. Cancel gestures
on mode changes. Feed visible hits and an increasing clock to one ping tracker per match.

### Kit — mount a Canvas minimap

Size both canvas dimensions in CSS. Keep one controller per canvas and call `update` on
presentation frames, including frames without hits. A custom radar ring can share the
projection, clipping and input handling with the standard layers.

```ts
import { mountMinimap } from '@pocketrts/input/minimap/kit';

const radar = mountMinimap(canvas, {
  worldWidth: 800, worldHeight: 400,
  enabled: () => !menuOpen,
  action: (kind, at) => kind === 'locate' ? centerCamera(at) : issueOrder(at),
});
radar.update({
  nowMs: performance.now(), observer: 0, radians: Math.PI / 4, layout: 'landscape',
  terrain, fog, markers: knownContacts, hits: visibleHits, camera: corners,
  routes: [{ points: friendlySupplyLine, color: '#afa', dash: [4, 2] }],
  layers: { markers(ctx, map) {
    const p = map.project(friendlyRadar);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 60 * map.scale, 0, Math.PI * 2);
    ctx.strokeStyle = '#9ff';
    ctx.stroke();
  } },
});
```

Remove separate DPR resizing, terrain canvases, gesture listeners, capture and hold timers,
and ping lists. Replace the terrain ImageData or advance `terrainRevision` after edits.
Use [`notify`](../packages/input/README.md#mounted-panel) for alerts between paints and
`clientToWorld` for external drops. Skip the drop when it returns `null`. Change `observer` with the
view and call `radar.cancel()` when entering a conflicting mode. Use `accept` to intercept
a press before capture. Call `radar.dispose()` on teardown. Filter every input for this
observer, including custom layers and routes. Mark last-known positions with `remembered`
and never send hidden live positions. The game owns symbols, visibility and order meaning.

## Headless measurements

Install `@pocketrts/measure` as a development dependency. Export a scenario to share between
tests and a Node worker. Compile TypeScript worker entries to runnable JavaScript first.

```js
// worker.mjs
import { serveBatches } from '@pocketrts/measure/core';
serveBatches({
  create: (cost, seed) => ({ fuel: seed, cost }),
  advance: state => { state.fuel -= state.cost; },
  finished: state => state.fuel <= 0,
  sample: (state, steps, done) => ({ steps, done }),
});
```

```js
// run.mjs
import { runBatches, pairedDifference } from '@pocketrts/measure/core';
const jobs = [2, 3].map(job => ({ job, seeds: [40, 15, 22, 40], maxSteps: 100 }));
const [a, b] = await runBatches(new URL('./worker.mjs', import.meta.url), jobs,
  { workers: 2, batchSize: 2, timeoutMs: 30000 });
console.table([pairedDifference(a.map(s => s.steps), b.map(s => s.steps))]);
```

Use `runBatch(scenario, job)` for an in-process baseline. Keep jobs immutable, results
serializable and each seed independent of earlier runs. Seed order and repetitions are
preserved. Choose a finite step bound and distinguish truncation from completion in the sample.
Pair only matching seed sequences. Keep faction choices, scoring, balance thresholds and
output formats in the application.

### Kit — reuse Node workers

Use the same worker as above, built with the current `serveBatches` so each reply echoes a
request id. The one-shot Core runner also accepts older workers.

```js
import { createPool } from '@pocketrts/measure/kit';

const pool = createPool(new URL('./worker.mjs', import.meta.url), {
  workers: 2, batchSize: 4, timeoutMs: 30000,
});
try {
  for (let wave = 0; wave < 8; wave++) {
    const seeds = Array.from({ length: 8 }, (_, i) => wave * 8 + i);
    const [samples] = await pool.run([{ job: 3, seeds, maxSteps: 3 }]);
    console.log(samples);
  }
} finally {
  await pool.close();
}
```

Concurrent calls share the worker limit and queue. Remove pending lists, microtask drains
and fork management. Keep worker bundling, scenarios, scoring and sampling in the game.
The optional deadline starts at dispatch for each chunk, including worker startup.
A timeout, worker error, unexpected exit or malformed reply closes the pool and rejects
all outstanding work. Recreate the pool to retry. Await all wanted results before closing.
Repeated close calls share the exit wait, cancel in-flight and queued work, and prevent reuse.

To compare startup costs, run the eight waves as one `runBatches` call, as eight awaited
calls and as the loop above. Compare samples by position and count forks separately from
elapsed time. For a startup-only comparison, use the fuel scenario in
[`worker.mjs`](../packages/measure/tests/worker.mjs) with its import changed to
`@pocketrts/measure/core`. Each seed then takes exactly three steps in this example.
The [pool tests](../packages/measure/tests/pool.test.ts) check reuse and
child exit without assuming a particular machine speed.

## Target selection, timing and impacts

Use `@pocketrts/units/combat` on the candidates returned by your spatial index. Use stable
numeric identities across ticks. Call the clocks once per simulation tick and save them
with the unit. This example deploys a launcher, tracks a moving target and resolves its
first impact. The game can use zero flight ticks for an instant hit.

```ts
import {
  acquireTarget, areaHits, intercept, sampleFlight, scatter, stepAttack, stepDeployment,
  type AttackClock, type Deployment, type Flight,
} from '@pocketrts/units/combat';

const origin = { x: 0, y: 0 };
const contacts = [{ id: 41, x: 12, y: 0, visible: true }];
const clock: AttackClock = { target: null, remaining: 0, cooldown: 0 };
const mount: Deployment = { phase: 'packed', remaining: 0 };
const timing = { windup: 2, cooldown: 6 };
let shot: Flight | undefined;
for (let tick = 0; tick < 10 && !shot; tick++) {
  const ready = stepDeployment(mount, 'deployed', 2, 1) === 'deployed';
  const target = acquireTarget(origin, contacts, {
    min: 2, max: 18, arc: { facing: { x: 1, y: 0 }, cosine: 0.5 },
  }, { allow: t => t.visible });
  const aim = target && intercept(origin, target, { x: 0, y: 3 }, 5);
  if (stepAttack(clock, ready && aim && target ? target.id : null, timing) && aim) {
    // Two fixed draws for this example. Supply a saved, seeded stream in a match.
    const draws = [0.6, 0.4];
    shot = { from: origin, to: scatter(aim, 0.5, () => draws.shift()!), durationTicks: aim.ticks, lift: 2 };
  }
}
if (shot) {
  const impact = sampleFlight(shot, Math.ceil(shot.durationTicks));
  const moved = [{ ...contacts[0], y: 9 }];
  const hits = areaHits(impact, moved, 1);
  if (hits[0]?.target.id !== 41) throw new Error('Expected the crossing target');
}
```

An undefined intercept needs a game decision, such as holding fire. Supply a signed
`gap` for surface range and optional scoring for priorities. Positions, speeds and
durations must use matching world units and simulation ticks. A flight has fixed endpoints.
Sample it each tick for display, then remove it on the first arrived tick. Apply game
rules for occlusion, collision along the path, friendly fire, damage and falloff separately.

## Queued orders and route overlays

Use a plain queue per unit. The game decides when an order is complete. A slot reused
by another unit automatically invalidates the old destination.

```ts
import { advanceOrders, issueOrder, orderRoutes, type Order } from '@pocketrts/units/orders';

const queue: Order<string>[] = [];
issueOrder(queue, { command: 'assist', destination: { kind: 'unit', slot: 0, uid: 12 } });
issueOrder(queue, { command: 'return', destination: { kind: 'point', point: { x: 8, y: 5 } } }, true);
const units = { alive: [1], uid: [12] };
const view = { ...units, position: (slot: number) => slot === 0 ? { x: 5, y: 2 } : undefined };
const lines = orderRoutes(view, [{ from: { x: 1, y: 1 }, orders: queue }]);
units.uid[0] = 13;
const next = advanceOrders(queue, units, () => false);
if (lines.length !== 2 || next?.command !== 'return') throw new Error('Invalid route');
```

Draw from observer-safe data. Omit hidden positions and never advance the simulation
from a filtered view. For a shared flag, supply a grouping key that includes the destination,
style and formation. Project the resulting endpoints into the minimap if needed.

## Time of day and weather

```ts
import { daylight, weather } from '@pocketrts/determinism/environment';

const light = daylight(2400, [{ tick: 400, light: 0 }, { tick: 1200, light: 1 }, { tick: 2000, light: 0 }]);
const sky = weather(57, 300, [{ value: 'clear', weight: 3 }, { value: 'fog', weight: 1 }], 30);
const tick = 615;
const frame = { light: light(tick), ...sky(tick) };
```

Keep the seed, schedule configuration and tick. Sample directly after a seek or resume.
The weather schedule uses the low 32 seed bits. Adjacent windows may repeat. Blend the
two chosen values with `blend` and define any visibility, movement or wind effects in the game.

## Virtual cursor and HUD

With `@pocketrts/input` 0.12.0, mount pointer lock before window capture listeners such as
`attachCamera`. The virtual cursor uses viewport CSS pixels. Give its artwork fixed positioning
at the viewport origin and `pointer-events: none`. Grant requests need a user gesture. Keep regular
controls usable when the browser refuses or lacks support.

```ts
import { mountPointerLock } from '@pocketrts/input/pointer-lock/kit';
import { mountCards, mountHorizontalScroll, mountTooltips } from '@pocketrts/input/hud/kit';

const lock = mountPointerLock(document.documentElement, {
  cursor(point) {
    cursor.hidden = !point;
    if (point) cursor.style.transform = `translate(${point.x}px, ${point.y}px)`;
  },
  changed(active) { toggle.textContent = active ? 'Release mouse' : 'Lock mouse'; },
  failed() { status.textContent = 'Mouse lock unavailable. Regular controls are active.'; },
});
toggle.disabled = !lock.supported;
toggle.onclick = () => lock.locked || lock.pending ? lock.exit() : lock.request();

const scroll = mountHorizontalScroll(row);
const cards = mountCards<string>(row, {
  resolve(event) {
    const element = (event.target as Element).closest<HTMLElement>('[data-unit]');
    return element && { element, value: element.dataset.unit!, drag: true };
  },
  project({ x, y }) {
    return document.elementFromPoint(x, y) === map ? clientToWorld(x, y) : null;
  },
  intent(action) {
    if (action.kind === 'tap') select(action.card.value);
    if (action.kind === 'preview') preview(action.drop);
    if (action.kind === 'end') preview(null);
    if (action.kind === 'drop') send(action.card.value, action.drop);
  },
});
const tips = mountTooltips(hud, { blocked: () => cards.dragging });

function dispose() {
  toggle.onclick = null;
  lock.dispose();
  cards.dispose();
  tips.dispose();
  scroll.dispose();
}
```

Use a positioned HUD root with `data-tooltip` text on controls. Give each native card button a
`click` handler for keyboard and assistive activation (`event.detail === 0`). The Kit handles
pointer taps. The [flight map](../apps/input-demo/src/deck.ts) also shows double taps, keyboard
activation, drag previews and the scroll controls. Keep selection, disabled reasons, target
validation and orders in the scene.

### Dynamic action menus

With `@pocketrts/input` 0.13.0, give the Kit a positioned HUD root and an absolutely positioned
scrolling panel at its origin. Label the panel as a group of native buttons.
Return stable keys and fresh values from each render. Values are held by reference.

```ts
import { mountActionMenu } from '@pocketrts/input/hud/kit';

type Quote = { id: number; price: number };
const menu = mountActionMenu<Quote>(root, panel, {
  render() {
    panel.replaceChildren();
    return offers.map(({ id, price, label, enabled }) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label + ' · ' + price;
      button.disabled = !enabled;
      panel.append(button);
      return { key: id, button, value: { id, price } };
    });
  },
  activate(quote, stale) {
    if (!stale && canBuy(quote)) buy(quote);
  },
});
trigger.onclick = event => menu.open(trigger, event.detail === 0);
```

Call `refresh()` when data or layout changes. A held action keeps its original
value. When the underlying selection disappears, call `invalidate()` and decide
in `activate` whether the stale choice is still valid. To cancel unconditionally,
call `close()`. Remove the trigger handler and call `dispose()` on teardown.
Let the Kit handle confirmation, including assistive clicks, so one press issues
only one order. Try holding an offer in the [drone demo](../apps/input-demo).

## Touch HUD

```ts
import { HudButtons, HudLayout } from '@pocketrts/input/hud';

const layout = new HudLayout({ width: 420, height: 240 }, { width: 640, height: 360 }, { left: 20 });
const buttons = [{ id: 'rally', x: layout.width - 80, y: layout.height - 80, width: 80, height: 80 }];
const hud = new HudButtons<string>(450);
const at = layout.local({ x: 405, y: 220 });
const captured = hud.down(7, at, 100, buttons);
const holds = hud.update(560);
const tap = hud.up(7, at, 600);
if (!captured || holds.length !== 1 || tap) throw new Error('Unexpected HUD event');
```

Draw with the same layout and safe insets. Route each pointer by its down result, retaining
that choice through release or cancellation. Forward other pointers to the battlefield
gesture recognizer. Cancel all presses on blur or relayout. Poll for holds even between moves.

### Fit a DOM HUD to small screens

With `@pocketrts/input` 0.15.0, `mountHudScaling` lays a full-viewport root out at the size your layout needs and
scales it onto the screen. The game decides the minimum sizes, the tiers and when to scale at all.

```ts
import { elementFrame, mountHudScaling } from '@pocketrts/input/hud/kit';

const scaling = mountHudScaling(app, {
  minimum: ({ height }) => !playing ? null : height <= 600 ? { width: 700, height: 334 } : { width: 1100, height: 600 },
  changed: () => { hudButtons.cancel(); redraw(); },
});
// After the game itself switches layout or enters a match:
scaling.refresh();
// Client coordinates of a pointer to the panel's own CSS pixels, scaled or not:
const at = elementFrame(panel).toLocal({ x: event.clientX, y: event.clientY });
```

```css
.panel { max-height: calc(var(--hud-height, 100dvh) - 40px) }
.corner { left: calc(env(safe-area-inset-left) / var(--hud-scale, 1)) }
```

Viewport units and media queries keep seeing the real screen. Pointer events and `getBoundingClientRect` use screen
pixels, while `offsetWidth` and CSS lengths inside the root are logical. Convert wherever the two meet. The tooltip,
menu, card and control Kits already do. Remove your own resize handling and transform for the same root.

## On-screen camera controls

[The five controls](../packages/input/README.md#on-screen-controls) bind to elements your page already has.
Read the joystick each frame, sync the slider and compass from the camera, and call `release()` when the layout
switches or a dialog takes over. Remove click listeners for the same action. Markup, styles, accessible names and
what each control does stay in the application.

## Keep the browser from interrupting a match

With `@pocketrts/input` 0.16.0, mount the guards you need when a match starts and dispose of them when it ends.

```ts
import { mountBackGuard, mountEdgeSwipeGuard, mountZoomReset } from '@pocketrts/input/page/kit';

const back = mountBackGuard({ marker: 'match-guard', blocked: () => showNotice('Use the menu to leave the match.') });
const guards = [
  back,
  mountZoomReset(),
  mountEdgeSwipeGuard({ owns: target => !!target.closest('#battlefield, #minimap') && !target.closest('button') }),
];
// When the match ends
for (const guard of guards) guard.dispose();
```

- **Back.** The guard cannot act before the player's first press or key, nor between an absorbed back and the next one. Going
  back several entries at once also gets past it. A press on a **Leave** button arms it again, and `dispose()` leaves
  its entry in the history, so to go back from there read `back.armed`, dispose of the guard, and call
  `history.go(-2)` if it was armed or `history.back()` if not. This assumes the game added no history entries of its own.
  If it does, for a dialog say, its own `history.back()` meets the guard entry first in the same way.
- **Edge swipes.** Only touches on elements `owns` accepts are guarded, so a swipe that starts on anything else still navigates.
  Those touches send pointer events but no click. The back guard still absorbs a back swipe that gets through.
- **Zoom.** The page needs a viewport meta element and is expected to rest at scale 1. The reset covers iOS Safari, which
  ignores `user-scalable=no` and `maximum-scale`. Occasionally Safari keeps the zoom until the player pinches again, so
  keep a way to pause or leave within reach. Desktop browsers ignore the viewport element, so their zoom stays.
  Zooming is an accessibility aid, so leave it available outside the match.

## Spatial sound and voice limits

```ts
import { VoiceMixer } from '@pocketrts/audio/core';

const mixer = new VoiceMixer<string>(12);
const listener = { x: 1, y: 0, radius: 20 };
const events = [2, 3, 4].map(x => ({ key: 'nearby', sound: 'bell', at: { x, y: 2 }, cooldownMs: 100 }));
const { stop, start } = mixer.mix(250, listener, events);
if (stop.length || start[0].count !== 3) throw new Error('Expected one grouped sound');
mixer.ended(start[0].id);
```

Submit only information the listener may hear. Process stops before starts and wire
`ended` to completion or failure. Scheduling consumes the cooldown. Use separate keys for
sounds that should remain distinct, and stop the ids returned by `clear()` when leaving a match.
With Core the game owns assets, loops, audio context and playback.

### Kit — play through Web Audio

```ts
import { BrowserAudio } from '@pocketrts/audio/kit';

const player = new BrowserAudio({
  capacity: 20, cacheBytes: 48 * 1024 * 1024, maxDelayMs: 350, grouping: 'nearest',
});
playButton.onclick = () => { void player.unlock(); };
// During play, submit audible events and update each persistent engine by key.
player.mix(simulationMs, listener, audibleArrows);
player.loop('engine-7', engineUrl, throttle, pan);
player.music(scoreUrl, 0.5);
```

Unlock from a user gesture. Use simulation milliseconds for cooldowns. The playback clock
limits late starts independently. Supply a camera-relative `listener.right` or your own
`spatial` callback. Set loop gain to zero to fade it out. Use `setPaused` to suspend or
resume and `setEnabled` for music and effects separately. Resubmit desired tracks after
enabling a channel. Use `clear()` between matches and await `dispose()` on teardown.

To process the entire mix, return fresh nodes in signal order from
[`output(context)`](../packages/audio/README.md#route-the-whole-mix). To drive a single
loop from many moving sources, collect audible positions in a new `SourceField` each
frame and pass the group's gain and pan to `loop`.

Remove manual `ended` calls, the second voice limit, fetch and decode maps, PCM eviction,
retry timers and gain-node cleanup. One player accounts for pending one-shots, playing
sounds, loops, fades and music. Failed loads retry on a later submission after backoff.
Keep asset selection, audibility, weather, score transitions and saved preferences in the game.

## Static scenery, outlines, portraits and effects

```ts
import * as THREE from 'three';
import { EffectPool, outlineMaterial, portraitCamera, staticBatches } from '@pocketrts/three/scene';

const geometry = new THREE.SphereGeometry(1);
const surface = new THREE.MeshBasicMaterial({ color: 'silver' });
const shell = outlineMaterial('black', 0.04);
const props = staticBatches([surface, shell].flatMap(material => [0, 3].map(x => ({
  geometry, material, matrix: new THREE.Matrix4().makeTranslation(x, 0, 0),
}))));
const scene = new THREE.Scene();
scene.add(props.group);
const camera = portraitCamera(new THREE.Sphere(new THREE.Vector3(), 1.1), new THREE.Vector3(0, 0, 1), 1);
const effects = new EffectPool(12, () => new THREE.Mesh(geometry, surface));
scene.add(effects.group);
effects.spawn(0, 200)?.position.set(0, 1, 0);
effects.update(100, (node, age) => node.scale.setScalar(1 - age));
// Render with the application's renderer and target, then release the scene on teardown.
effects.dispose(() => {});
props.dispose();
geometry.dispose();
surface.dispose();
shell.dispose();
```

Batch positive-scale transforms by region. An outline is a second, expanded shell for
closed, smooth, opaque geometry. Allow for the shell when culling. Its width is in local
units and varies in screen pixels with zoom. Frame portraits from bounds that include
animation. Use the existing `Puppet.pose` layers for multi-part rigs. Keep model structure,
effect art, transforms, render targets and shared resource lifetimes in the application.

## Sprites and cached portraits

[`SpriteKit`](../packages/three/README.md#sprite-kit-pocketrtsthreespriteskit) draws health bars, rings, names and
particles from one atlas, with a draw call per layer in use. Give the terrain a `renderOrder` below -1 when the
`ground` layer marks it. Adding to a full atlas throws and leaves it usable, so decide which images may be missing.

[`PortraitKit`](../packages/three/README.md#portrait-kit-pocketrtsthreeportraitskit) draws unit pictures with the
battlefield's renderer and keeps them by key. Put everything the picture depends on in the key: model, team, size and
equipment. Keep the batch and material of a model across its portraits. Warm the pictures a match needs while the
page is idle, and again after a lost WebGL context is restored.

What a sprite or portrait shows, its art, its framing and when it changes stay in the application.

## What belongs to the game

Vehicle steering and turret behavior, armor facing, ammunition and supply rules, strategic
AI, economies, construction, morale formulas and missions belong to individual games.
The shared library supplies operations on data the game provides. It has no world model,
unit roster or victory rules. A new game can reuse these operations without adopting
another game's design.

# Using the RTS building blocks

Install only the packages you use. No package requires another Pocket RTS package at runtime.
The grid build includes the deterministic operations it uses. The three.js renderer has a
`three` peer. The measurement package runs in Node. These examples use application-selected
numbers and leave the world model, game rules, assets and storage to the caller.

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
import { createLobby, reduceLobby, matchHooks, applyControl, ChatGate } from '@pocketrts/net/lobby';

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

## Minimap and gestures

```ts
import { Minimap, CombatPings, fogLayer, minimapGestures } from '@pocketrts/input/minimap';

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

## Headless measurements

Install `@pocketrts/measure` as a development dependency. Export a scenario to share between
tests and a Node worker. Compile TypeScript worker entries to runnable JavaScript first.

```js
// worker.mjs
import { serveBatches } from '@pocketrts/measure';
serveBatches({
  create: (cost, seed) => ({ fuel: seed, cost }),
  advance: state => { state.fuel -= state.cost; },
  finished: state => state.fuel <= 0,
  sample: (state, steps, done) => ({ steps, done }),
});
```

```js
// run.mjs
import { runBatches, pairedDifference } from '@pocketrts/measure';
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

## Spatial sound and voice limits

```ts
import { VoiceMixer } from '@pocketrts/audio';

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
The game owns assets, loops, audio context and playback.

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

## What belongs to the game

Vehicle steering and turret behavior, armor facing, ammunition and supply rules, strategic
AI, economies, construction, morale formulas and missions belong to individual games.
The shared library supplies operations on data the game provides. It has no world model,
unit roster or victory rules. A new game can reuse these operations without adopting
another game's design.

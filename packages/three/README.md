# @pocketrts/three

Batch drawing for armies in [three.js](https://threejs.org/): skeletal animation baked into a bone texture, so thousands of animated units draw in one instanced call per model and level of detail, each unit with its own clip, transition, team color, scale and custom values. The batches draw with your own materials, so each scene keeps its own lighting, fog and effects. Around them, [sprites](#sprite-kit-pocketrtsthreespriteskit) draw bars, rings, names and particles from one atlas, and [portraits](#portrait-kit-pocketrtsthreeportraitskit) are drawn offscreen with the renderer you already have and cached.

See [Filter animated units](../../docs/rts-integration.md#filter-animated-units) and [Screen-space outlines](../../docs/rts-integration.md#screen-space-outlines) for integration examples.

## Install

```sh
pnpm add @pocketrts/three three
```

ES module, TypeScript types included. `three` is a peer dependency: versions 0.170 to 0.187 are supported (see [three.js versions](#threejs-versions)).

## Concepts

- **Baking.** `RigBaker` merges rigged meshes and rigid parts into one geometry and records clips by posing them frame by frame. Every bone (or rigid part's node) is a column of the bone texture, every recorded frame a row. The result is a `BakedModel`.
- **Model space.** The model's front is +X, up is +Y and its feet stand at y = 0. An instance's `yaw` (radians) turns +X toward +Z, so on a map whose x and y are the ground's x and z, `yaw = atan2(dy, dx)`.
- **Rows.** An instance plays a clip by naming a row of the bone texture, with a fraction: the shader interpolates between frames. `clipRow(clip, phase)` maps a phase in [0, 1] to a row. What a phase is stays in the game: seconds since the clip started, distance walked over the stride, the simulation's own attack timer.
- **Transitions.** When an instance changes clip, the last pose of the old clip can fade out: pass its frozen row as `prevRow` and the fade weight as `blend`. `ClipTransitions` tracks this per unit slot.
- **Team colors.** Parts modeled for team colors (in white or grey) are multiplied by each instance's `tint`. All teams share one batch.
- **Levels of detail.** Source vertices may carry `LOD_ATTRIBUTE` (`_lod`): the coarsest level that still draws them. Baking sorts triangles coarsest first, so level k draws a prefix of the index and all levels share one vertex buffer and texture. `lodLevel` picks a unit's level from its screen height with hysteresis.
- **Your materials.** A batch takes a material you made (Lambert, Phong, Standard, Physical, Toon, Basic…) with your parameters, uniforms and `onBeforeCompile`. It patches the vertex shader to place and skin the unit, then runs your hook, which sees the patched code. Two scenes that need different looks (a battlefield under fog, a portrait with its own lights) each use their own batch and material; batches share nothing but the model's read-only data, so drawing one scene never changes another.
- **What stays in the game:** the models and which clip plays when, the mapping of game states to clips, fog, which objects to outline, effect assets and animation, and the level thresholds. Cull and pick units yourself with the low-level batches, or provide their bounding spheres to the scene kit.

## Example

```ts
import * as THREE from 'three';
import { ClipTransitions, RigBaker, UnitLodBatches, clipRow, lodLevel, loopPhase, screenHeight } from '@pocketrts/three';

// Bake: a node per moving part, then clips recorded by posing them
const baker = new RigBaker();
const arm = new THREE.Group();
baker.root.add(arm);
baker.addRigid(new THREE.Mesh(armGeometry, new THREE.MeshLambertMaterial({ name: 'team' })), arm, { team: m => m.name === 'team' });
baker.clip('walk', 0.8, (t, phase) => arm.rotation.set(0, 0, Math.sin(phase * Math.PI * 2) * 0.4));
const model = baker.build();

// Draw: one batch per level of detail, with this scene's own material
const batches = new UnitLodBatches(model, () => new THREE.MeshLambertMaterial());
scene.add(batches.group);
const transitions = new ClipTransitions();
const draw = { x: 0, y: 0, z: 0, yaw: 0, row: 0, prevRow: 0, blend: 0, tint: new THREE.Color() };

function frame(time: number) {
  batches.begin();
  for (const u of visibleUnits) {
    const clip = model.clips[u.clipName];
    Object.assign(draw, { x: u.x, y: 0, z: u.y, yaw: u.facing, row: clipRow(clip, loopPhase(clip, time - u.since)) });
    transitions.update(u.slot, clip, draw.row, time, 0.2);
    draw.prevRow = transitions.prevRow;
    draw.blend = transitions.weight;
    draw.tint.copy(teamColors[u.team]);
    u.level = lodLevel(screenHeight(camera, canvas.height, draw.x, 0, draw.z, model.height), u.level ?? 0, [48, 24]);
    batches.at(u.level).add(draw);
  }
  batches.end();
  renderer.render(scene, camera);
}
```

The [demo](../../apps/three-demo) runs a battlefield with fog, sprites and offscreen portraits from one renderer, and checks the rendered pixels.

## Interface

| Export | Role |
|--------|------|
| `RigBaker` | Merges parts and records clips into a `BakedModel` (below). |
| `BakedModel` | `geometry`, `bones` (the texture), `clips`, `influences` (1 or 2 bones per vertex), `flat`, `bounds` and `height` (first recorded frame), `lods` (index count per level, full first), `levels`, `packed()`, `dispose()`. `poseRadius` gives a cached bounding radius for an animated pose. |
| `Puppet` | A posable clone of a rigged scene with its `AnimationClip`s, for recording glTF clips: `pose(layers)` resets every node and applies clips sampled at given times, optionally only on nodes whose names match (`only` / `except`), so upper and lower body can come from different clips. |
| `UnitBatch` | One instanced mesh of a model at one level (below). |
| [`unitInFrustum`](src/poseBounds.ts) | Tests whether a posed instance may intersect a frustum. |
| `UnitLodBatches` | One `UnitBatch` per level of a model: `group` (add it to the scene), `batches` (full detail first), `at(level)` (truncated toward zero and clamped to the model’s levels, with NaN treated as 0), `begin()`, `end()`, `dispose()`. The material factory is called once per level. |
| `UnitDraw` | What `add()` takes: `x`, `y`, `z`, `yaw`, `row`; optional `prevRow`, `blend` (default 0), `scale` (1), `tint` (white; any `{ r, g, b }` in linear space, such as a `THREE.Color`), `custom` (four numbers, default zeros). Reuse one object. |
| `Clip`, `clipRow(clip, phase)`, `loopPhase(clip, seconds)` | A clip's `start` row, step count `n` and `seconds`; the row at a phase (clamped to [0, 1], so one-shot clips hold their end); the phase of a looping clip after some seconds. |
| `ClipTransitions` | Per-slot fades between clips: `update(slot, clip, row, time, blendSeconds, restart?)` sets `prevRow` and `weight`; `reset(slot)` when a slot gets a new unit. A slot not updated for `stale` seconds (default 1) starts its next clip without a fade. Slots grow as needed. |
| `lodLevel(px, prev, thresholds, hysteresis?)` | Choose a level from the screen height in pixels. The starting level is `prev` truncated toward zero and clamped to [0, `thresholds.length`], with NaN treated as 0. Level k gives way to k + 1 at `thresholds[k]`, with hysteresis of 0.12 by default. |
| `screenHeight(camera, viewportPx, x, y, z, height)` | Projected height in pixels of an upright object; perspective or orthographic; 0 behind a perspective camera. |
| `LOD_ATTRIBUTE`, `TEAM_ATTRIBUTE` | `'_lod'` and `'_team'`, optional per-vertex source attributes (glTF custom attribute names). |
| `sortByLod`, `facetNormals`, `packGeometry`, `PackedGeometry` | The steps baking uses, for asset tools. |
| `patchUnitMaterial`, `UNIT_VERTEX_PARS` | The material patch a batch applies, and its shader declarations, for custom pipelines. |

### `RigBaker`

| Member | Role |
|--------|------|
| `root` | Parent every model and part under it; its space is model space. |
| `addSkinned(scene, options?)` | Adds every mesh under `scene`: skinned meshes keep their two strongest bones per vertex; other meshes (a sword under a hand bone) move rigidly with their own node. Bones and inverse bind matrices shared by several meshes take one column. |
| `addRigid(part, parent, options?)` | Adds a mesh or bare geometry moving rigidly with `parent`; its vertices are in the parent's local space. Parts on the same node share its column. |
| `clip(name, seconds, pose, fps = 30)` | Records `round(seconds × fps)` frame steps plus the end pose, calling `pose(t, phase)` for each. Returns the `Clip`. |
| `alias(name, from)` | Another name for a recorded clip; no extra rows, and transitions see the same clip. |
| `build()` | The `BakedModel`. Every bone or node a part moves with must be added before the first clip is recorded. |

Recording a loaded glTF's clips with `Puppet`:

```ts
const puppet = new Puppet(gltf, [extraClips.animations]);
baker.root.add(puppet.scene);
baker.addSkinned(puppet.scene, { team: m => m.name.startsWith('team') });
for (const [name, seconds] of puppet.durations) baker.clip(name, seconds, t => puppet.pose([{ clip: name, t }]));
// An attack on the upper body over a walk on the legs
baker.clip('walkAttack', 0.8, t => puppet.pose([{ clip: 'walk', t }, { clip: 'attack', t, only: /spine|arm|hand|head/i }]));
```

`pose()` samples a clip's end (`t` equal to its duration) at its last keyframe and wraps times outside the clip, and `node(name)` finds a node of the clone, for attaching rigid parts with `addRigid`.

Part options: `team(material)` marks the materials whose vertices take the team color (vertices with `_team` = 1 do too), and `paint(v)` changes each vertex's linear `color` or `team` flag, given its `position` and `bone`: the name of its strongest bone, or for a rigid part the node it moves with.

Vertex colors come from the source's `color` attribute times the material's `color`; textures are not sampled. Baking needs float textures (WebGL 2). The texture is `4 × columns` texels wide and one row per frame, so keep its height under the device's maximum texture size (4096 is safe nearly everywhere: over two minutes of clips at 30 frames per second).

A model whose vertex normals all equal their face normals and that has one bone per vertex is **flat**: its normals are dropped (the material shades flat) and, at most 256 columns and colors, `packed()` gives a vertex format of 8 bytes instead of 60. Batches use it unless `pack: false`.

### `UnitBatch`

`new UnitBatch(model, material, options?)`; options `level` (0), `pack` (true), `capacity` (64; grows by doubling), `castShadow` (true), `receiveShadow` (true).

| Member | Role |
|--------|------|
| `mesh` | The mesh to add to a scene. The game handles culling and picking. Raycasts skip the mesh because only the shader places its instances. Instances are in the mesh's space. |
| `begin()`, `add(draw)`, `end()` | Rewrite the instances every frame. `add` returns the instance index; `end` uploads the used part and hides the mesh when empty. |
| `addIfVisible` | Submits an instance with optional pose-based frustum culling. |
| `count`, `capacity`, `level` | Instances this frame; current capacity; the level drawn (clamped to the model's). |
| `dispose()` | Frees the batch, its shadow materials and the material it was given. The model is freed separately with `model.dispose()`, after its last batch. |

The batch sets `vertexColors` (and `flatShading` for flat models) on the material, patches it before your `onBeforeCompile` and combines your `customProgramCacheKey` (or your hook's source) with the model's variant. Give each batch its own material: its uniforms hold the model's texture. In your hook, `transformed` is already the unit's position in mesh space after `#include <begin_vertex>`; the vertex shader has `aCustom` and a `varying vec4 vUnitCustom` you can declare in your fragment shader. Shadows use depth and distance materials the batch makes, without frame interpolation or transitions. A three.js shader without the expected chunks throws when it compiles rather than drawing nothing.

### Scene Kit (`@pocketrts/three/scene/kit`)

Use `SceneKit<Id>` to own the batches in one scene. It culls animated units against a WebGL
camera's frustum, remembers detail levels by stable ID and picks from the last completed frame.
The game still decides which units to submit, what to highlight and when to draw.

```ts
import * as THREE from 'three';
import { SceneKit } from '@pocketrts/three/scene/kit';
import type { StaticInstance } from '@pocketrts/three/scene/core';

// model is a BakedModel. Attach the group at the world origin, with identity transforms.
const kit = new SceneKit<number>();
scene.add(kit.group);
const props: StaticInstance[] = [{ geometry, material, matrix: new THREE.Matrix4() }];
kit.addStatic(props);
kit.addModel(model, () => new THREE.MeshLambertMaterial(), {
  radius: 2, pickRadius: 0.7, thresholdsPx: [48, 24],
});

camera.updateMatrixWorld();
kit.begin(camera, canvas.height);
const level = kit.add(42, model, { x: 0, y: 0, z: 0, yaw: 0, row: 0 });
kit.end();
renderer.render(scene, camera);
const caster = new THREE.Raycaster();
caster.setFromCamera(new THREE.Vector2(0, 0), camera);
const picked = kit.pick(caster.ray);

// On teardown, release shared assets only after their last user.
kit.dispose();
geometry.dispose();
material.dispose();
model.dispose();
```

- Call `addStatic(items)` per culling region. It returns the group's static meshes as a
  `THREE.Group`. Register each model once with `addModel(model, materialFactory, options)`.
  The returned `UnitLodBatches` exposes per-level counts and capacities. Let the kit drive
  its frame and disposal methods. Each level takes a fresh material.
  If you already handle visibility, detail and selection, write directly with
  `batches.at(level).add(pose)` between `kit.begin` and `kit.end`. This bypasses the Kit's
  culling, ID tracking, detail history and picking. Use `kit.add` with an explicit level to
  keep sphere culling and picking.
- `SceneModelOptions` takes the batch options except `level`, plus a positive finite `radius`
  in model units covering all poses around (0, model.height / 2, 0). `pickRadius` defaults
  to that radius and may be smaller for a closer fit to the body. Both scale with the
  instance. `thresholdsPx` defaults to an empty array (full detail). Use descending positive
  heights with the same hysteresis as `lodLevel`.
- Repeat `begin(camera, viewportPx)`, `add(id, model, draw, level?)` and `end()` for each
  frame. Supply current camera matrices, positive viewport height and positive scales.
  Submit each ID once. `add` returns the chosen level or `undefined` when culled.
  A supplied level overrides automatic detail, clamped to the model's levels. Missing
  and culled units lose their detail history at frame end.
- `pick(ray)` returns the nearest submitted body's ID along a normalized world ray,
  or `undefined` for a miss, during a frame or after disposal. This approximates units
  with spheres and ignores scenery and pixel occlusion. Use IDs distinct from `undefined`.
- [`setOutline` and `render`](src/sceneKit.ts) configure and draw the optional screen-space outline pass with the scene.
- `dispose()` detaches the group and frees static instance resources and unit batches
  once. Create another kit to rebuild. The renderer, models, static geometries, static
  materials and their textures remain yours. Invalid dimensions throw `RangeError`,
  and invalid lifecycle calls throw `Error`.

### Scene Core (`@pocketrts/three/scene/core`)

The existing `@pocketrts/three/scene` import exposes these same helpers. Combine them with
`UnitLodBatches` from the package root for direct control of each batch.

| Export | Role |
|--------|------|
| `staticBatches`, `StaticInstance` | Group repeated scenery into instanced meshes by shared geometry and material. |
| `outlineMaterial` | Draw an expanded back-face shell around a closed mesh with smooth normals. |
| [`ScreenOutline`, `ScreenOutlineOptions`](src/screenOutline.ts) | Draw outlines in screen space using application-supplied object IDs and scene depth. |
| [`checkOutlineSupport`, `OutlineIssue`](src/screenOutline.ts) | Probe whether the renderer supports the screen-space pass. |
| `portraitCamera` | Frame a subject's bounding sphere in an orthographic portrait view. |
| `EffectPool` | Limit and reuse short-lived scene objects and drive their animation by age. |

### Sprite Kit (`@pocketrts/three/sprites/kit`)

Use `SpriteKit` for the flat drawings of a battlefield: health bars, rings, names, particles and trails. You draw each
image once on a 2D canvas into a shared atlas, then write the frame's sprites into layers. Each layer with sprites in it
is one draw call.

```ts
import * as THREE from 'three';
import type { SpriteDraw } from '@pocketrts/three/sprites/core';
import { SpriteKit } from '@pocketrts/three/sprites/kit';

const sprites = new SpriteKit();
scene.add(sprites.group); // at the world origin
terrain.renderOrder = -2; // the ground layer draws over it
const ring = sprites.add(32, 32, 2, c => {
  c.strokeStyle = '#fff';
  c.lineWidth = 3;
  c.beginPath();
  c.arc(16, 16, 13, 0, Math.PI * 2);
  c.stroke();
});
const draw: SpriteDraw = { sprite: ring, mode: 'ground', x: 0, y: 0.03, z: 0, width: 1.7, height: 1.7 };

function frame() {
  sprites.begin();
  for (const u of visibleUnits) {
    Object.assign(draw, { x: u.x, z: u.y, tint: teamColors[u.team] });
    sprites.layers.ground.add(draw);
  }
  // The drawing area in CSS pixels
  sprites.end(canvas.clientWidth, canvas.clientHeight);
  renderer.render(scene, camera);
}
```

| Member | Role |
|--------|------|
| `group` | The meshes of all layers, to add to the scene. |
| `atlas` | The kit's `SpriteAtlas`. |
| `layers` | One `SpriteBatch` per layer; add the frame's sprites to them. |
| `add(width, height, scale, draw)` | Draws an image into the atlas and returns its `Sprite`. |
| `begin()`, `end(width, height)` | Start the frame's sprites and upload them. |
| `dispose()` | Frees the batches and the atlas texture. |
| `SPRITE_LAYERS`, `SpriteKitOptions` | The default layers below, and the options to replace them or configure the atlas. |

| Layer | Drawn |
|-------|-------|
| `ground` | Under every model. |
| `raised` | On the surface of a model (a bridge, a wall top), hidden by what stands in front. |
| `world` | Between the models. |
| `overlay` | Over everything. |

The `ground` layer draws among the opaque objects without a depth test, so **give the terrain a `renderOrder` below -1**.

### Sprite Core (`@pocketrts/three/sprites/core`)

The `@pocketrts/three/sprites` import exposes the same exports. Use them to manage the atlas and batches yourself.

| Export | Role |
|--------|------|
| [`SpriteAtlas`](src/spriteAtlas.ts) | Packs drawings into one canvas texture that grows: `add` draws a sprite, `redraw` replaces its picture, `dispose` frees the texture. |
| [`SpriteBatch`](src/spriteBatch.ts) | Draws one layer's sprites in one instanced call, rewritten between `begin()` and `end()`. Its `color` option replaces how a pixel gets its color. |
| `Sprite`, `SpritePainter` | A drawn image's place in the atlas and its size; the 2D drawing function that paints one. |
| `SpriteDraw`, `SpriteMode` | One sprite to draw: facing the `camera`, flat on the `ground`, sized in `screen` pixels or turned around an `axis`. Reuse one object. |
| `SpriteAtlasOptions`, `SpriteBatchOptions`, `SpriteRect` | Options of the two classes, and a region in texels. |

- The atlas texture holds premultiplied display values. A custom `color` function receives premultiplied samples.
- Sprites are addressed in texels, which keep their position when the atlas grows, so sprites already written for the
  frame stay valid when a later `add` enlarges it.
- When the atlas has no room left within `maxSize` (or the browser refuses a larger canvas), `add` throws and leaves
  the atlas usable. Handle it where the number of images is open-ended, such as unit names.

### Portrait Kit (`@pocketrts/three/portraits/kit`)

Use `PortraitKit` for unit pictures in a HUD. It draws on a transparent background with a renderer you may already be
using for the main view, leaves that renderer's target and clear color as they were, and keeps each picture by key.

```ts
import * as THREE from 'three';
import { UnitBatch, clipRow } from '@pocketrts/three';
import { PortraitKit } from '@pocketrts/three/portraits/kit';
import { portraitCamera } from '@pocketrts/three/scene/core';

// model is a BakedModel. The portraits have their own lights, material and batch.
const studio = new THREE.Scene().add(new THREE.HemisphereLight(0xffffff, 0x887766, 3));
const sitter = new UnitBatch(model, new THREE.MeshStandardMaterial(), { capacity: 1, castShadow: false, receiveShadow: false });
const view = portraitCamera(model.bounds.getBoundingSphere(new THREE.Sphere()), new THREE.Vector3(1, 0.4, 0.8), 1);

const portraits = new PortraitKit<{ team: number; size: number }>(renderer, {
  scene: studio,
  key: ({ team, size }) => `${team}/${size}`,
  create({ team, size }, stage) {
    sitter.begin();
    sitter.add({ x: 0, y: 0, z: 0, yaw: 0, row: clipRow(model.clips.idle, 0), tint: teamColors[team] });
    sitter.end();
    return stage.shoot(sitter.mesh, view, size);
  },
});

panel.append(portraits.get({ team: 0, size: 128 })); // a canvas
const cancel = portraits.warm(teamColors.map((_, team) => ({ team, size: 128 })));

// On teardown
portraits.dispose();
sitter.dispose();
```

| Member | Role |
|--------|------|
| `get(spec)`, `has(spec)`, `size` | The cached image or a new one; whether one is held; how many are. |
| `warm(specs, done?)` | Makes the missing images one per idle moment, calls `done` after the last and returns a function that cancels the rest. |
| `invalidate(matches?)` | Drops matching images, or all of them. |
| `dispose()` | Cancels warming, drops the images and frees the offscreen target. |
| `PortraitStage` | What `create` draws with: `shoot` returns the picture as a canvas, `own` disposes a temporary resource once the image is made. |
| `PortraitKitOptions` | `key`, `create`, the lights' scene, antialiasing, the idle scheduler, and the cache's limit and release callback. |
| `portraitCanvas(pixels)` | Copies `PortraitPixels` to a new canvas. |

- **The key must include everything the picture depends on** (team, size, equipment), or specs share a stale image.
- Drawing throws while the WebGL context is lost. Warming skips the images that fail, so warm again after the context is
  restored.
- Do not pass `own` a material that many portraits use: its shader program would be linked again for every image. Keep
  it, as the example keeps its batch, and dispose it yourself.

### Portrait Core (`@pocketrts/three/portraits/core`)

The `@pocketrts/three/portraits` import exposes the same exports. Use them to separate drawing from caching.

| Export | Role |
|--------|------|
| [`PortraitRenderer`](src/portraits.ts) | Draws one object offscreen and returns its pixels; `dispose` frees its target. |
| [`PortraitCache`](src/portraits.ts) | Keeps images by key, made on demand or in idle moments, dropping the least recently used. The Kit is this cache with a `PortraitRenderer`. |
| `PortraitPixels` | The pixels of a picture. |
| `IdleScheduler` | Runs a task when the page has time and returns a function that cancels it. |
| `PortraitRendererOptions`, `PortraitCacheOptions` | Options of the two classes. |

### Render quality (`@pocketrts/three/quality`)

| Name | Purpose |
| --- | --- |
| `deviceTier`, `DeviceCapacity` | Select a game-defined quality tier from available device readings. |
| `pixelRatioFor` | Cap the device pixel ratio and apply the current resolution scale. |
| `DynamicRes`, `ResolutionPolicy` | Adjust resolution from measured frame times and reverse reductions that yield too little improvement. |

## three.js versions

These paths use three.js internals in the supported 0.170 to 0.187 range.

- The shader chunks the patch replaces (`#include <common>`, `void main() {`, `#include <beginnormal_vertex>`, `#include <begin_vertex>`, `#include <color_vertex>`). A missing chunk throws.
- Growing a batch: three.js caches an instanced geometry's capacity in the private field `_maxInstanceCount` on its first draw and clamps later draws to it. The batch clears the field when it grows; were the field renamed, instances past the first capacity would silently not draw. The demo's "A grown batch draws every unit" check catches that.
- Growing a sprite batch relies on the geometry's `dispose()` dropping that same field. The demo's "The atlas and the batch grow within a frame" check catches a change.
- The sprite shader calls three.js's `sRGBTransferEOTF` and `linearToOutputTexel` and includes its `logdepthbuf` chunks. A missing name fails to compile.
- Screen-space outlines and portraits mark their RGBA8 offscreen targets with `isXRRenderTarget` to use canvas tone mapping and sRGB encoding. For outlines, `checkOutlineSupport` verifies the result by reading a probe pixel. Compositing needs standard depth, so the check also rejects logarithmic and reversed depth. Portraits have no probe; the demo's "Portraits keep their colors, edges and the main view" check reads their colors back.

## License

MIT

# @pocketrts/three

Batch drawing for armies in [three.js](https://threejs.org/): skeletal animation baked into a bone texture, so thousands of animated units draw in one instanced call per model and level of detail, each unit with its own clip, transition, team color, scale and custom values. The batches draw with your own materials, so each scene keeps its own lighting, fog and effects.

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
- **What stays in the game:** the models and which clip plays when, the mapping of game states to clips, fog, which objects to outline, effect assets and animation, culling units outside the view before adding them, and the level thresholds.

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

The [demo](../../apps/three-demo) runs a battlefield with fog and offscreen portraits from one renderer, and checks the rendered pixels.

## Interface

| Export | Role |
|--------|------|
| `RigBaker` | Merges parts and records clips into a `BakedModel` (below). |
| `BakedModel` | `geometry`, `bones` (the texture), `clips`, `influences` (1 or 2 bones per vertex), `flat`, `bounds` and `height` (first recorded frame), `lods` (index count per level, full first), `levels`, `packed()`, `dispose()`. |
| `Puppet` | A posable clone of a rigged scene with its `AnimationClip`s, for recording glTF clips: `pose(layers)` resets every node and applies clips sampled at given times, optionally only on nodes whose names match (`only` / `except`), so upper and lower body can come from different clips. |
| `UnitBatch` | One instanced mesh of a model at one level (below). |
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
| `count`, `capacity`, `level` | Instances this frame; current capacity; the level drawn (clamped to the model's). |
| `dispose()` | Frees the batch, its shadow materials and the material it was given. The model is freed separately with `model.dispose()`, after its last batch. |

The batch sets `vertexColors` (and `flatShading` for flat models) on the material, patches it before your `onBeforeCompile` and combines your `customProgramCacheKey` (or your hook's source) with the model's variant. Give each batch its own material: its uniforms hold the model's texture. In your hook, `transformed` is already the unit's position in mesh space after `#include <begin_vertex>`; the vertex shader has `aCustom` and a `varying vec4 vUnitCustom` you can declare in your fragment shader. Shadows use depth and distance materials the batch makes, without frame interpolation or transitions. A three.js shader without the expected chunks throws when it compiles rather than drawing nothing.

### Scene helpers (`@pocketrts/three/scene`)

| Export | Role |
|--------|------|
| `staticBatches`, `StaticInstance` | Group repeated scenery into instanced meshes by shared geometry and material. |
| `outlineMaterial` | Draw an expanded back-face shell around a closed mesh with smooth normals. |
| `portraitCamera` | Frame a subject's bounding sphere in an orthographic portrait view. |
| `EffectPool` | Limit and reuse short-lived scene objects and drive their animation by age. |

### Render quality (`@pocketrts/three/quality`)

| Name | Purpose |
| --- | --- |
| `deviceTier`, `DeviceCapacity` | Select a game-defined quality tier from available device readings. |
| `pixelRatioFor` | Cap the device pixel ratio and apply the current resolution scale. |
| `DynamicRes`, `ResolutionPolicy` | Adjust resolution from measured frame times and reverse reductions that yield too little improvement. |

## three.js versions

Two things depend on three.js internals, verified for 0.170 through 0.187:

- The shader chunks the patch replaces (`#include <common>`, `void main() {`, `#include <beginnormal_vertex>`, `#include <begin_vertex>`, `#include <color_vertex>`). A missing chunk throws.
- Growing a batch: three.js caches an instanced geometry's capacity in the private field `_maxInstanceCount` on its first draw and clamps later draws to it. The batch clears the field when it grows; were the field renamed, instances past the first capacity would silently not draw. The demo's "A grown batch draws every unit" check catches that.

## License

MIT

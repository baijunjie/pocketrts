# Rendering: baked unit animation and batch drawing (@pocketrts/three)

`@pocketrts/three` draws armies of animated units in three.js. Skeletal animation is baked into a bone texture, and every unit of one model at one level of detail is an instance of a single instanced mesh, so thousands of units draw in one call per model and level, each with its own clip, transition, team color, scale and custom values. The batches draw with the game's own materials. It is a public npm package (ES module, TypeScript types included) with `three` as its only peer dependency and no runtime dependencies.

## Requirements and three.js versions

- `three` is a peer dependency: versions 0.170 to 0.187 (`>=0.170.0 <0.188.0`).
- Drawing needs WebGL 2: the bone texture and palette are float textures read with `texelFetch`.
- Two batch behaviours rest on three.js internals, verified for 0.170 through 0.187:
  - The material patch replaces these vertex shader chunks: `#include <common>`, `void main() {`, `#include <beginnormal_vertex>`, `#include <begin_vertex>`, `#include <color_vertex>`. A missing chunk throws (see "Materials").
  - Growing a batch clears the instance limit three.js caches on an instanced geometry when it is first drawn (the private field `_maxInstanceCount`). Were that field renamed, instances past a batch's first capacity would silently not draw.

## What stays in the game

The game provides the models, maps game states to clips and chooses how to measure clip phase (elapsed seconds, distance walked over a stride or a simulation timer). It can cull and pick units directly or delegate both to the Kit described in `docs/product/rendering-scene.md` "Scene lifecycle and picking". The game sets level-of-detail thresholds, applies fog, chooses which objects to outline and supplies effect assets and animation. For outline options and the effect pool, see `docs/product/rendering-scene.md` "Outline shells", "Screen-space outlines" and "Effect lifetime". For health bars, rings, names and unit pictures, see `docs/product/rendering-sprites-and-portraits.md` "Sprite layers" and "Portrait Kit".

## Model space and placement

- A model's front is +X, up is +Y and its feet stand at y = 0. Models are built that way under the baker's `root`, whose space is model space.
- An instance is scaled uniformly by `scale`, turned by `yaw` radians about +Y (positive turns +X toward +Z) and moved to `x`, `y`, `z` in its batch mesh's space; the mesh's own transform applies on top. On a map whose x and y are the ground's x and z, `yaw = atan2(dy, dx)`.

## Baking

`new RigBaker()` merges rigged meshes and rigid parts into one geometry and records clips by posing them frame by frame. `build()` returns a `BakedModel`.

### Parts and bone columns

Every moving node is a **column** of the bone texture, holding one 4×4 matrix per frame.

- `addSkinned(scene, options?)` adds every mesh under `scene`, which must be under `root`:
  - A skinned mesh keeps the two bones with the largest weights per vertex, weights renormalized to sum to 1; a second bone whose weight is 0.02 or less is dropped, leaving the strongest bone alone. A bone takes one column however many meshes use it with the same inverse bind matrix (a skeleton split into one mesh per material).
  - Any other mesh under `scene` (a sword under a hand bone) moves rigidly with its own node, its vertices in that node's local space.
- `addRigid(part, parent, options?)` adds a mesh, or a bare geometry, moving rigidly with `parent` (which must be under `root`). Its vertices are taken in the parent's local space; a mesh's own transform is not applied. Rigid parts on the same node share one column.
- Every bone or node a part moves with must be added before the first clip is recorded.

### Colors and team colors

- A vertex's color is the source geometry's `color` attribute (white without one) times its material's `color`. Textures are not sampled.
- A vertex is **team-colored** when the part option `team(material)` accepts its material, or when its source geometry carries `TEAM_ATTRIBUTE` (`'_team'`) greater than 0.5. Each instance's `tint` multiplies the color of team-colored vertices, so they are modeled in white or grey (the grey sets the shade). All teams share one batch.
- The part option `paint(v)` is called for every vertex after both are taken from the source, and may change `v.color` (linear) and `v.team` in place. It also gets `v.position` in the mesh's own (bind-time) space and `v.bone`: the name of the vertex's strongest bone, or for a rigid part the name of the node it moves with.

### Clips and rows

- `clip(name, seconds, pose, fps = 30)` records `n = max(1, round(seconds × fps))` frame steps plus the end pose: `n + 1` rows, calling `pose(t, phase)` for each with `phase = f / n` and `t = phase × seconds`. It returns the `Clip` (`start` row, step count `n`, `seconds`). Clips take rows in recording order; recording a name again records new rows and the name then plays those.
- `alias(name, from)` gives a recorded clip another name, with no extra rows; the two names are the same clip, also to `ClipTransitions`. An unknown `from` throws.
- `build()` throws when no part was added, when no clip was recorded, or when a part on a node new since the first clip was added.
- The bone texture (`model.bones`) is a float RGBA texture `4 × columns` texels wide with one row per recorded frame, sampled nearest. Its height must stay under the device's maximum texture size; 4096 rows (over two minutes of clips at 30 frames per second) is safe nearly everywhere.

### Levels of detail

- A source vertex may carry `LOD_ATTRIBUTE` (`'_lod'`): the coarsest level that still draws it, 0 meaning full detail only. A triangle is drawn down to the lowest level among its three vertices. When any part carries the attribute, a part without it is drawn at every level.
- Baking sorts triangles coarsest first, so level k draws a prefix of the index; every level shares one vertex buffer and one bone texture. The model has `max(_lod) + 1` levels, or one without the attribute, and the attribute is not kept in the baked geometry.
- `model.lods[k]` is the index count drawn at level k, full detail (`lods[0]`, every index) first.

### Flat models and the packed vertex format

- A model is **flat** when no vertex kept a second bone and every non-degenerate triangle's vertex normals equal its face normal (a source without normals counts as having face normals). A flat model's normals are dropped, its batches set `flatShading` on the material, and vertices sharing a position, color, team flag and bone merge.
- `model.packed()` gives the compact vertex format of a flat model, computed once: 8 bytes a vertex (position quantized to 16 bits per axis over the model's bounding box, plus bone column and palette entry) instead of 60, with colors and team flags kept exactly in a palette texture. It is `null` for a model that is not flat, has more than 256 columns or more than 256 distinct color and team-flag combinations. A packed geometry has no `position` attribute and draws only indexed.

### BakedModel

| Member | Meaning |
|--------|---------|
| `geometry` | The merged, indexed geometry: `position`, `color`, `aBone`, `aWeight`, `aTeam` and, unless flat, `normal`. |
| `bones` | The bone texture. |
| `clips` | Recorded clips and aliases by name. |
| `influences` | 1, or 2 when any vertex kept a second bone. |
| `flat` | See "Flat models and the packed vertex format". |
| `bounds`, `height` | The bounding box of the model posed at the texture's first row (the first recorded clip's first frame), and its top (`bounds.max.y`). |
| `lods`, `levels` | Index count per level, and the number of levels. |
| `packed()` | The packed form, or `null`. |
| `poseRadius(row)` | Bounding radius in model units for a single pose (see "Pose bounds and frustum filtering"). |
| `dispose()` | Clears the pose bounds and frees the bone texture and the packed palette. Call it after disposing every batch drawing the model. |

`sortByLod`, `facetNormals` and `packGeometry` are the steps baking uses, exported for asset tools.

## Recording glTF clips (Puppet)

`new Puppet(source, libraries?)` makes a posable copy of a rigged scene (a loaded glTF's `scene` and `animations`) for recording its clips with `RigBaker`.

- The scene is cloned, skeletons included. `libraries` are more clip lists bound to the clone by node name; when a clip name is already taken, the earlier clip (source first, then libraries in order) is kept.
- Only position, rotation (quaternion) and scale tracks on nodes found by name are used.
- `durations` maps each clip name to its duration in seconds.
- `pose(layers)` resets every node below the clone's root to its rest transform, then applies the layers in order. A `PoseLayer` is a `clip` name sampled at `t` seconds, optionally only on nodes whose name matches `only` and not on nodes whose name matches `except`, so upper and lower body can come from different clips. A time in [0, duration] is sampled as is, so `t` equal to the duration gives the last keyframe; times outside wrap around the duration; a zero-length clip is sampled at 0. An unknown clip throws.
- The clone's root (`scene`) is never reset; placing it is the caller's.
- `node(name)` returns a node of the clone, for attaching rigid parts with `addRigid`; an unknown name throws.

## Playing clips

An instance plays a clip by naming a row of the bone texture, with a fraction: the shader interpolates between that row and the next.

- `clipRow(clip, phase)` is `clip.start + phase × clip.n`, with the phase clamped to [0, 1]: 0 is the first frame, 1 the end pose, and a one-shot clip past its end holds its end pose.
- `loopPhase(clip, seconds)` is the phase in [0, 1) of a looping clip after that many seconds, negative times wrapping too; 0 for a clip of zero (or invalid) duration.

## Clip transitions

`new ClipTransitions(options?)` fades out the old clip's pose when a unit's clip changes, per slot. Slots are small non-negative integers (unit slots, say); storage grows as needed. Options: `capacity` (initial slots, default 64) and `stale` (seconds, default 1).

`update(slot, clip, row, time, blendSeconds, restart = false)` records the clip and row drawn for the slot at `time` (any clock that drives the animation, in seconds) and sets `prevRow` and `weight`, to be passed to the batch as `prevRow` and `blend`:

- A clip is identified by its `start` row, so aliases are the same clip.
- When the clip differs from the slot's previous one, or `restart` is set (an attack started again), a fade starts: `prevRow` freezes at the row last drawn for the slot, and `weight` falls from 1 to 0 over `blendSeconds` along a smoothstep curve (`w² (3 − 2w)` of the linear remaining fraction `w`).
- No fade starts, and `weight` is 0, when the slot has no previous clip (its first update, or after `reset(slot)`), when the slot was not updated for more than `stale` seconds (it was off screen or hidden), or when `blendSeconds` is not positive.
- A clip change in the middle of a fade fades from the pose mostly on screen: the frozen row while `weight` is above 0.5, otherwise the new clip's row.
- `reset(slot)` forgets a slot's history when a new unit takes it; a slot never updated is ignored.

## Batches

### UnitBatch

`new UnitBatch(model, material, options?)` is one instanced mesh of one model at one level of detail. Options:

| Option | Default | Meaning |
|--------|---------|---------|
| `level` | 0 | Level drawn, clamped to the model's levels. |
| `pack` | true | Use the packed vertex format when the model has one. |
| `capacity` | 64 | Initial instance capacity (at least 1). |
| `castShadow`, `receiveShadow` | true | Set on the mesh. |

| Member | Behaviour |
|--------|-----------|
| `mesh` | The mesh to add to a scene. The mesh as a whole is never frustum culled and returns no raycast hits. It is hidden until a frame ends with at least one instance. |
| `begin()` | Starts a frame, forgetting the previous frame's instances. |
| `add(draw)` | Adds one unit and returns its instance index. When the batch is full its capacity doubles, keeping the instances already added; capacity never shrinks. |
| `addIfVisible(draw, frustum?)` | With a frustum, skips a rejected unit and returns `undefined` without consuming an index or growing the batch. A retained unit or a call without a frustum behaves exactly like `add(draw)`. |
| `end()` | Uploads the instances added since `begin()` and draws that many; a batch with none is hidden. |
| `count`, `capacity`, `level` | Instances this frame, current capacity, the level drawn. |
| `dispose()` | See "Disposing". |

`UnitDraw`, shared by `add` and `addIfVisible` (one object can be reused for every call):

| Field | Default | Meaning |
|-------|---------|---------|
| `x`, `y`, `z`, `yaw` | — | Placement (see "Model space and placement"). |
| `row` | — | Bone-texture row, fractional (see "Playing clips"). |
| `prevRow`, `blend` | 0, 0 | The old clip's frozen row and its weight in [0, 1] (see "Clip transitions"). |
| `scale` | 1 | Uniform scale. |
| `tint` | white | Team color, any linear `{ r, g, b }` (a `THREE.Color` works). |
| `custom` | zeros | Four numbers for the game's own shader code; missing entries are 0. |

Shadows draw with depth and distance materials the batch makes: the unit at its row's lower frame, without frame interpolation or transitions.

### Pose bounds and frustum filtering

`model.poseRadius(row)` bounds the unscaled pose about the model origin across all detail levels, including packed vertex quantization. The row is rounded to float32 as in the instance buffer. A fractional row uses the larger radius of the two neighboring frames to cover linear interpolation. The result is `Infinity` for two-bone models, rows outside the recorded range or poses without a usable bound, including non-affine bone transforms.

The model computes frame bounds on demand and shares them across its batches until `model.dispose()`. Keep the baked geometry and bone texture immutable. Disposing one batch leaves the cached bounds available to others.

`unitInFrustum(model, draw, frustum)` performs the same test as `addIfVisible` without submitting an instance. It returns `false` only when the sphere centered at the instance position lies wholly outside a clipping plane, allowing for rounding. The radius scales with the absolute uniform scale and covers any yaw. A touching sphere passes. A center inside the frustum passes without a radius query. A nonzero `blend` or an unavailable bound always passes.

Supply six normalized planes in batch mesh space. Widen the frustum if projection precision is limited, for example with a large ratio of far to near distance. Use `add(draw)` or omit the frustum when custom vertex motion or an expanded outline can exceed the bound, or when another pass needs offscreen instances such as shadow casters. Filtering applies only to submission at the chosen detail level.

### Materials

A batch takes a material the game made (Lambert, Phong, Standard, Physical, Toon, Basic and other built-in mesh materials) with its own parameters, uniforms, `onBeforeCompile` and `customProgramCacheKey`, and takes it over:

- It sets `vertexColors`, and `flatShading` for a flat model.
- Its vertex shader patch runs before the hook the material had when the batch was made, so the game's hook sees the patched code and can patch further. Replacing `onBeforeCompile` after making the batch drops the patch, and replacing `customProgramCacheKey` drops the model's variant from the program cache key.
- In the patched vertex shader, `transformed` is the unit's position in mesh space after `#include <begin_vertex>`, normals are skinned with the unit, and `vColor` is the vertex color multiplied by the tint on team-colored vertices. The instance's `custom` values are the attribute `aCustom` and reach the fragment shader as `varying vec4 vUnitCustom`, which the game's fragment code may declare.
- The patch declares, and the game's code must not redeclare: uniforms `uBones`, `uQScale`, `uQOffset`, `uPalette`; attributes `aInst`, `aAnim`, `aTint`, `aCustom`, `aBone`, `aWeight`, `aTeam`, `aQuant`; the varying `vUnitCustom`; the local `unitM` in `main()`; and functions whose names start with `unit`.
- The program cache key is the game's key, then `|`, then the model's shader variant. The game's key is its `customProgramCacheKey()` when the material overrides it, otherwise the source text of its `onBeforeCompile`.
- A shader without one of the expected chunks throws when it compiles, naming the chunk and the material type, rather than drawing nothing.
- Each batch needs its own material, used for one model only: its uniforms hold the model's textures, and disposing the batch disposes it.

Scenes that need different looks (a battlefield under fog, an offscreen portrait with its own lights) each use their own batch and material; batches share nothing but the model's read-only data, so drawing one never changes another.

`patchUnitMaterial(material, model, packed)` and `UNIT_VERTEX_PARS` are the patch a batch applies and its shader declarations, exported for custom pipelines.

### UnitLodBatches

`new UnitLodBatches(model, material, options?)` makes one `UnitBatch` per level of the model, calling the factory `material(level)` once per level; options are those of `UnitBatch` without `level`.

| Member | Behaviour |
|--------|-----------|
| `group` | Holds every level's mesh; add it to the scene. |
| `batches` | The batches, full detail first. |
| `at(level)` | The batch at the requested level, truncated toward zero and clamped to the model's levels. `NaN` selects full detail. |
| `begin()`, `end()` | Call every batch's. |
| `dispose()` | Removes `group` from its parent and disposes every batch. |

### Disposing

`UnitBatch.dispose()` frees the batch's instance buffers, its shadow materials and the material it was given; calling it again does nothing. It does not remove the mesh from its parent. The model's vertex attributes and index are shared by its batches and counted per attribute: each is freed with the last live batch drawing it, so disposing one batch never frees what another still draws (a packed and an unpacked batch of one model share only the index). The bone texture and palette are freed by `model.dispose()`.

## Choosing a level of detail

- `lodLevel(px, prev, thresholds, hysteresis = 0.12)` returns a unit's level from its height on screen in pixels and its level last frame (truncated toward zero, with `NaN` treated as 0, then clamped to [0, `thresholds.length`]). `thresholds[k]` is the height below which level k gives way to level k + 1, so thresholds decrease. A unit goes coarser while `px < thresholds[level] × (1 − hysteresis)` and finer while `px > thresholds[level − 1] × (1 + hysteresis)`; the result is in [0, `thresholds.length`], and `UnitLodBatches.at` clamps it to the model's levels.
- `screenHeight(camera, viewportPx, x, y, z, height)` is the projected length in pixels, for a viewport `viewportPx` pixels tall, of an upright segment of `height` standing at (x, y, z). It works for perspective and orthographic cameras whose matrices are current, and is 0 for a point at or behind a perspective camera.

## Demo checks

The demo (`apps/three-demo`, served on the homepage at `/demos/three/`) reads rendered pixels back on the GPU it runs on, on load and on demand, and `window.threeDemoChecks()` returns the results for automated runs. The checks: an attack's frames differ, the same row draws identically and a full fade back to the start matches the start (for a rigid model and a two-bone skinned one); two instances keep their own team colors; a batch grown after its first draw (capacity 16 to 2048) draws all 1200 units; coarser levels cover fewer pixels; and the battlefield's frame stays pixel-identical after portraits of its model are drawn by the same renderer and after another batch of its model is drawn and disposed, while the portrait is unaffected by the battlefield's fog. The check that the battlefield and portrait stay apart is skipped when the battlefield has no units.

A lifecycle check runs twice with a static prop and a pickable unit. It checks that an empty unit frame loses the pick, that both objects contribute pixels and that disposal restores the empty image and the baseline geometry and texture counts. While the scene is cleared, `window.threeDemoChecks()` returns an empty array.

Outline checks compare direct and outlined pixels at pixel ratios 1 and 2, with MSAA off and up to four samples respectively. They test seams between distinct IDs, depth occlusion, transparency, CSS width and unaffected pixels. An unsupported renderer reports the probe reason. Rebuilding and disposing the passes must restore the original geometry and texture counts.

Sprite checks compare known pictures and colors with the pixels drawn. They cover the four placement modes, blending and tint against 2D canvas results, the depth rules of the default layers, a custom color function, and an atlas and batch that grow within a frame after the first sprite was written. Portrait checks cover center colors, antialiased edges, the main view's clear color and one drawing per cache key. Both check that disposal restores the geometry and texture counts.

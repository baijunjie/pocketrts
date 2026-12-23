# Static scenery, outlines, portraits and effects

`@pocketrts/three/scene` and its alias `@pocketrts/three/scene/core` use the application's `three` peer. The game owns the scene, assets, renderer, render targets and shared resources.

## Static scenery

`staticBatches(items)` returns a `group` with one instanced mesh per distinct geometry and material pair, compared by object identity. Each `StaticInstance` supplies a positive-scale matrix relative to the group. The transform is copied when read, so the caller may reuse the matrix. Each mesh receives bounds covering its instances. Use separate groups for independently culled regions.

`dispose()` detaches the group and its batch meshes and releases their instance resources. Repeated disposal releases no resources twice. Geometry and materials remain owned by the caller.

## Scene lifecycle and picking

`SceneKit<Id>` from `@pocketrts/three/scene/kit` owns a group of static and animated batches. Attach `group` at the world origin without rotation or scaling. Between frames, `addStatic(items)` returns a group for one culling region. Register each baked model once with `addModel(model, material, options)`. It returns the model's level batches and takes ownership of a fresh material per level.

The required `radius` must cover every pose around the centre halfway up the model. The picking sphere shares that centre. Its `pickRadius` defaults to `radius` and cannot exceed it. Both must be positive and finite. The optional `thresholdsPx` are strictly decreasing positive finite projected heights, defaulting to an empty list for full detail.

1. `begin(camera, viewportPx)` takes a WebGL camera with current matrices and a positive finite viewport height in pixels.
2. `add(id, model, draw, level?)` takes a stable unique unit ID and a positive finite scale (default 1). A bounding sphere outside the frustum returns `undefined`. Otherwise the result is the submitted detail level. Automatic detail uses projected height and the previous visible level for this ID and model, as described in `docs/product/rendering-unit-batches.md` "Choosing a level of detail". An explicit level overrides it.
3. `end()` completes the uploads and forgets absent and culled IDs. `pick(ray)` returns the nearest visible unit ID hit by a normalized world-space ray against the body spheres. It ignores mesh outlines and scenery occlusion. A miss, an unfinished frame or a disposed layer returns `undefined`.

A game that selects its own visible instances and detail levels can write to the batches returned by `addModel` with `batches.at(level).add(draw)` between `begin` and `end`. The Kit still clears, uploads and disposes those batches. Direct writes skip the Kit's sphere test, ID tracking and detail history and cannot be hit by `pick`. Calling the Kit's `add` with an explicit level keeps culling and picking.

Invalid numeric settings above throw `RangeError`. Invalid frame order, registration during a frame, duplicate model registration, an unregistered model, a repeated visible ID in one frame or starting work after disposal throws `Error`. `dispose()` detaches the group, releases its batches and clears picks. Repeated calls do nothing. The caller retains models, static assets, camera, scene and renderer.

## Outline shells

`outlineMaterial(color, width)` creates a back-face `MeshBasicMaterial` without tone mapping for a second draw of a closed, opaque mesh with smooth unit normals. Static instances are supported. Draw the shell with the same transforms and allow for its expansion when culling. Width is in local geometry units, so screen thickness varies with scale and camera distance. A nonpositive or nonfinite width throws `RangeError`. A missing `begin_vertex` shader chunk throws `Error` at compilation.

## Portrait framing

`portraitCamera(bounds, direction, aspect, padding = 1)` returns an unparented orthographic camera looking at the centre of a world-space bounding sphere. The direction points from the centre toward the eye, two radii away. The shorter viewport dimension spans the sphere diameter times padding. Use bounds covering the poses to be shown.

The centre must be finite, radius and viewport width-to-height ratio positive and finite, direction of finite nonzero length and padding finite and at least 1. Invalid inputs throw `RangeError`.

## Effect lifetime

`EffectPool(capacity, create)` keeps at most `capacity` active scene nodes in its `group`. The factory must return a distinct unparented object each time. Use a monotonic clock in milliseconds.

- `update(nowMs, animate)` first detaches and reclaims every node at or beyond its lifetime, then calls `animate(object, age)` for survivors with normalized age in [0, 1). Nodes spawned during animation wait for the next update. Disposal ends the pass. Do not nest updates.
- `spawn(nowMs, durationMs)` attaches a new or reused node and returns it, or returns `undefined` when full. Update before spawning to reclaim expired nodes. Reset all per-use properties on the returned object.
- `dispose(release)` detaches the group and the active nodes, then calls `release` once per active or idle node. The game manages geometry, textures and materials shared between nodes.

Capacity must be a positive safe integer, time finite and lifetime positive and finite. Violations throw `RangeError`.

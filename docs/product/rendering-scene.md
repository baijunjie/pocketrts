# Static scenery, outlines, portraits and effects

`@pocketrts/three/scene` and its alias `@pocketrts/three/scene/core` use the application's `three` peer. The game owns the scene, assets, renderer, application render targets and shared resources.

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

## Screen-space outlines

`ScreenOutline` composites outlines for a full opaque sRGB canvas with standard depth. Use one pass per renderer. The game assigns stable, distinct, nonblack RGB8 IDs to the objects it wants to distinguish. Its materials share the `mode` uniform and keep the same poses and cutouts across passes.

| `mode.value` | Material output |
|---|---|
| 0 | Ordinary scene colour. |
| 1 | Offscreen display colour. Opaque surfaces write alpha 0 where outlined and 1 elsewhere. Translucent surfaces use normal alpha blending. |
| 2 | Raw object ID without lighting or colour conversion. Only outlined meshes have the additional `idLayer`. Black marks the background. |

The composite uses both depths to hide occluded edges and copies scene depth to the canvas. An optional exclusive `foregroundLayer` enabled on the camera draws last in mode 0 against this depth. Layer numbers must be distinct integers from 0 to 31.

### Enabling and drawing

Between frames, `SceneKit.setOutline(renderer, options)` replaces the previous pass and probes support. Omit the options to disable it. Success returns `undefined`. A failed probe leaves outlines disabled and returns the same `OutlineIssue` as `checkOutlineSupport(renderer)`. Its `reason` is `output-color-space` for non-sRGB output, `depth-mode` for logarithmic or reversed depth, `readback` for unavailable or failed readback, or `display-space` when the measured red channel differs from 26 by more than 3. The last issue includes `actual` and `expected`.

After `end()`, call `render(renderer, scene, camera, samples = 4)`. The Kit renders directly when disabled or given another renderer. For standalone use, probe first and call the same method on `new ScreenOutline(options)`. An empty drawing buffer or one larger than the device texture limit also falls back to direct rendering.

- `radiusCssPx` defaults to 1. Include any resolution scaling in the renderer's pixel ratio. The radius is capped at eight drawing-buffer pixels and eight ID texels.
- `idScale` defaults to 2 per axis, capped at 4, the texture limit and `maxIdPixels` (8,388,608 by default). The ID target is single-sampled. Colour MSAA is capped at the device limit, with 0 disabling it.
- `color` defaults to white in display RGB. The outer rim transitions to `rimColor` (default `color`) over increasing luminance thresholds `rimLuma` (default `[0, 1]`). `strength` defaults to 1. Components, thresholds and strength must be in [0, 1].
- Radius and scale must be positive and finite. Pixel budget and sample count must be safe integers, positive for the budget and nonnegative for samples. Invalid parameters throw `RangeError`.

The pass replaces private targets as sizes or samples change. Drawing errors propagate after restoring the render target, face, mip level, automatic clearing settings, camera layers, background and material mode. Repeatable `dispose()` releases private resources. The Kit disposes its own pass. Rendering after disposal or configuring or drawing the Kit during an open frame throws `Error`.

## Portrait framing

To draw and cache the portraits themselves, see `docs/product/rendering-sprites-and-portraits.md` "Portrait drawing" and "Portrait Kit".

`portraitCamera(bounds, direction, aspect, padding = 1)` returns an unparented orthographic camera looking at the centre of a world-space bounding sphere. The direction points from the centre toward the eye, two radii away. The shorter viewport dimension spans the sphere diameter times padding. Use bounds covering the poses to be shown.

The centre must be finite, radius and viewport width-to-height ratio positive and finite, direction of finite nonzero length and padding finite and at least 1. Invalid inputs throw `RangeError`.

## Effect lifetime

`EffectPool(capacity, create)` keeps at most `capacity` active scene nodes in its `group`. The factory must return a distinct unparented object each time. Use a monotonic clock in milliseconds.

- `update(nowMs, animate)` first detaches and reclaims every node at or beyond its lifetime, then calls `animate(object, age)` for survivors with normalized age in [0, 1). Nodes spawned during animation wait for the next update. Disposal ends the pass. Do not nest updates.
- `spawn(nowMs, durationMs)` attaches a new or reused node and returns it, or returns `undefined` when full. Update before spawning to reclaim expired nodes. Reset all per-use properties on the returned object.
- `dispose(release)` detaches the group and the active nodes, then calls `release` once per active or idle node. The game manages geometry, textures and materials shared between nodes.

Capacity must be a positive safe integer, time finite and lifetime positive and finite. Violations throw `RangeError`.

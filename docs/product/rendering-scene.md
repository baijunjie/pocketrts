# Static scenery, outlines, portraits and effects

`@pocketrts/three/scene` uses the application's `three` peer. The game owns the scene, assets, renderer, render targets and shared resources.

## Static scenery

`staticBatches(items)` returns a `group` with one instanced mesh per distinct geometry and material pair, compared by object identity. Each `StaticInstance` supplies a positive-scale matrix relative to the group. The transform is copied when read, so the caller may reuse the matrix. Each mesh receives bounds covering its instances. Use separate groups for independently culled regions.

`dispose()` detaches the group and its batch meshes and releases their instance resources. Repeated disposal releases no resources twice. Geometry and materials remain owned by the caller.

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

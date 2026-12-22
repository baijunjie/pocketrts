# Shared vision and last sightings

`@pocketrts/grid` separates the simulation's current detections from a local observer's memory. Assign allies sharing vision to the same side. Use stable entity keys that distinguish successive occupants of a reused slot.

## Simulation visibility

`SideVision(w, h, sides)` requires positive safe integers. Its `visible` rasters and `detected` sets use sides 1 through `sides`. A visibility update has three steps.

1. `clear()` clears both layers for every side.
2. `reveal(side, x, y, radius)` adds a clipped disc to that side. The centre must be an in-bounds cell and the radius an integer from 0 through 65535. Zero reveals only the centre. Positive radii follow `docs/product/algorithms-grid.md` "Field of view".
3. `detect(key, cell, test?)` sets or clears membership for every side. It defaults to visibility of the indexed cell. A supplied `test(side, visible)` decides independently, allowing the game to apply concealment or extra detection.

Invalid dimensions, sides, cells or radii throw `RangeError`.

## Local observation

`LastSeen(w, h, sides, copy)` needs a copy function that detaches each sighting from live state. `update(vision, version, read)` records all sides, regardless of the view. Change the finite version whenever visibility, detection or observed data changes. The same version returns `false` without reading entities. A new version returns `true` on success. Invalid version or mismatched side data throws `RangeError`. A failing read or copy leaves both fog and sightings unchanged for retry.

- Only detected keys reach `read(key, side)`. Return the information that side may retain, or `undefined` to remove a witnessed loss. Losing detection keeps the previous copy and version with `current: false`. Hidden changes and removals leave that copy intact. Seeing the key again replaces it.
- `fog.watch(side)` chooses the history for `get(key)`, which returns `{ value, version, current }` or `undefined`. The initial whole-map view, side 0, has no sightings. The game authorizes view changes and supplies live data for this view.
- `reset()` clears every side's sightings and exploration while retaining the selected side. Area visibility and exploration follow `docs/product/algorithms-grid.md` "Fog of war".

# Minimap coordinates, overlays and input

`@pocketrts/input/minimap` supplies points, masks and actions. The game draws the panel and decides which data the viewer may see and what orders mean.

## Coordinates

`Minimap(worldWidth, worldHeight, width, height, radians = 0)` maps the world centre to the panel centre. Both coordinate systems start at the top left. Rotation is clockwise in radians and panel coordinates are local pixels. Dimensions must be positive and finite and rotation finite, otherwise construction throws `RangeError`.

`scale` is the shorter panel dimension divided by the world diagonal, keeping all corners inside at every rotation. `project(point)` maps to panel pixels. `toWorld(px, py)` inverts the transform and clamps to the inclusive world bounds. `path(points)` projects points in order, including camera ground corners or route vertices.

## Overlays

- `markers(items)` projects each `at` while preserving order, `data` and `layer` (`entity`, `selection`, `group` or `order`). The caller supplies only known positions.
- `fogLayer(visible, explored, out?)` writes a row-major byte mask with 2 for visible, 1 for previously explored and 0 for unseen. Visibility takes priority. All lengths must match or it throws `RangeError`.
- `CombatPings(durationMs, spacingPx)` requires a finite positive lifetime and finite nonnegative spacing or throws `RangeError`. Call `update(map, nowMs, side, hits, visible)` with monotonic time even when no hits occur. Hits are world points. Only visible hits are accepted, in order, skipping any within or exactly at the spacing from a shown ping. The result contains projected positions, side and start time. Pings are shown only to their side while visible, may reappear before expiry and expire at age `durationMs`.

## Actions

`minimapGestures(map, tap, emit, options?)` returns a gesture recognizer for panel-local input. A tap emits the chosen `locate` or `order` action. A drag emits only `locate`. Events include a clamped world point from the current map. Cancel active gestures on layout or mode changes. Gesture thresholds and cancellation follow `docs/product/input-gestures.md` "Gesture recognizer".

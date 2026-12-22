# Minimap coordinates, overlays and input

`@pocketrts/input/minimap` and `@pocketrts/input/minimap/core` supply the same points, masks and actions for a panel drawn by the game. `@pocketrts/input/minimap/kit` mounts a Canvas panel and handles pointer input. In both cases the game decides which data the viewer may see and what orders mean.

## Coordinates

`Minimap(worldWidth, worldHeight, width, height, radians = 0)` maps the world centre to the panel centre. Both coordinate systems start at the top left. Rotation is clockwise in radians and panel coordinates are local pixels. Dimensions must be positive and finite and rotation finite, otherwise construction throws `RangeError`.

`scale` is the shorter panel dimension divided by the world diagonal, keeping all corners inside at every rotation. `project(point)` maps to panel pixels. `toWorld(px, py)` inverts the transform and clamps to the inclusive world bounds. `path(points)` projects points in order, including camera ground corners or route vertices.

## Overlays

- `markers(items)` projects each `at` while preserving order, `data` and `layer` (`entity`, `selection`, `group` or `order`). The caller supplies only known positions.
- `fogLayer(visible, explored, out?)` writes a row-major byte mask with 2 for visible, 1 for previously explored and 0 for unseen. Visibility takes priority. All lengths must match or it throws `RangeError`.
- `CombatPings(durationMs, spacingPx)` requires a finite positive lifetime and finite nonnegative spacing or throws `RangeError`. Call `update(map, nowMs, side, hits, visible)` with monotonic time even when no hits occur. Hits are world points. Only visible hits are accepted, in order, skipping any within or exactly at the spacing from a shown ping. The result contains projected positions, side and start time. Pings are shown only to their side while visible, may reappear before expiry and expire at age `durationMs`.

## Actions

`minimapGestures(map, tap, emit, options?)` returns a gesture recognizer for panel-local input. A tap emits the chosen `locate` or `order` action. A drag emits only `locate`. Events include a clamped world point from the current map. Cancel active gestures on layout or mode changes. Gesture thresholds and cancellation follow `docs/product/input-gestures.md` "Gesture recognizer".

## Mounted Canvas panel

`mountMinimap(canvas, options)` takes `worldWidth`, `worldHeight` and an `action(kind, world, event)` callback. A canvas without a 2D context causes an `Error`. Size both dimensions with CSS. Call `update(frame)` with monotonic `nowMs` and an `observer` id on every presentation frame, including frames without hits.

The panel uses the canvas's CSS content dimensions, excluding border and padding, and the window's device pixel ratio, overridable with a finite positive `pixelRatio`. It skips drawing at zero size. `projection` exposes the current `Minimap`. Pointer coordinates account for the displayed rectangle's scale, border and padding offsets and the map's clockwise `radians` (default zero). Points outside the rotated world clamp to its edges.

The panel clips all layers to the world and draws them in this order.

1. `terrain` takes an `ImageData` stretched to the world. Pass the same object to reuse the cached image and replace it when the terrain changes.
2. `fog` takes positive integer `columns` and `rows`, with one `visible` and one `explored` value per cell. Unseen terrain is black and explored terrain is shaded. With fog enabled, markers and hits outside the world bounds count as unseen. Omitting fog treats the entire world as visible.
3. `markers` use world positions and a colour, with a default radius of two panel pixels. Only markers flagged `remembered` can appear in explored but currently hidden cells. No marker appears in an unseen cell.
4. `routes` draw coloured polylines with optional dashes and offset.
5. `hits` produce visible combat pings. By default, hits at or within 20 panel pixels (`spacingPx`) merge without restarting the timer and a ping expires at 3,000 ms (`durationMs`). Changing `observer` clears all pings.
6. `camera` closes the supplied world corners into a white outline.

An optional `layers` painter for each stage (`terrain`, `fog`, `markers`, `routes`, `pings`, `camera`) runs immediately after that stage, even without built-in content. It receives a 2D context in panel pixels and the current projection. Supply only information available to the observer, including last-known positions for remembered markers. Routes and custom drawing have no automatic visibility filter. Invalid fog dimensions, lengths or pixel ratio throw `RangeError`.

## Mounted pointer controls

The panel disables native touch gestures and the context menu on the canvas. It captures one accepted pointer. A short left click locates the camera. A right click or a short touch issues one order. Holding the primary button or touch for `holdMs` (default 500) starts a pan, emitting only `locate` on hold, movement and release. Moving more than `slopPx` (default 10 screen CSS pixels) before the hold cancels the press. Both values must be finite and nonnegative or mounting throws `RangeError`.

`accept(event)` can veto a press before capture. `enabled()` can block input and is checked again on hold, movement and release. Call `cancel()` when changing modes. Pointer cancellation, loss of capture, window blur, a hidden document or a change of observer, content size or `layout` also cancels an active press. Interruption calls the optional `cancelled()` without issuing an order.

`dispose()` cancels input, removes listeners, restores the previous touch action, clears the canvas and releases cached layers. Repeated disposal and subsequent updates have no effect.

# Minimap coordinates, overlays and input

`@pocketrts/input/minimap` and `@pocketrts/input/minimap/core` supply the same points, masks and actions for a panel drawn by the game. `@pocketrts/input/minimap/kit` mounts a Canvas panel and handles pointer input. In both cases the game decides which data the viewer may see and what orders mean.

## Coordinates

`Minimap(worldWidth, worldHeight, width, height, radians = 0)` maps the world centre to the panel centre. Both coordinate systems start at the top left. Rotation is clockwise in radians and panel coordinates are local pixels. Dimensions must be positive and finite and rotation finite, otherwise construction throws `RangeError`.

`scale` is the shorter panel dimension divided by the world diagonal, keeping all corners inside at every rotation. `project(point)` maps to panel pixels. `toWorld(px, py)` inverts the transform and clamps to the inclusive world bounds. `path(points)` projects points in order, including camera ground corners or route vertices.

## Overlays

- `markers(items)` projects each `at` while preserving order, `data` and `layer` (`entity`, `selection`, `group` or `order`). The caller supplies only known positions.
- `fogLayer(visible, explored, out?)` writes a row-major byte mask with 2 for visible, 1 for previously explored and 0 for unseen. Visibility takes priority. All lengths must match or it throws `RangeError`.
- `CombatPings(durationMs, spacingPx)` requires a finite positive lifetime and finite nonnegative spacing or throws `RangeError`. Call `update(map, nowMs, side, hits, visible)` with monotonic time even when no hits occur. Hits are world points. Visible hits are accepted in order, skipping any within or exactly at the spacing from a shown ping. Each ping keeps its position at impact. The result contains projected positions, side and start time. Pings are shown only to their side while visible, may reappear before expiry and expire at age `durationMs`.

## Actions

`minimapGestures(map, tap, emit, options?)` returns a gesture recognizer for panel-local input. A tap emits the chosen `locate` or `order` action. A drag emits only `locate`. Events include a clamped world point from the current map. Cancel active gestures on layout or mode changes. Gesture thresholds and cancellation follow `docs/product/input-gestures.md` "Gesture recognizer".

## Mounted Canvas panel

`mountMinimap(canvas, options)` takes `worldWidth`, `worldHeight` and an `action(kind, world, event)` callback. A canvas without a 2D context causes an `Error`. Size both dimensions with CSS. Call `update(frame)` with monotonic `nowMs` and an `observer` id on every presentation frame, including frames without hits.

The panel uses the canvas's CSS content dimensions, excluding border and padding, and the window's device pixel ratio, overridable with a finite positive `pixelRatio`. It skips drawing at zero size. `projection` exposes the current `Minimap`. `clientToWorld(clientX, clientY)` uses the same conversion as pointer actions, accounting for axis-aligned CSS scaling, border, padding and clockwise `radians` (default zero). It returns `null` without a measurable box or after disposal. `localToWorld(x, y)` takes content pixels. Both follow the last painted projection when CSS stretches the image before the next update and clamp to world edges. Local conversion retains the last projection while collapsed.

Changing the observer on an update or notification cancels input, clears alerts and invalidates both cached layers, even at zero size. Set `initialObserver` to preserve a press before the first paint for that observer. Changes to layout or size still cancel the press.

The panel clips the following stages to the world and draws them in order.

1. `terrain` stretches an `ImageData` to the world. Replace it or change `terrainRevision` to upload edited pixels.
2. `fog` takes positive integer `columns` and `rows`, with one `visible` and one `explored` value per cell. By default the panel reads the arrays each frame and uploads only changed masks. An unchanged `fog.revision` with the same dimensions and observer skips the scan, even for replacement arrays. Advance the revision whenever visibility or exploration changes. Omitting fog gives full visibility.
3. `markers` use world positions and a colour, with a default radius of two panel pixels. Only markers flagged `remembered` can appear in explored but currently hidden cells. Unseen cells and positions outside the fog grid hide all markers.
4. `routes` draw coloured polylines with optional dashes and offset.
5. `pings` draw independent signals, newest first, then combat hits.
6. `camera` closes the supplied corners with a white one-pixel outline and miter joins by default. `cameraStyle` controls colour, width, outline and join.

`terrainSampling` and `fogSampling` each default to `nearest`. With `smooth`, neighbouring pixels blend at edges. The `unseen` and `explored` colours take four RGBA bytes each, defaulting to black with alpha 255 and 112 respectively. Marker and ping visibility uses cell values regardless of sampling or colour. Invalid colours, fog dimensions, array lengths or pixel ratio throw `RangeError`.

An optional `layers` painter for each stage runs immediately after it, even without built-in content. It receives a 2D context in panel pixels and the current projection. `worldLayer(draw)` moves the origin to the world corner and rotates the axes. Multiply world positions by the scale passed to `draw(ctx, scale)` to retain panel-pixel stroke widths. A final `layers.panel` painter runs outside the world clip. Supply only observer-safe content, including last-known positions for remembered markers. Routes and custom drawing have no automatic visibility filter.

### Mounted alerts

Submit each event once, in `update(frame)` or between paints with `notify({ observer, nowMs, hits, signals }, visible)`. Use the same monotonic clock for both. The notification callback tests visibility at impact. Frames use the fog grid by default, treating out-of-world points as unseen when fog is present. `frame.pingVisible(at)` replaces that test for alerts.

- `hits` use the combat ping rules above. Hidden hits are discarded at admission. Hits within or exactly at `spacingPx` (default 20 panel pixels) of a shown hit merge without extending its lifetime.
- Each signal supplies a world point `at` and optional `color`. Signals can overlap and are retained even when initially hidden. Submit only signals known to the observer.
- Both kinds draw only while visible and expire at `durationMs` (default 3,000). `hitStyle` and `signalStyle` default to red (`#ff493b`) and white rings. Each expands from 4 to 18 panel pixels and fades once. Set `radiusPx` and `pulses` to change the endpoints and cycle count. A custom `draw(ctx, ping, map)` replaces the ring and receives projected `at`, `color`, `startMs`, lifetime `progress` and pulse `phase`, both fractions in [0, 1).

Stroke widths default to one panel pixel with no outline. An optional outline draws first. Widths and pulse counts must be positive and finite, radii finite and nonnegative. Invalid values throw `RangeError`.

## Mounted pointer controls

The panel disables native touch gestures and the context menu on the canvas. It captures one accepted pointer. A short left click locates the camera. A right click or a short touch issues one order. Holding the primary button or touch for `holdMs` (default 500) starts a pan, emitting only `locate` on hold, movement and release. Moving more than `slopPx` (default 10 screen CSS pixels) before the hold cancels the press. Both values must be finite and nonnegative or mounting throws `RangeError`.

`accept(event)` can veto a press before capture. `enabled()` can block input and is checked again on hold, movement and release. Call `cancel()` when changing modes. Pointer cancellation, loss of capture, window blur, a hidden document or a change of observer, content size or `layout` also cancels an active press. Interruption calls the optional `cancelled()` without issuing an order.

`dispose()` cancels input, removes listeners, restores the previous touch action, clears the canvas and releases cached layers and alerts. Repeated disposal, subsequent notifications and updates have no effect.

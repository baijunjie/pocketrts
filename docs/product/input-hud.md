# Touch HUD layout and buttons

`@pocketrts/input/hud` takes coordinates and pointer events as data. The game chooses the controls, draws them, routes events and interprets actions.

## Safe area and scale

`HudLayout(screen, minimum, insets = {}, maxScale = 1)` takes the screen size and safe insets in CSS pixels and the minimum layout size in logical units. Missing insets default to zero. The scale is the smallest of `maxScale`, available width divided by minimum width, and available height divided by minimum height. The layout's `width` and `height` give the entire usable area in logical units.

`local(point)` converts from screen to logical coordinates with the origin at the safe area's top left. `toScreen(point)` inverts it. Neither conversion clips the point. Insets must be finite and nonnegative. The remaining dimensions, minimum dimensions and maximum scale must be finite and positive. Violations throw `RangeError`.

## Pointer capture

`HudButtons(holdMs?)` handles independent pointer ids in logical coordinates and monotonic milliseconds. Omit the threshold for taps only. A negative threshold or `NaN` throws `RangeError`.

- `down(pointer, at, nowMs, buttons)` discards any stale press for that pointer, then captures the last button containing the point. Left and top edges are included, right and bottom excluded. It returns whether it captured the pointer. A disabled button captures without activating.
- Use `captured(pointer)` to keep captured ids out of battlefield gestures through release or cancellation. `move(pointer, at)` outside the button cancels activation permanently for that press, even if it moves back inside. Capture continues.
- `update(nowMs)` reports holds that reached the threshold, once per eligible press. Poll even without movement. `up(pointer, at, nowMs)` releases the pointer and returns a tap or, if already due, a hold. An already reported hold, release outside, disabled button, cancelled press or unknown pointer yields `undefined`. Each action includes `id`, `pointer` and `kind`.
- `cancel(pointer)` forgets one press. `cancel()` forgets all presses. Cancel on focus loss, layout changes or control replacement.

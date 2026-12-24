# HUD layout, buttons and DOM controls

`@pocketrts/input/hud` and `@pocketrts/input/hud/core` expose the same DOM-free layout, button and placement operations. The game supplies controls, content and action meanings. The optional Kit handles browser interactions and scales DOM HUDs.

## Safe area and scale

`HudLayout(screen, minimum, insets = {}, maxScale = 1)` takes the screen size and safe insets in CSS pixels and the minimum layout size in logical units. Missing insets default to zero. The scale is the smallest of `maxScale`, available width divided by minimum width, and available height divided by minimum height. The layout's `width` and `height` give the entire usable area in logical units.

`local(point)` converts from screen to logical coordinates with the origin at the safe area's top left. `toScreen(point)` inverts it. Neither conversion clips the point. Insets must be finite and nonnegative. The remaining dimensions, minimum dimensions and maximum scale must be finite and positive. Violations throw `RangeError`.

## Scaling a DOM HUD

`mountHudScaling(root, { minimum, maxScale?, changed? })` from `@pocketrts/input/hud/kit` lays a full-viewport root out at the logical size its layout needs and scales it onto the viewport. It follows viewport changes by itself.

- `minimum(viewport)` receives the viewport in unscaled CSS pixels on every update and returns the smallest logical size the current layout fits in, or null for no scaling. The scale and logical size follow `HudLayout` without insets (see "Safe area and scale"). `maxScale` defaults to 1, which never enlarges.
- The viewport is the box of a full-size fixed element, not `window.innerHeight`. While either side measures zero, `minimum` is not called and the root is left unscaled, as for null.
- `layout` is the current `HudLayout`, or null without scaling. A layout that fits has scale 1 and leaves the root's styles alone.
- `changed(layout)` runs after the scale or logical size changed, with the styles in place. It also runs once for the first measurement, before `mountHudScaling` returns.
- Call `refresh()` when the game itself changes the layout or its minimum size.

While the scale differs from 1, the controller manages the root's inline position, size limits, box sizing and transform. It also sets `--hud-width` and `--hud-height` (logical size in `px`) and `--hud-scale` (a plain number). The variables exist only during that time, so give each `var()` a fallback. When scaling ends, the root's previous inline values return. `dispose()` restores them as well, removes the measuring element and stops following the viewport. It can be repeated.

Viewport units, media queries and safe-area insets keep describing the real screen. Inside the root, use the variables in place of viewport units and divide lengths that must keep their size on screen by `--hud-scale`.

A root without a parent element throws `Error`. A `maxScale` or minimum size that is not positive and finite throws `RangeError`. A failed mount leaves nothing behind.

## Element coordinates

`elementFrame(element)`, also in the Kit, measures an element once and converts between client coordinates and its own CSS pixels, counted from the top left of its border box. `toLocal(client)` and `toScreen(local)` are inverses. `scaleX` and `scaleY` give the screen pixels per CSS pixel, 1 when nothing scales the element. An element without a size takes the scale of its ancestors.

It accounts for scaling and translation by the element or any ancestor, but not for rotation. Measure again after layout changes.

## Pointer capture

`HudButtons(holdMs?)` handles independent pointer ids in logical coordinates and monotonic milliseconds. Omit the threshold for taps only. A negative threshold or `NaN` throws `RangeError`.

- `down(pointer, at, nowMs, buttons)` discards any stale press for that pointer, then captures the last button containing the point. Left and top edges are included, right and bottom excluded. It returns whether it captured the pointer. A disabled button captures without activating.
- Use `captured(pointer)` to keep captured ids out of battlefield gestures through release or cancellation. `move(pointer, at)` outside the button cancels activation permanently for that press, even if it moves back inside. Capture continues.
- `update(nowMs)` reports holds that reached the threshold, once per eligible press. Poll even without movement. `up(pointer, at, nowMs)` releases the pointer and returns a tap or, if already due, a hold. An already reported hold, release outside, disabled button, cancelled press or unknown pointer yields `undefined`. Each action includes `id`, `pointer` and `kind`.
- `cancel(pointer)` forgets one press. `cancel()` forgets all presses. Cancel on focus loss, layout changes or control replacement.

## Floating labels

`placeTooltip(anchor, label, bounds, gap = 8)` takes a point with optional width and height, a label size and a bounding size in the same local units. It prefers the right side and falls back to the left. It prefers below and flips above when the label does not fit below and there is more space above. The result gives clamped `x` and `y` and the `availableHeight` on the chosen side.

## Action menu placement

`placeActionMenu(anchor, menu, bounds, options?)` takes an anchor rectangle, a menu size and a bounding rectangle in the same units. It centres the menu horizontally and clamps its position to the bounds. The default `side` of `auto` prefers above unless the menu cannot fit there and more space is available below. Choose `above` or `below` to fix the side.

The result gives `x`, `y` and a nullable `maxHeight`. By default `limitHeight` is true and a menu too tall for its side gets a height cap. A minimum height can make it overlap the anchor, up to the height of the bounds. With no cap, `maxHeight` is null. `gapPx` (8) and `minHeightPx` (0) must be finite and nonnegative or placement throws `RangeError`.

## DOM controls

`@pocketrts/input/hud/kit` offers four independent controllers for interactions. Each has a repeatable `dispose()` that ends its interactions and removes its listeners and scheduled work. Pointer positions and travel thresholds use viewport client CSS pixels. The same controls accept the virtual mouse described in `docs/product/input-pointer-lock.md` "Virtual mouse events".

### Tooltips

`mountTooltips(root, options?)` delegates to controls with nonempty `data-tooltip` inside a positioned root. This includes disabled buttons, even when their parent receives the pointer. Style the returned `element` before use. It has role `tooltip`. While shown, its ID is added to the source's `aria-describedby`. Hiding, switching sources and disposal remove the association while preserving unrelated IDs.

| Mode | When it appears |
|---|---|
| `hover` | After `hoverMs` (400 ms) over a control with no mouse buttons down. Changing targets restarts the delay. |
| `focus` | Immediately on keyboard focus matching `:focus-visible`. Losing focus dismisses it. |
| `hold` | After `holdMs` (500 ms) on a primary touch or pen press. Moving farther than `tapSlopPx` (8 px) before the threshold cancels it. |

A successful hold can stay visible after release. The Kit prevents the held release's default action and suppresses a matching pointer click within the travel limit for less than 800 ms. Use `blocked(source)` when another interaction, such as a card drag, owns the source and its release. Escape, Tab, an outside wheel or resize hides the tip. Focus loss at the window, hiding the document, fullscreen changes and pointer lock changes reset tooltip input. `hide()` also cancels a pending tip.

Scrolling a new control under a stationary pointer leaves a keyboard focus tip in place. Visible tips refresh every `refreshMs` (150 ms) and on `refresh()`. Identity defaults to the source element. A stable `key(source)` lets a replacement at the same point retain a hover or hold. A held source can move while it remains visible and unobscured. Focus tips require the focused element itself. Cancelling a held pointer or losing capture before release dismisses its tip.

Text defaults to the attribute value. `render(box, source, mode)` may supply custom content and return an optional `anchor` or a `host` sharing the root's origin. Placement accounts for CSS scaling, root scrolling and the visible viewport. Hover uses the pointer by default and focus and hold use the control. `gapPx` (8) and optional `maxWidthPx` use unscaled root units. Overflowing tips accept scrolling and can take a `scrollableClass`. Disposal removes the box.

### Dynamic action menus

`mountActionMenu(root, panel, options)` binds a labelled group of native buttons. Supply a positioned root and an absolutely positioned, vertically scrollable panel at its top left. `open(anchor, focus = false)` replaces the previous menu. It returns false while held, after disposal or if the menu closes during opening. Request focus to select the first enabled button or focus the panel if none is enabled. `visible` and `held` report the current interaction.

`render(anchor)` updates the panel and returns its ordered `{ key, button, value }` items. Give each button a unique stable string or number key and supply a fresh value when the action changes. Values are held by reference. Return an empty list for status text alone or `null` to close. `refresh()` preserves scroll and follows focus by key, moving focus to the panel if needed. A held pointer freezes content and placement. A held key freezes content. After the last cancellation, pending content updates run once.

`invalidate()` closes immediately unless a confirmation is pending. Only confirmations already in progress can still succeed, with `stale` set to true. The first valid confirmation closes the menu, drops competing presses and calls `activate(value, stale)` once. The game decides whether to honour the snapshot. `closed()` runs on every close, including before activation, on replacement and on disposal. Explicit `close()` cancels pending confirmations.

- One pointer and one key can be held together. A primary-button press must end over the same enabled item. Leaving the panel cancels that press even on re-entry. A changed button combination, pointer cancellation or lost capture also cancels it. The subsequent pointer click cannot activate twice.
- Enter uses native activation and Space confirms on release. Repeats are ignored. An obscured item first scrolls into view. The panel accepts zero-detail clicks from assistive controls. Tab cancels the held key. Escape closes and returns focus to a connected trigger. Other closes restore focus when it was inside the panel.
- Window blur, a hidden document or a pointer-lock change cancels held input. Outside presses dismiss by default and are ignored while held. The `outside(event)` option can return `ignore`, `dismiss` or `consume`. The last also blocks the press. Forward intercepted presses through the controller's `outside(event)`.
- `layout(anchor)` receives the trigger rectangle in unscaled logical pixels from the root's border box. It may override the rectangle, placement options, `insets` (8 per side) and `maxWidthPx`. Placement accounts for the visible viewport and root scaling. Up and down arrows scroll a height-limited panel by `scrollStepPx` (40). `focusPaddingPx` defaults to 3. Disposal restores the original hidden state, tab index and managed inline styles.

### Card gestures

`mountCards(root, { resolve, intent, ...options })` handles one pointer at a time. `resolve(event)` returns null to decline or a card with an `element` inside the root and a game-defined `value`. Disabled cards cannot start a gesture. A secondary mouse press reports `secondary` immediately without capture. The root captures an accepted primary press and suppresses native touch gestures and context menus. Handle keyboard activation separately through button clicks with zero detail.

Each intent includes the resolved `card`, `pointer` ID and client point `at`. Optional `pressedClass` marks a card while a tap is still possible. Enable gestures per card.

- An ordinary release reports `tap`. With `doubleTap`, the first tap is immediate. A second tap on the same element with the same pointer type reports `double-tap` if the second press starts within `doubleMs` (300 ms) of the first release. Finger IDs may differ. An intervening outside press, key or cancellation clears the pair.
- With `hold`, staying eligible for `holdMs` (500 ms) reports `hold` once and rules out a tap. A held draggable card can still start a drag.
- With `drag`, moving at least `dragPx` (8 px) starts a drag, taking precedence over scrolling. A `drag-start` is followed by `preview` updates. Call `refresh()` when the scene moves beneath a stationary pointer. A release that first crosses the threshold without a drag move cancels the tap.
- Without drag, movement beyond `tapSlopPx` (8 px) before a hold abandons the tap and pans the supplied `scroll` controller if present. Returning to the start does not restore the tap.

`project(at, card)` maps a preview or release to a drop value. The default is the client point. A null result or distance below `dropPx` (default `dragPx`) gives a null preview destination and prevents a drop. Release samples the destination again. Every captured exit emits `end` for clearing visuals before any `drop`, `tap` or `double-tap`. The game draws previews and commits valid destinations.

`active` and `dragging` report gesture state. `cancel()`, Escape, another mouse button during movement, loss of capture or window focus, pointer cancellation, document hiding, pointer lock changes and disposal abort the gesture. Removing, replacing or disabling the pressed card also cancels it. Disposal restores the root's previous inline touch action.

### Horizontal scrolling

`mountHorizontalScroll(element, options?)` consumes nonzero wheel movement while the row overflows, including at either edge. It prevents default scrolling and stops propagation to enclosing camera controls. Ctrl-wheel, previously prevented wheels and wheels on rows without overflow pass through. The larger absolute delta wins, with ties going to the vertical axis. A line is `linePx` (33 px) and a page is the visible row width. With `rtl: true`, offsets run from zero toward negative values and vertical wheel motion is reversed.

`left` exposes the current scroll offset. `pan(from, deltaX)` converts a drag from its initial offset using the row's CSS scale. `moved(left, previous)` reports changes from wheel or pan. `edges({ overflow, atStart, atEnd })` reports initial state and changes, with `tolerancePx` (1 px) at either end. Use `refresh()` to recheck after layout changes.

All numeric Kit options must be finite and nonnegative. `maxScale`, `refreshMs`, `maxWidthPx`, `scrollStepPx` and `linePx` must be positive when supplied. Invalid values throw `RangeError`.

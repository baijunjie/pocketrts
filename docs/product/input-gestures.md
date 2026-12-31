# Input: gesture recognition (@pocketrts/input)

`@pocketrts/input` is an ES module with TypeScript types and no runtime dependencies. Its main entry recognizes taps, drags and two-pointer pinches and handles layouts, pointer routing, input kind and camera control without DOM access. See `docs/product/input-camera.md` "Camera controller" and "Browser adapter" for the camera and its optional wiring at `@pocketrts/input/browser`.

Separate entry points handle minimaps, on-screen camera controls, HUD controls, mouse lock and guards against browser page behaviour. See `docs/product/input-minimap.md` "Actions", `docs/product/input-controls.md` "Presses", `docs/product/input-hud.md` "Scaling a DOM HUD", "Pointer capture" and "DOM controls", `docs/product/input-pointer-lock.md` "Requesting and releasing the lock", and `docs/product/input-page-guards.md` "Page zoom", "Back navigation" and "Edge swipes".

## What stays in the game

- When using the recognizer directly, the game forwards pointer events to it — `down`, `move` and `up` with the pointer's id and position, and `cancel` when the system takes the pointers away — and decides which pointers reach it (touches only, or the mouse's primary button too); `usesGestures` gives a default (see "Layouts and pointer routing").
- Coordinates are whatever the game passes (canvas pixels, usually); the recognizer never converts them, and every callback reports positions in the same coordinates. `tapSlop` and `minPinchSpan` are in those units too. When the pinches go to a `CameraController`, they must be the camera rig's screen coordinates (see `docs/product/input-camera.md`, "Camera rig").
- What a gesture means stays in the game: projecting a position onto the world, which units a box selects, whether a tap on the ground moves or attack-moves, and dragged cards. A pinch can be passed straight to a `CameraController` (see `docs/product/input-camera.md`, "Finger pinches").
- The game decides what counts as a touch-first device, chooses the layout setting and places and draws the controls. The package resolves the layout, binds a joystick, slider and buttons to the game's elements (see `docs/product/input-controls.md` "Presses") and fits controls to the safe area (see `docs/product/input-hud.md` "Safe area and scale").

## Battlefield selection and orders

`BattlefieldInput` from `@pocketrts/input/battlefield/core` accepts `down(id, at, press?)`, `move(id, at)`, `up(id, at, extend?)`, `hold(id)` and `cancel()`. Positions are screen points. The required `intent` callback receives committed actions. The game keeps the selected set, performs hit tests and issues orders. The gesture defaults below apply. A negative or nonfinite `tapSlop` or a nonpositive or nonfinite `minPinchSpan` throws `RangeError`.

| Press mode | Default result |
|---|---|
| `select` (default) | A tap reports `tap` with `at`. Dragging previews a box and releasing commits `box` with `from` and `to` in drag order. Both carry `extend`, false by default. |
| `touch` | A tap selects normally. A drag pans. Calling `hold(id)` before dragging arms a box with coincident corners. Releasing without dragging then emits nothing. |
| `pan` | A drag pans. A tap emits nothing. |
| `order` | A tap reports `order` with `at`. Dragging cancels the order. |

A `BattlefieldPress` can change the behaviour of one press.

- `tapSlop` replaces the configured distance for this press. A tap uses the release point by default. With `tapAt: 'press'` it uses the starting point. Passing `extend` to `up` overrides the press's modifier for a committed selection.
- An explicit `drag` replaces the mode's drag and disables hold. Choose `'box'` for selection without a hold, `'pan'` for camera grabs or `'none'` to discard movement beyond the tap threshold. The mode still determines what a tap does.
- The press's optional `preview(box)` receives selection boxes. A custom `drag` object instead receives an optional `preview(drag)` and a required `commit(drag)` with screen points `{ from, to }` in drag order. A custom drag commits once on release and emits no separate intent. Both forms of preview receive `null` to clear an existing preview before commit or on interruption.

`active`, `pinching` and `box` expose the current gesture and preview. A second pointer cancels the preview and starts a pinch. Neither pan nor pinch emits a selection, even without the optional camera. Cancellation clears the entire gesture.

`mountBattlefield(element, options)` from `@pocketrts/input/battlefield/kit` binds a focusable HTML or SVG surface. Coordinates default to CSS pixels from the upper left of its bounding box. `toScreen(clientX, clientY)` can override them. `accept(event)` can decline a press. By default, primary mouse or pen selects, touch uses the hold timer, middle or Space-drag pans and secondary orders. After acceptance, `press(event, at, defaults)` can return the defaults, a replacement press or `null` to leave the pointer to another control without capture. Shift or `extend()` sets the selection modifier at press time by default. Set `extendAt` to `'release'` to sample it on release. The mounted `intent` callback receives the releasing pointer event as its second argument. `holdMs` defaults to 400 and must be finite and nonnegative or mounting throws `RangeError`.

The binding captures pointers and suppresses native touch gestures and the context menu on the surface. Escape, lost capture, pointer cancellation, loss of focus, hiding the document or `cancel()` abandon the gesture. An unexpected mouse button combination during a move or a different button on release also cancels the gesture. With `keyboard: false` the application handles both Space and Escape. The optional `cancelled()` callback reports interruptions, including a press giving way to a pinch. The binding exposes the same gesture state as Core plus `hasPointer(type)`, which includes a finger still down after a pinch. `dispose()` cancels pending input, releases capture, removes listeners and restores the previous inline touch action. Repeating it has no effect.

## Gesture recognizer

`new GestureRecognizer(handlers, options?)` recognizes gestures from the events it is given and reports them to `handlers` (`GestureHandlers`), whose callbacks are all optional.

### Pointer events

| Member | Behaviour |
|--------|-----------|
| `down(id, x, y, tapSlop?)` | A pointer went down. The optional distance overrides the configured tap threshold for this press only. A `down` for a pointer that is already down means its `up` was missed (a mouse released outside the element, say): the stale pointer is dropped first, cancelling what it was doing (see "Missed ups"), and this is a new press. |
| `move(id, x, y)` | A pointer moved. Moves of pointers that are not down, and moves to the position the pointer is already at, are ignored. |
| `up(id, x, y)` | A pointer went up at `x`, `y`. Its position counts as a last `move` first, then the pointer is released. Ups of pointers that are not down are ignored. |
| `cancel()` | Abandons the gesture and forgets every pointer (see "Cancelling"). |

| Property | Value |
|----------|-------|
| `active` | Whether any pointer is down. |
| `pointers` | How many pointers are down, including pointers beyond the pinch pair. |
| `dragging` | Whether a single-pointer drag is in progress. |
| `pinching` | Whether two pointers form the pinch pair. |

### Taps and drags

A single-pointer gesture starts when a pointer goes down while no pointer is down. `x0`, `y0` in every drag callback is always where that pointer went down.

- **Tap.** The pointer goes up without ever having strayed more than `tapSlop` (straight-line distance) from where it went down: `tap(x, y)` is reported with the position where it went up.
- **Drag start.** The first time the pointer is more than `tapSlop` from where it went down, `dragStart(x0, y0, x, y)` is called, once per press. Returning `false` vetoes the drag (a command mode where dragging does nothing, say): no `drag`, `dragEnd` or `dragCancel` follows for this press, and lifting the pointer is not a tap. Any other return value starts the drag, and `drag` is called at once with the same position.
- **Drag.** Each later move of the dragging pointer calls `drag(x0, y0, x, y)`.
- **Drag end.** The dragging pointer goes up: `dragEnd(x0, y0, x, y)` — the drag is finished and should be applied. Because `up` counts as a last move, an up at a new position first reports `drag` there.
- **Drag cancel.** The drag is abandoned — a second pointer went down, the dragging pointer went down again after a missed up, or `cancel()` — and `dragCancel(x0, y0)` is called: remove the drag's preview and do not apply it. A cancelled drag is never ended.

Because `up` counts as a last move, a pointer that strays beyond the slop only in its `up` (no move in between) is a drag that starts and ends at once (`dragStart`, `drag`, `dragEnd`), not a tap.

### Pinches

- **A second pointer ends the single-pointer gesture.** A drag in progress is cancelled (`dragCancel`), a pending tap is dropped without a tap. From then until every pointer is up, no tap or drag is reported: the pointer left after a pinch is not a new gesture, and its moves and its up drive nothing.
- **The pair.** The pinch pair is the first two pointers down. When it forms, `pinchStart(x, y)` is called with the midpoint of the two.
- **Pinch steps.** Each move of a pointer of the pair calls `pinch(step)`, a `PinchStep` (see "Pinch steps") from the previous positions of both pointers to their current ones — relative to the previous step, not to `pinchStart`. The line measured runs from the pair's earlier pointer to its later one.
- **Further pointers.** Pointers beyond the pair are tracked (they count in `pointers`) but their moves and ups are ignored while the pair holds.
- **The pair breaks** when one of its pointers goes up, goes down again after a missed up, or on `cancel()`: `pinchEnd()` is called. A pair pointer that goes up at a new position reports that last step with `pinch` before `pinchEnd`.
- **Re-forming.** After the pair breaks, the pointers still down drive nothing until another pointer goes down; then the two earliest pointers still down form a new pair and `pinchStart` is called again. The new pointer is in the pair only when fewer than two other pointers are still down.
- Once every pointer is up, the next pointer down starts a fresh single-pointer gesture.

### Missed ups

A `down` for a pointer id that is already down is taken as the pointer's missed `up` followed by a new press. The stale pointer is dropped without reporting a tap or a drag end:

- if it is one of the pinch pair, the pinch ends (`pinchEnd`);
- if it was the only pointer down, its drag is cancelled (`dragCancel`) or its pending tap dropped, and the next press is a fresh single-pointer gesture.

The new press then counts as a pointer going down now, so it is the latest pointer down. If no pair holds once the stale pointer is dropped and another pointer is still down, a new pair forms as in "Re-forming" (`pinchStart`): a pair pointer pressed again while its partner stays down ends the pinch and starts a new one with the same two pointers.

### Cancelling

`cancel()` takes no pointer id and abandons the whole gesture: a drag in progress is cancelled (`dragCancel`), a pinch ends (`pinchEnd`), no tap follows, and every pointer is forgotten, so their later moves and ups are ignored and the next pointer down starts a fresh single-pointer gesture. It is meant for `pointercancel` and the window losing focus. It is whole-gesture because once the system has taken one pointer, what the others do no longer makes up the gesture the player began.

### Options and defaults

`GestureOptions`, both in coordinate units:

| Option | Default | Meaning |
|--------|---------|---------|
| `tapSlop` | `TAP_SLOP` = 10 | How far a single pointer may stray from where it went down and still count as a tap; strictly farther starts a drag. |
| `minPinchSpan` | `MIN_PINCH_SPAN` = 1 | Passed to every pinch step as its minimum span (see "Pinch steps"). |

## Pinch steps

`pinchStep(a0, b0, a1, b1, minSpan = MIN_PINCH_SPAN)` measures how two pointers moved from `a0`, `b0` to `a1`, `b1` (each a `Point`, `{ x, y }`). The recognizer reports its steps with it; the game may also call it directly. It returns a `PinchStep`:

| Field | Meaning |
|-------|---------|
| `scale` | New spacing over old spacing: multiply the zoom by it. |
| `rotation` | The angle in radians, in (−π, π], that the line from the first pointer to the second turned through; positive is clockwise on a screen whose y axis points down. A line crossing the ±π direction counts as a small turn, not almost a full circle. |
| `x0`, `y0` | The midpoint before the step. |
| `x1`, `y1` | The midpoint after the step. |
| `span0` (optional) | Spacing before the step in the pointers' coordinate units when both spacings meet the minimum. |
| `spanDelta` (optional) | New spacing minus old spacing in the pointers' coordinate units. |
| `singlePointer` (optional) | `'a'` if only the first pointer moved, `'b'` if only the second moved, and `undefined` if both or neither moved. |
| `deltaA` (optional) | The first pointer's displacement from `a0` to `a1` as a `Point` when both pointers moved, or `{ x: 0, y: 0 }` when neither moved. |

`pinchStep` supplies either `singlePointer` or `deltaA` for every step. The recognizer reports one pointer at a time, with `'a'` for the earlier pointer and `'b'` for the later one. For how the camera handles staggered moves and steps supplied without these measurements, see `docs/product/input-camera.md` "Finger pinches".

**Minimum span.** When the spacing before or after is below `minSpan`, `span0` is omitted, `scale` is 1 and both `rotation` and `spanDelta` are zero. The midpoints and the applicable pointer measurement still report movement.

## Layouts, pointer routing and input kind

### Layouts and pointer routing

- `Layout` is the set of controls the screen is laid out for: `'desktop'` (mouse, keyboard, trackpad; fingers on a touch laptop or a landscape tablet work too) or `'mobile'` (fingers only, with on-screen controls).
- `LayoutChoice` is the player's setting: `'auto'`, or a `Layout` chosen by hand.
- `resolveLayout(choice, touchFirst)` returns the layout to use: a choice made by hand is kept whatever the device; for `'auto'`, `'mobile'` when `touchFirst` and `'desktop'` otherwise. What counts as touch-first is the game's call (a coarse primary pointer, perhaps only in portrait: `matchMedia('(pointer: coarse) and (orientation: portrait)')`, say).
- `usesGestures(layout, pointerType)` tells whether a pointer on the battlefield, by its `PointerEvent.pointerType`, goes to the gesture recognizer rather than the desktop mouse rules: on a mobile layout every pointer does (the mouse's left button stands in for a finger); on a desktop layout only `'touch'` does, while the mouse and the pen keep the desktop rules, whatever pointer came before.

### Input kind

`InputKind` is what the player is using right now on a desktop layout: `'mouse'` (trackpads included) or `'touch'` (fingers and pens). It only chooses hints and wording; how each event is handled goes by its own `pointerType` (see "Layouts and pointer routing").

`new InputKindTracker(kind)` keeps track of it in its `kind` property, starting from `kind`. Times are in seconds.

| Member | Behaviour |
|--------|-----------|
| `down(id, pointerType, now)` | A pointer went down. A non-mouse pointer is counted as a finger down and switches to `'touch'` at once. A mouse switches to `'mouse'`, unless mouse events are ignored now. Returns whether the kind changed. |
| `move(pointerType, dx, dy, now)` | A pointer moved by `dx`, `dy` pixels. Counts only mouse moves while the kind is `'touch'` and mouse events are not ignored: their travel adds up, starting again from zero after `MOUSE_TRAVEL_GAP` (1 s) without such a move, and once it exceeds `MOUSE_SWITCH_PX` (30 px) the kind switches to `'mouse'`. Returns whether the kind changed. |
| `up(id, pointerType, now)` | A finger or pen went up (mouse ups are ignored); `now` starts the compatibility window. |
| `mouseIgnored(now)` | Whether mouse events now are a finger's: a finger or pen is down, or one went up less than `MOUSE_COMPAT_TIME` (0.8 s) ago. WebKit follows a touch with compatibility events whose `pointerType` is `'mouse'`. |
| `blur()` | The window lost focus: forgets the fingers counted as down, so missed finger ups do not keep the mouse locked out, and resets the travel. |

The travel counted towards switching also starts again from zero on every switch and every `down` that is not ignored. The game passes the moves it wants counted (with no button down, usually); a mouse button going down switches through `down`.

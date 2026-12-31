# Input: camera control (@pocketrts/input)

`@pocketrts/input` includes a camera controller for real-time strategy games: `CameraController` maps the mouse, keyboard, trackpad, fingers and on-screen controls to the same camera actions — pan, zoom about an anchor, turn, tilt, reset, focus and follow. It is pure logic with no runtime dependencies and no DOM access; an optional browser adapter, `attachCamera` from the `@pocketrts/input/browser` entry point, wires the browser events the controller can take directly. The gesture recognizer of the same package is described in `docs/product/input-gestures.md`.

## What stays in the game

- The camera itself, behind a `CameraRig` (see "Camera rig"): its projection, its bounds and its pitch range.
- Key bindings, the styling and placement of on-screen controls (buttons, zoom slider, joystick), the minimap, which units can be followed and what the player may see. The game calls the controller's actions from its own keys and controls; keys, on-screen controls, finger gestures and the minimap are never wired by the browser adapter. For ready-made bindings of on-screen controls, see `docs/product/input-controls.md` "Presses".
- Whether the camera turns and tilts: the `rotate` and `tilt` options (see "Fixed orientation").

## Camera rig

The controller reads and writes the game's `CameraRig` and holds no camera state of its own beyond input in progress (held keys, the pinch, following). It never projects anything itself.

| Member | Contract |
|--------|----------|
| `x`, `y` | Place the camera on the ground (a look-at point, usually). Adding `dx`, `dy` to them must shift every `toWorld` result by `dx`, `dy`. |
| `zoom` | Grows as the camera moves in. The controller keeps the zooms it sets within `minZoom` to `maxZoom`. |
| `yaw` (optional) | Read and written only with the `rotate` option. Adding to it must turn the ground on screen clockwise (on a y-down screen), as two fingers twisting clockwise do. |
| `pitch` (optional) | Read and written only with the `tilt` option. Its range is the rig's to enforce in `clamp`. |
| `width`, `height` | The view size in screen units (read-only). |
| `toWorld(sx, sy)` | The ground point under screen position `sx`, `sy` for the camera as it is now. The result must vary smoothly with the screen position: the controller moves the camera by the difference between two results (pan, grab, anchored zooms, turns, tilts and pinches) or between a world target and a result (focus, following). A picking function that returns the first surface hit along the view ray does not qualify: over walls, roofs or bridge decks, panning stalls (both points on the same steep face) or runs backwards (one point on a deck, the other under it). A horizontal plane through the camera's look-at point meets the contract. |
| `clamp()` (optional) | Brings the camera back within the game's bounds (position, pitch range). Called after every change the controller makes. |

The controller keeps its anchors itself (see "Anchors"), so the rig may zoom, turn and tilt about any pivot — the view centre, a corner, anything. A fixed top-down camera and a turning, tilting 3D one work alike. Apart from taking the home orientation when it is made (see "Turn, tilt, orbit and reset"), the controller does not touch `yaw` or `pitch` without the option that enables it.

**Units.** Screen coordinates are the rig's (canvas pixels, usually): every screen position passed to the controller must be in them, including the pointer positions given to a `GestureRecognizer` whose pinches go to the controller. World coordinates are whatever `toWorld` returns. Times are in seconds. Angles are in radians.

## Camera controller

`new CameraController(rig, options?)`. The game calls `update(dt)` once a frame to apply held input (pan sources, held zoom, turn keys, edge scrolling), easing and following.

### Anchors

Zooms, turns and tilts are anchored: the change is applied, the rig is clamped, then the camera is moved so that the ground that was under one screen point ends up under another (the same point, except for finger pinches). The camera's bounds win over the anchor: when `clamp` stops the move, the ground drifts from the anchor.

There are three anchors:

| Anchor | Used by |
|--------|---------|
| The pointer | `zoomAt(x, y, …)`: a mouse wheel, Ctrl+wheel and Safari's trackpad pinch zoom about the mouse. |
| The two fingers' midpoint | Combined pinches and exclusive pans use the moving midpoint. Exclusive zooms and turns use the starting midpoint (see "Finger pinches"). |
| The view centre | `zoomCenter`, the zoom slider, held zoom, `turn`, `tilt`, `orbit`, turn keys and `reset`; and every zoom and turn while following (see "Following"). |

### Pan and grab

| Action | Behaviour |
|--------|-----------|
| `pan(dx, dy)` | Moves the view by a screen offset, as scrolling a page does: the ground that was at the view centre plus `dx`, `dy` comes to the centre. |
| `grab(x0, y0, x1, y1)` | Drags the ground: the point under `x0`, `y0` comes under `x1`, `y1`. |

Either ends following (`'moved'`) unless the ground offset it asks for is zero, in which case it does nothing. The camera then moves as far as `clamp` allows.

### Zoom and the zoom slider

| Action | Behaviour |
|--------|-----------|
| `zoomAt(x, y, factor)` | Multiplies the zoom by `factor` about screen point `x`, `y`, clamped to `minZoom`–`maxZoom`. |
| `zoomCenter(factor)` | The same about the view centre. |
| `zoomFraction` | The zoom's position on a logarithmic slider: 0 at `minZoom` (farthest), 1 at `maxZoom` (nearest); see "Zoom slider fraction". |
| `setZoomFraction(f)` | Zooms to slider position `f` (clamped to 0–1) about the view centre. |

No zoom ends following.

### Turn, tilt, orbit and reset

| Action | Behaviour |
|--------|-----------|
| `turn(rad)` | Adds `rad` to `yaw` about the view centre; positive turns the ground clockwise on screen. Drops a turn easing in (see "Turn keys"). Does nothing without `rotate` or for 0. |
| `tilt(rad)` | Adds `rad` to `pitch` about the view centre. Does nothing without `tilt` or for 0. |
| `orbit(dx, dy)` | An orbit drag moved `dx`, `dy` screen units: turns by `−dx × orbitTurn` (dragging right swings the camera right, so the ground turns anticlockwise) and tilts by `dy × orbitTilt`. Each part applies only when enabled. |
| `reset(smooth?)` | Restores `yaw` with `rotate` and `pitch` with `tilt` about the view centre, keeping the zoom. `reset()` and `reset(false)` apply the home angles immediately. `reset(true)` starts easing on the next `update(dt)`. |

The home orientation is `homeYaw` / `homePitch`, defaulting to the rig's `yaw` and `pitch` when the controller is made (0 when absent). None of these actions ends following.

Either reset drops held turn keys and replaces any unfinished tap or reset. Releasing a dropped key has no effect.

- **Smooth reset.** Each update takes the shortest turn to the nearest equivalent of `homeYaw`, even when the rig wraps its yaw. The final yaw can differ from `homeYaw` by a whole number of turns. Each enabled axis closes `1 − exp(−12 × dt)` of its remaining gap about the view centre. When all enabled gaps are below 0.002 radians at the start of an update, the angles snap to their targets. If the rig blocks further tilt, the reset finishes at the pitch limit once the yaw is within that tolerance.
- **Interruption.** A non-zero turn or tilt applied on an enabled axis cancels the reset on both axes, as does a new turn key press with `rotate` enabled. A finger twist interrupts the reset only when it turns the camera (see "Finger pinches"). A new tap starts at the current yaw with no carry from the reset. Tilting leaves a tapped turn easing in.

### Turn keys

`pressTurn(dir)` and `releaseTurn(dir)` drive a turn key or button; `dir` 1 turns the ground clockwise, −1 anticlockwise.

- `pressTurn` does nothing without `rotate`, or when a key in that direction is already held.
- While held, each `update` turns at `turnSpeed` radians a second in the direction of the held keys added up (both directions held cancel out).
- **Tap step.** A key released less than `turnTapTime` seconds after it was pressed (counted in updates) completes a turn of `turnStep` in its direction: the rest of the step not yet turned (never negative) is turned by easing in. A key held longer stops where it is when released.
- **Carry.** When a key is pressed while an earlier tap is still easing in, what was left of that turn is carried into the new tap's target, so two quick taps make two full steps.
- **Easing.** While no turn key is held, each `update` closes `min(1, 12 × dt)` of the gap to the eased turn's target, and snaps to it once within 0.002 radians. `turn`, `reset`, `release` and a finger pinch that turns the camera drop it.
- `releaseTurn` for a direction not held does nothing.

### Finger pinches

Forward `GestureRecognizer`'s pinch callbacks to `pinchStart()`, `pinch(step)` and `pinchEnd()`. A game tracking its own pair calls the same methods, passing `pinchStep(a0, b0, a1, b1)` for each move (see `docs/product/input-gestures.md` "Pinch steps"). Keep the pointers in the same order throughout the pinch.

Call `pinchStart()` when the pair forms. It resets drift and the choice of motion, and stops any current Safari trackpad pinch from driving the camera. Call `pinchEnd()` when the pair breaks or is cancelled. Both `pinchEnd()` and `release()` discard the choice and any pending motion. The finger settings leave wheel and trackpad controls unchanged.

- **`pinchMode: 'combined'` (default).** A step can pan, zoom and turn at once, even with one finger stationary. The camera multiplies the zoom by `scale` within the zoom limits, applies any enabled `rotation` and brings the ground under the previous midpoint to the new midpoint.
- **`pinchMode: 'exclusive'`.** The camera waits, then locks to a pan, zoom or turn until the pair breaks. It applies the chosen motion from the start of the pinch, then only that motion on each subsequent step. A pan follows the midpoint. A zoom or turn keeps the starting midpoint fixed even if the fingers drift. See "Following" for the view centre anchor while following.

**Choosing an exclusive motion.** Each finger must be more than `pinchSlop` screen units from its own starting point. Repeated reports from one finger and stationary frames cannot trigger a choice while the other finger stays within that distance. The largest of the following distances must also exceed `pinchSlop`. It wins, with ties resolved in the order zoom, pan, turn.

| Motion | Distance in screen units since the pinch began |
|--------|-----------------------------------------------|
| Zoom | Half the absolute net change in spacing. |
| Pan | Straight-line displacement of the midpoint. |
| Turn | Arc length at the starting radius (half the first available `span0`). Use the absolute net angle after wrapping to (−π, π]. Angles smaller than 0.04 radians in magnitude count as zero for this choice. |

**Twist.** In both modes a turn requires `rotate` and the writable `twist` property (default true). An applied turn stops turn easing. While an exclusive pinch is undecided, a step with twisting disabled clears any pending angle. Only pan or zoom can win on that step. Disabling `twist` during a locked turn pauses it without unlocking the pair. Re-enabling it resumes turning from the next step and skips the rotation missed during the pause.

**Hand-built steps.** Forward the full `pinchStep` result to preserve the measurements above. A step with neither `singlePointer` nor `deltaA` skips the individual finger distance check. Without a `span0` measurement the radius defaults to 100 screen units. If any step up to and including the locking step omits `spanDelta`, the zoom distance is the radius times the absolute difference between the cumulative scale and 1.

### Safari trackpad pinches

Safari reports a trackpad pinch as gesture events: `trackpadPinchStart()` for `gesturestart`, `trackpadPinchChange(scale, x, y)` for `gesturechange`, `trackpadPinchEnd()` for `gestureend`.

- At the start the controller notes the zoom. The pinch drives the camera only if no finger pinch is in progress and `fingersDown()` is false at the start.
- Each change sets the zoom to the noted zoom × `scale` (scale is relative to the start), clamped, about screen point `x`, `y` (the mouse). Changes with a `scale` that is not above 0 are ignored.
- If at a change a finger pinch is in progress or `fingersDown()` is true, the trackpad pinch stops driving for the rest of it.

### Wheel

`wheel(e, x, y, now, motion?)` takes a wheel event (`WheelInput`: the `WheelSample` fields `deltaX`, `deltaY`, `deltaMode`, `wheelDeltaY?`, plus `ctrlKey?` and `altKey?`) at screen point `x`, `y`, `now` in seconds, and returns the `WheelAction` it took. Deltas are first converted to pixels (lines at 33 pixels, pages at the rig's `height`; see "Wheel classification").

| Event | Action | Returns |
|-------|--------|---------|
| With Ctrl (every browser's trackpad pinch, and Ctrl+wheel) while a finger pinch or a Safari trackpad pinch is in progress, or `fingersDown()` | Nothing. | `'ignored'` |
| With Ctrl, otherwise | Zoom × `exp(−deltaY × pinchWheelRate)` about `x`, `y`, the vertical delta capped at ±50 pixels per event. | `'pinch'` |
| Without Ctrl, in a burst classified as a mouse wheel | Zoom × `exp(−deltaY × wheelZoomRate)` about `x`, `y`; the horizontal delta is ignored, and so is Alt. | `'zoom'` |
| Without Ctrl, in a trackpad burst, with Alt | Orbit as dragging the fingers would: `orbit(−deltaX, −deltaY)` (the deltas run against the fingers under natural scrolling). | `'orbit'` |
| Without Ctrl, in a trackpad burst | `pan(deltaX, deltaY)`, like scrolling a page. | `'pan'` |

For trackpad pan and orbit only, `motion(dx, dy)` can convert the normalized pixel deltas into a `Point` in rig units. Without it the controller uses the deltas unchanged. The conversion has no effect on classification or zoom.

Bursts are told apart by a `WheelClassifier` with the `wheelBurstGap` option (see "Wheel classification"); Ctrl events do not take part in it. A trackpad scroll ends following, as any pan does; the other wheel actions keep it.

### One source per pinch

A pinch drives the camera from one source only, in this priority: finger pinches, then Safari's trackpad pinch events, then Ctrl+wheel. A lower source is ignored while a higher one is in progress, and trackpad pinches and Ctrl+wheel are ignored while `fingersDown()` is true. Safari reports a finger pinch both as pointer events and as gesture events; only the finger pinch applies.

`fingersDown()` is an option: whether fingers are on the screen. Its default is "a finger pinch is in progress" (between `pinchStart` and `pinchEnd`); passing the recognizer's `active` (`() => gestures.active`) also covers a single finger down.

### Edge scrolling

Edge scrolling pans the view while the mouse is at an edge of the view. It is for the mouse only: pass `hoverAt` only mouse positions, and call `hoverEnd` when a finger or pen takes over, so a finger lifted at the edge does not keep scrolling.

| Action | Behaviour |
|--------|-----------|
| `hoverAt(x, y, pressed = false)` | The mouse is at `x`, `y` in the view (a panel over the view included). `pressed`: a button is down, which pauses edge scrolling so a drag (a selection box, say) does not scroll the view away. Clears an exit direction. |
| `leave(x, y, mx, my)` | The mouse left the page, last seen at `x`, `y` moving `mx`, `my`. The view keeps scrolling the way it left (`exitDirection` with the `exitBand` and `edgeZone` options) at full push, until `hoverAt` (it came back), `hoverEnd` or `release`. Nothing keeps scrolling if a button was down at the last `hoverAt`, or when no edge counts as left. |
| `hoverEnd()` | Forgets the mouse and any exit direction. |

Each `update` without an exit direction scrolls, on each axis, by the far edge's `edgeSpeed` minus the near edge's (see "Edge speed and exit direction"), measuring the far edge as `width − 1` (`height − 1`). Edge scrolling is added to the held pans (see "Held pans and zoom"), so it moves at up to `panSpeed`, and it ends following like any pan.

Edge scrolling applies only while the `edgeScroll` property is true (default true; the player's setting) and is paused for an update called with `edge: false` (a dialog is open, the page is not focused, the game is dragging something).

### Held pans and zoom

| Action | Behaviour |
|--------|-----------|
| `holdPan(source, x, y)` | Sets the held pan from one named source (`'keys'`, `'stick'`, …): a direction in screen axes (x right, y down), 1 long at full push; longer is faster. `0, 0` releases that source. |
| `holdZoom(dir)` | Held zoom about the view centre: 1 in, −1 out, 0 stops; each `update` multiplies the zoom by `exp(dir × zoomSpeed × dt)`. |

Each `update` adds the sources up with edge scrolling and pans by the sum × the pan speed × `dt` screen units, the pan speed being the `panSpeed` property as it is at that update (a function is called with the rig's `width` and `height` then; see "Options and defaults"). Keys, joystick and edge scrolling all move at it, so `holdPan` directions are passed unscaled. A held pan ends following; held zoom keeps it.

### Focus

| Action | Behaviour |
|--------|-----------|
| `focus(x, y)` | Brings world point `x`, `y` to the view centre (as far as `clamp` allows). Ends following (`'moved'`), even when the point is already centred. |
| `focusOn(xs, ys, list, radius)` | Focuses on a group of units: the centroid of its densest cluster (`clusterCenter`, `radius` in world units; see "Cluster centre"). Returns `true`; for an empty list returns `false` and changes nothing, following included. |

### Following

`follow(target)` follows a target: each `update`, the ground at the view centre closes in on the world point `target()` returns, by `1 − exp(−followRate × dt)` of the gap. `following` tells whether something is followed.

- **Kept.** While following, zooms and turns from every source use the view centre so the target stays there. An exclusive pinch keeps following while undecided or locked to zoom or turn, regardless of midpoint drift.
- **Ended by the player moving the camera** (`onFollowEnd('moved')`). A pan or grab with a non-zero ground offset ends following (see "Pan and grab"), as does `focus` or a non-empty `focusOn`. For a combined pinch or an exclusive pinch locked to pan, the midpoint's net displacement since `pinchStart` must exceed `followBreak` screen units. The camera suppresses panning while following and starts panning on the step that ends it.
- **Ended because the target is gone** (`onFollowEnd('lost')`): `target()` returns `null` in an `update`.
- **Ended by the game** (`onFollowEnd('stopped')`): `stopFollow()`. With nothing followed it does nothing and reports nothing.
- Calling `follow` while following replaces the target without an end. `release()` keeps following.

`FollowEnd` is `'moved'`, `'lost'` or `'stopped'`.

### Update

`update(dt, { edge? } = {})` applies `dt` seconds of input and following. It handles held pans and edge scrolling as one pan before following moves, then applies following, turn keys or easing (a tap or smooth reset), and finally held zoom. `edge: false` pauses edge scrolling for this update.

### Release

`release()` drops every input in progress — held pans from every source, held zoom, held turn keys, an easing tap or smooth reset, the mouse's edge state (position and exit direction), the finger pinch in progress and a Safari trackpad pinch in progress — for when the window loses focus or the layout changes. Following, the camera and the `edgeScroll` and `twist` settings are kept, so the next input starts from the camera as it is.

### Fixed orientation

Without `rotate` and `tilt`, `yaw` and `pitch` are never written. Turn keys, `turn`, `tilt`, orbit drags, Alt+scroll orbits, twisting fingers and both reset modes leave the orientation unchanged. Finger pinches still use the chosen pan and zoom mode. Either option can be enabled alone, in which case only that axis resets.

### Options and defaults

`CameraOptions`, all optional:

| Option | Default | Meaning |
|--------|---------|---------|
| `rotate` | false | Whether the camera turns (`yaw`): turn keys, twisting fingers, orbit drags. |
| `tilt` | false | Whether the camera tilts (`pitch`): orbit drags. |
| `minZoom`, `maxZoom` | 0.25, 4 | The zoom range. |
| `panSpeed` | One view height a second (`(width, height) => height`) | The speed of held pans and edge scrolling at full push, in screen units a second: a number, or a function of the view's `width` and `height` (`PanSpeed`), so the speed can follow the view's size. Sets the initial `panSpeed` property. |
| `wheelZoomRate` | 0.0015 | Mouse wheel zoom per pixel: zoom × `exp(−deltaY × wheelZoomRate)`. |
| `pinchWheelRate` | 0.01 | Ctrl+wheel zoom per pixel, each event's delta capped at ±50. |
| `pinchMode` | `'combined'` | Combine pan, zoom and enabled turns or use `'exclusive'` to lock each finger pinch to one motion. |
| `pinchSlop` | 6 | Screen units each finger and the largest motion must exceed before an exclusive pinch locks (see "Finger pinches"). |
| `zoomSpeed` | 1.5 | Held zoom: zoom × `exp(zoomSpeed)` a second. |
| `turnSpeed` | 1.5 | Turn keys, radians a second. |
| `turnTapTime` | 0.25 | Seconds within which a released turn key completes a step. |
| `turnStep` | π/4 | Radians of a tapped turn key's step. |
| `orbitTurn`, `orbitTilt` | 0.006, 0.004 | Radians of turn and of tilt per screen unit of an orbit drag. |
| `followRate` | 4 | Following closes `1 − exp(−followRate × dt)` of the gap each update. |
| `followBreak` | 10 | Allowed midpoint drift in screen units before a combined pinch or an exclusive pan ends following. |
| `edgeZone` | `EDGE_ZONE` = 6 | Edge scrolling's zone, screen units. |
| `exitBand` | `EXIT_BAND` = 64 | Edge scrolling's exit band, screen units. |
| `wheelBurstGap` | `WHEEL_BURST_GAP` = 0.3 | Seconds between wheel events beyond which a new burst starts. |
| `homeYaw`, `homePitch` | The rig's `yaw` and `pitch` when the controller is made (0 when absent) | The orientation `reset()` returns to. |
| `fingersDown()` | A finger pinch is in progress | Whether fingers are on the screen (see "One source per pinch"). |
| `onFollowEnd(reason)` | None | Called when following ends, with its `FollowEnd`. |

Properties:

| Property | Meaning |
|----------|---------|
| `rig` | The rig passed in (read-only). |
| `edgeScroll` | Whether the mouse at the edge scrolls. Default true; settable. |
| `panSpeed` | The `PanSpeed` of held pans and edge scrolling (the option as set, or the player's scroll speed setting). Settable; read at every `update`. |
| `twist` | Whether twisting two fingers turns the camera when `rotate` is on. Default true; settable. |
| `rotates`, `tilts`, `minZoom`, `maxZoom` | The options as set (read-only). |
| `zoomFraction` | The zoom on the slider (read-only; see "Zoom and the zoom slider"). |
| `following` | Whether something is followed (read-only). |

## Browser adapter

`attachCamera(element, camera, options)`, from the `@pocketrts/input/browser` entry point, wires `camera` (a `CameraController`) to `element` (the view the battlefield is drawn in, usually a canvas) and the window, and returns a function that removes every listener it added, ends hover, abandons any drag and ends a Safari pinch it started. Calling it again has no effect. Its parameter types name only the members it uses, so the package builds without the DOM library; pass the real element and `window`.

### Events handled

| Event | Handling |
|-------|----------|
| `wheel` (window-wide) | Each event is passed to `wheelAt`. When it returns a point, the page's default is prevented and the event goes to `camera.wheel` at that point, with `now()`. For trackpad pan and orbit, the adapter maps the event position and the position offset by the pixel deltas through `toScreen` and takes the difference. If both map to the same point, it scales the deltas by the ratio of rig size to element bounding box size, using a factor of 1 on an axis whose box size is zero. When `wheelAt` returns `null`, the event is left to the page (a panel's list scrolls as usual), except that with Ctrl the default is still prevented, so a trackpad pinch anywhere does not zoom the page. |
| Safari's `gesturestart`, `gesturechange`, `gestureend` (window-wide) | Their default is prevented anywhere, so the page does not zoom. At `gesturestart`, `pinchAt` decides whether the camera takes the pinch; a pinch it takes drives `trackpadPinchStart` / `trackpadPinchChange` / `trackpadPinchEnd`, each change zooming about the point `pinchAt` returns for it (a change for which it returns `null` is skipped). A pinch not taken drives nothing. |
| Mouse movement, presses and releases (window-wide, capturing) | Inside the element's box — panels laid over it included — `hoverAt` at the event's position, with `pressed` while any button is down: a press pauses edge scrolling at once, and the release of the last button resumes it at once at the release position, without waiting for another move. Outside the box, `hoverEnd`. The box is `0 ≤ x < width`, `0 ≤ y < height` in the rig's screen coordinates. Edge scrolling thus runs at the element's edges, which are the page's when the element fills the window. Only moves update the last move's direction used for leaving the page; presses and releases keep it. |
| A mouse `pointercancel` (a native drag and drop starting) | `hoverEnd`: the mouse is forgotten until its next move, so edge scrolling does not resume under a held button. |
| The mouse leaving the page | A mouse `pointerout` with no `relatedTarget`, while the mouse was last seen inside the box: `leave` with the last position and the last move between two positions inside the box (boundary events' own movement fields are not used). A mouse that left the box earlier does not trigger `leave`. |
| Finger and pen pointers | A finger or pen going down, or any non-mouse pointer moving, calls `hoverEnd`, so a finger lifted at the edge does not scroll. |
| WebKit's mouse events after a touch | Mouse movement, presses and releases while a finger or pen is down, or within `MOUSE_COMPAT_TIME` (0.8 s) of one going up, counts as the finger's and calls `hoverEnd` (see "Input kind" in `docs/product/input-gestures.md`). |
| Middle-button drags on the element | With `middleDrag` on: the press's default is prevented and the pointer captured. The drag orbits (`orbit` by each move's offset), or grabs (`grab` from the previous position to the new one) when Shift is held at the press or the camera neither turns nor tilts; the choice is made at the press. The drag ends on that pointer's `pointerup`, `pointercancel` or `lostpointercapture`; a move without the middle button down means the up was missed, and ends the drag without moving the camera. |
| `blur` on the window | Ends a middle drag, forgets the mouse and a trackpad pinch the camera took, forgets the fingers counted as down, and calls `camera.release()`. |

A game that sends the mouse to `GestureRecognizer` (a mobile layout) should leave the middle button out of it (`button === 1`), or turn `middleDrag` off.

### Options

`BrowserCameraOptions`:

| Option | Default | Meaning |
|--------|---------|---------|
| `window` | Required | Where the window-wide listeners go: wheel and gesture events, mouse movement, presses and releases, finger and pen pointers, leaving the page, `blur`. Usually `window`. |
| `toScreen(clientX, clientY)` | Relative to the element's bounding box, scaled from its CSS size to the rig's `width` and `height` (a factor of 1 on an axis whose box size is 0) | Client position to the rig's screen coordinates. The default makes a rig counting backing-store pixels work too. |
| `middleDrag` | true | Whether middle-button drags drive the camera. |
| `now()` | `performance.now() / 1000` (`Date.now() / 1000` without `performance`) | Seconds, for telling wheel bursts and WebKit's mouse events after a touch apart. |
| `wheelAt(e)` | A point for events whose target is the element or inside it (by the element's `contains` when it has one, otherwise only the element itself; a target `contains` rejects, such as the window, counts as elsewhere): `toScreen` of the event's position. `null` for other targets. | Where a wheel event acts on the camera, as a screen point to zoom about, or `null` to leave it to the page (over a panel, while a dialog is open). |
| `pinchAt(e, mouse)` | At `gesturestart`: taken when the event's target is the element or inside it (as for `wheelAt`). At each change: the mouse's last position, so a change is skipped while it is unknown. | Asked at `gesturestart` whether the camera takes a Safari trackpad pinch (`null`: not taken; the page still does not zoom), then at each `gesturechange` of a taken pinch for the point to zoom about (`null` skips that change). `mouse` is the mouse's last position on the view, or `null` when it is off the view or unknown. |

**Pointer lock.** Under pointer lock every event targets the locked element and the mouse's client position does not move, so the defaults decide by the locked element rather than by what the game's cursor is over, and edge scrolling sees a mouse that never moves. A game drawing its own cursor passes a `toScreen` that returns that cursor's screen position (so edge scrolling follows it), and a `wheelAt` and `pinchAt` that return the cursor's position over the view and `null` over its panels. The adapter reads the mouse in capturing listeners on the window, so the game updates its cursor in a capturing `pointermove` listener on the window added before `attachCamera`, for the cursor to be current when the adapter asks.

## Helpers

These are exported for games that wire input themselves; the controller uses them as noted. The mounted controls in `docs/product/input-controls.md` "Joystick" and "Slider" cover the pointer handling around the slider and joystick functions.

### Wheel classification

A page cannot learn which device sent a wheel event, so the package goes by the event's traits.

- `WheelSample`: `deltaX`, `deltaY`, `deltaMode` (0 pixels, 1 lines, 2 pages) and the non-standard `wheelDeltaY?` (Chrome and Safari).
- `wheelPixels(e, pageSize)`: the deltas in pixels; a line is `WHEEL_LINE` = 33 pixels, a page is `pageSize`.
- `looksLikeTrackpad(e)`, for one event, checked in order: counting in lines or pages is a mouse; a horizontal component is a trackpad (Shift+wheel, which browsers turn horizontal, counts as a trackpad too); no vertical component is a mouse; with a non-zero `wheelDeltaY`, a trackpad is exactly `wheelDeltaY = −3 × deltaY`; otherwise a fractional `deltaY` below 50 in size is a trackpad.
- `WheelClassifier(gap = WHEEL_BURST_GAP)` classifies bursts: `classify(e, now)` (seconds) returns `'trackpad'` or `'mouse'`. An event more than `gap` seconds after the previous one starts a new burst, which takes that event's kind; within a burst, an event that looks like a trackpad turns the burst into a trackpad, and it never turns back into a mouse (the tail of an inertial scroll looks like a wheel). `WHEEL_BURST_GAP` = 0.3.

### Edge speed and exit direction

- `EDGE_ZONE` = 6: how close, in screen units, the mouse must be to an edge to scroll.
- `EXIT_BAND` = 64: how close to an edge the last known position may be for the mouse to count as having left through it after a fast flick.
- `edgeSpeed(v, zone = EDGE_ZONE)`: scroll speed, 0 to 1, for a mouse `v` units from an edge: 1 on or beyond the edge (`v ≤ 0`), falling linearly towards 0.5 at the inner side of the zone, and 0 from `v = zone` on.
- `exitDirection(x, y, mx, my, w, h, band = EXIT_BAND, zone = EDGE_ZONE)`: which way to keep scrolling after the mouse left a `w` × `h` view, from its last position and last movement; `{ dx, dy }`, each −1, 0 or 1, or `null`. An axis counts as left through an edge when the last position is within the zone of it (sliding out along the edge, the last move may run only along it), or within the band with the last move strictly towards it; the near (low) edge is checked first, and the far edge is at `w − 1` (`h − 1`). When both axes count, both keep scrolling only when both are within the zone (truly leaving through a corner); otherwise only the axis nearer its edge does (ties go to the horizontal axis). `null` when neither counts (switching windows from the middle of the view, say).

### Cluster centre

`clusterCenter(xs, ys, list, radius, cap = 256)`: where to point the camera to show a group of units. `xs`, `ys` hold positions by slot and `list` the slots of the group. It finds the unit with the most listed units within `radius` (inclusive, the unit itself counted) and returns the centroid of every listed unit within `radius` of it. Ties go to the unit nearest the whole group's centroid, so an evenly spaced column centres on its middle whatever the list order. For groups larger than `cap`, only every `⌈n / cap⌉`-th listed unit is considered, both as a candidate and in the counts; the final centroid still takes every listed unit. `null` for an empty list.

### Zoom slider fraction

`zoomToFraction(zoom, min, max)`: the position, 0 (at `min`, farthest) to 1 (at `max`, nearest), of `zoom` on a logarithmic slider — every equal stretch multiplies the zoom by the same factor; zooms out of range clamp to the ends. `fractionToZoom(f, min, max)` is its inverse, clamping `f` to 0–1.

### Joystick reading

`stickVector(dx, dy, radius, dead = STICK_DEAD, curve = STICK_CURVE)`: a joystick's reading for a thumb `dx`, `dy` from its centre on a stick of `radius`, ready for `holdPan`. Taking `m` as the thumb's distance over `radius`: zero when `m ≤ dead` or `radius ≤ 0`; otherwise a vector in the thumb's direction of length `min(1, (m − dead) / (1 − dead))` raised to `curve` — 1 at the rim and beyond. `STICK_DEAD` = 0.12 (a thumb never lands exactly in the middle), `STICK_CURVE` = 1.5 (slower in the middle of the range, for fine moves).

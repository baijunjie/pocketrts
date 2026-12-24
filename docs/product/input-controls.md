# On-screen camera controls

`@pocketrts/input/controls/kit` binds a joystick, a slider, a held button, a compass and a tap-or-hold press to elements of the page. Each is mounted on its own. The game supplies the markup, styles and accessible names, and each control reports through callbacks or a value to read, so it also works without `CameraController`. The actions of `docs/product/input-camera.md` "Camera controller" accept the reported values directly.

`@pocketrts/input/controls/core` has the same press rules and geometry without the DOM. The package root exports it too.

## Presses

These rules hold for all five controls.

- **One press per control.** Different fingers can use several controls at once. A new press on a control replaces the one it has, since an interrupted touch may never report its end. What the replaced press sends later is ignored.
- **Which presses count.** The primary button, a touch or a pen, on a control that is visible, connected and enabled. A control counts as disabled through `disabled`, `aria-disabled="true"`, or `inert` on it or an ancestor. A press another listener has already prevented is left alone.
- **Nested controls.** A control inside another one keeps its presses, keys and clicks to itself. One click activates one control.
- **Dropped presses.** Pointer cancellation, lost capture, a missed release, a release another listener prevented, window blur, leaving or hiding the page, and hiding, removing or disabling the control all end the press without completing it.
- **Keys.** Enter and Space press the held button, compass and press while they have the focus. Auto-repeat does nothing. Losing focus, or pressing Command, drops the key press. With Ctrl, Alt or Command held these keys are left to the page. The slider has keys of its own. The joystick has none, so the game offers another way to pan.
- **Assistive technology.** A click without a pointer counts as one tap on the held button, compass and press. Clicks that follow a pointer are ignored. A browser may send no click after a touch, so the game adds no click listener for the same action.
- **Mouse lock.** The controls accept the virtual mouse described in `docs/product/input-pointer-lock.md` "Virtual mouse events", also when it leaves the control.

Every control takes an optional `pressedClass`, set while it is pressed, and has:

| Member | Meaning |
|---|---|
| `active` | Whether a pointer or key is pressing it. |
| `release()` | Drops the press without completing it, for a layout switch or a dialog. The rest of that press stays unused. An idle control reports nothing. |
| `dispose()` | Drops the press, removes the listeners and restores the attributes and inline styles the Kit changed. It can be repeated. |

A dropped press leaves the joystick at zero, ends a held button, keeps the slider where it is, and causes neither a tap nor a hold.

Positions account for CSS scaling but not for rotation. The Kit suppresses the context menu on every control. It sets `touch-action: none` on the joystick, slider and held button. The page can still scroll from a compass or a press, which abandons the press.

## Joystick

`mountJoystick(element, { knob?, dead?, curve?, change? })` takes the joystick's base. Its centre reads zero and its nearest edge a full push.

- `value` is the reading described in `docs/product/input-camera.md` "Joystick reading": x right and y down on screen, 0 to 1 long. Read it every frame and pass it to `holdPan`, or take `change(value)`, which runs only when the reading changes, back to zero included.
- The knob follows the pointer and stays inside the base. The Kit moves it through its CSS `translate`.
- `dead` and `curve` default to `STICK_DEAD` and `STICK_CURVE`.

## Slider

`mountSlider(element, { track?, handle?, vertical?, value?, keyStep?, text?, change })` makes the element a focusable ARIA slider with a value from 0 to 1, starting at `value` (default 0).

- **Pointer.** The whole element takes presses. The handle's centre follows the pointer along `track`, which defaults to the element, so the handle's size shortens the run.
- **Direction.** A horizontal slider runs from the start to the end of the line, following the CSS `direction` of its track. With `vertical`, 0 is at the bottom and 1 at the top.
- **Keys.** Right or Up adds `keyStep` (default 0.125) and Left or Down removes it, with Left and Right swapped in right-to-left text. Home goes to 0 and End to 1. The Kit keeps these keys from the page and the camera. `keyStep` must be above 0 and at most 1 or mounting throws `RangeError`.
- **Reports.** `change(value)` runs when the player moves the slider to a different value. `sync(value)` shows a value changed elsewhere, such as `zoomFraction` every frame, without reporting it, and is ignored during a press. `nudge(amount)` moves the slider for buttons beside it and does report.
- **Display.** The Kit writes the value to the CSS property `--slider-value`, from which the page places the handle. Assistive technology hears a percentage, or what `text(value)` returns.

Values outside 0 to 1 clamp to the ends, and `NaN` to 0.

## Held button

`mountHoldButton(element, { start, end })` acts for as long as it is held, even after the pointer slides off. Every `start` gets exactly one `end`, however the press ends. A click without a pointer starts and ends at once. Wired to `pressTurn` and `releaseTurn`, that makes the tapped step described in `docs/product/input-camera.md` "Turn keys".

## Tap or hold

`mountPress(element, { tap, hold?, holdMs = 500, tapSlopPx = 8 })` tells a tap from a hold.

- Without `hold`, a press of any length is a tap. With it, a press lasting `holdMs` calls `hold` once, while still pressed, and rules out the tap. A held key does the same.
- Moving more than `tapSlopPx` client CSS pixels abandons the press for good, even if the pointer comes back.
- `holdMs` and `tapSlopPx` must be finite and nonnegative or mounting throws `RangeError`.

## Compass

`mountCompass(element, { needle, northYaw = 0, reset, tapSlopPx? })` is a press whose tap calls `reset`. Call `update(yaw)` every frame with the camera's yaw in radians. The needle turns clockwise as the yaw grows and points up at `northYaw`. The Kit turns it through its CSS `rotate`, in steps of a tenth of a degree.

## Core

The classes take a press id (a pointer id, or any string for a key) and the game's own coordinates.

| Export | Behaviour |
|---|---|
| `ControlInput` | Tracks who presses a control. `down(id)` takes over. `up(id)` returns whether that press was the current one. `release()` returns whether there was one. `press` is the current id or null. |
| `JoystickInput(dead?, curve?)` | `move(id, dx, dy, radius, reach = radius)` reads an offset from the centre. `value` is the reading and `knob` the offset to draw, kept within `reach`. Both return to zero when the press ends. |
| `SliderInput(value = 0, keyStep = 0.125)` | `move(id, value)`, `set(value)`, and `sync(value)`, which a press overrides. `key(key, rtl?)` applies an arrow, Home or End and returns false for other keys. |
| `PressInput(holdMs = Infinity, tapSlop = 8)` | `down(id, at, nowMs)` and `move(id, at)`. Poll `held(nowMs)`, which returns true once when the hold is due. `finish(id, nowMs)` returns `tap`, `hold` or undefined. Times are monotonic milliseconds. |
| `trackFraction(at, length, handle = 0, reversed = false)` | The position from 0 to 1 that centres a handle on `at`, or null when the handle leaves no room to move. |
| `needleDegrees(yaw, northYaw = 0)` | Clockwise degrees for a compass needle. |

The same entry exports the slider and joystick functions in `docs/product/input-camera.md` "Zoom slider fraction" and "Joystick reading".

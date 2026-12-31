# @pocketrts/input

Input handling for real-time strategy games with no runtime dependencies. Use DOM-free Core logic
with a custom input loop or mount the optional Kits for browser event handling.

- **Battlefield input**: combine taps, box previews, secondary orders, grabs and pinches with optional browser controls.
- **Gestures**: a tap, a single-pointer drag (for a selection box) and a two-pointer pinch that scales, rotates and pans at once, recognized from pointer ids and positions.
- **Camera control**: one controller maps mouse, keyboard, trackpad, fingers and on-screen controls to the same camera actions (pan, zoom about an anchor, turn, tilt, reset, focus, follow). The game enables turning and tilting to suit its camera. An optional browser adapter (`@pocketrts/input/browser`) wires the wheel, trackpad, Safari's gesture events, edge scrolling and middle-button drags.

Try the [flight map](../../apps/input-demo) to select drones, give movement orders and track their routes on the radar.

See [Dynamic action menus](../../docs/rts-integration.md#dynamic-action-menus) and [Fit a DOM HUD to small screens](../../docs/rts-integration.md#fit-a-dom-hud-to-small-screens) for integration examples.

## Install

```sh
pnpm add @pocketrts/input
```

ES module, TypeScript types included.

## Source map

| Source | Responsibility |
|--------|----------------|
| [`src/index.ts`](src/index.ts) | The package root exposes gesture and camera logic, including the recognizer in [`src/gestures.ts`](src/gestures.ts), the pinch step in [`src/pinch.ts`](src/pinch.ts) and the `Point` type in [`src/point.ts`](src/point.ts). |
| [`src/battlefield.ts`](src/battlefield.ts) and [`src/battlefieldKit.ts`](src/battlefieldKit.ts) | `BattlefieldInput` interprets presses and `mountBattlefield` routes browser input to it. |
| [`src/camera.ts`](src/camera.ts) and [`src/browser.ts`](src/browser.ts) | `CameraController` drives a caller-supplied `CameraRig` and chooses how finger pans, zooms and turns affect it. `attachCamera` wires browser events through `@pocketrts/input/browser`. |
| [`src/wheel.ts`](src/wheel.ts), [`src/edge.ts`](src/edge.ts), [`src/focus.ts`](src/focus.ts) and [`src/devices.ts`](src/devices.ts) | Camera and input helpers cover wheel classification, edge scrolling, unit focus, and device and layout routing. |
| [`src/controls.ts`](src/controls.ts) and [`src/controlsKit.ts`](src/controlsKit.ts) | Core holds the press state and geometry of on-screen controls, and the Kit binds a joystick, slider, held button, compass or press to elements of the page. |
| [`src/minimap.ts`](src/minimap.ts) and [`src/minimapKit.ts`](src/minimapKit.ts) | Core projects minimap geometry and the Kit mounts a Canvas panel. |
| [`src/hud.ts`](src/hud.ts) and [`src/hudKit.ts`](src/hudKit.ts) | Core handles layout, button state and placement, and the Kit exports the DOM controllers, including [`src/hudActionMenu.ts`](src/hudActionMenu.ts). |
| [`src/hudScaling.ts`](src/hudScaling.ts) | DOM HUD scaling and conversion between client and element coordinates, exported from `@pocketrts/input/hud/kit`. The controls Kit reads pointer positions through it. |
| [`src/pointerLock.ts`](src/pointerLock.ts) and [`src/pointerLockKit.ts`](src/pointerLockKit.ts) | Core handles cursor and click calculations, and the Kit binds the browser's pointer lock. |
| [`src/pageKit.ts`](src/pageKit.ts) | Guards against page zoom, accidental back navigation and edge swipes. |

## Battlefield input

Use `BattlefieldInput` from `@pocketrts/input/battlefield/core` when you already have a pointer loop.
Use `mountBattlefield` from `@pocketrts/input/battlefield/kit` to capture pointers on a focusable HTML or SVG
surface. Both report screen coordinates. Your scene owns the selection, hit tests, world projection,
command rules and drawing.

```ts
import { mountBattlefield } from '@pocketrts/input/battlefield/kit';

// Give the drawing surface tabindex="0". Use the same screen units as the camera.
const field = mountBattlefield(surface, {
  camera,
  intent(event) {
    if (event.kind === 'box') return selectInBox(event.from, event.to, event.extend);
    if (event.kind === 'tap') {
      const unit = pick(event.at);
      if (unit != null) return selectUnit(unit, event.extend);
    }
    moveSelected(camera.rig.toWorld(event.at.x, event.at.y));
  },
});

// During rendering, field.box is null or { from, to, extend }.
// When removing the view
field.dispose();
```

### Core

```ts
import { BattlefieldInput } from '@pocketrts/input/battlefield/core';

const input = new BattlefieldInput({ intent: console.log });
input.down(1, { x: 20, y: 50 }, { extend: true });
input.move(1, { x: 60, y: 80 });
input.up(1, { x: 70, y: 90 }); // One box from (20, 50) to (70, 90).
```

- `down(id, point, { mode, extend }?)` starts a press. The default mode is `select`. A tap reports
  `{ kind: 'tap', at, extend }` and a drag previews a box. The modifier defaults to false. Pass a third argument to
  `up(id, point, extend)` to override it on release. A game can interpret it as add or toggle.
- Set `tapAt: 'press'` to use the original point for a tap. A press can supply its own `tapSlop`
  and box `preview`. Override `drag` with `'box'`, `'pan'`, `'none'` or an object with
  `preview(dragOrNull)` and `commit({ from, to })`. An explicit drag disables hold for that press.
  Core clears the preview before commit or on interruption.
- In `touch` mode, a tap works the same way. Dragging pans until you call `hold(id)` on a stationary
  press to arm a box. A hold alone shows coincident corners and consumes the tap. A pan already underway
  ignores the deadline. In `pan` mode only drags act. In `order` mode only a tap emits `{ kind: 'order', at }`.
- Forward `move(id, point)` and `up(id, point)`. A completed box emits `{ kind: 'box', from, to, extend }`
  in drag order with the final release point, even when it differs from the last move.
  The optional `camera` handles incremental grabs and pinch start, steps and end. A second pointer
  discards the preview and prevents selection or orders until all pointers lift.
- Read `active`, `pinching` and `box` during rendering. Call `cancel()` to abandon all pointers on interruption.
  `tapSlop` defaults to 10 screen units and must be finite and nonnegative. `minPinchSpan` defaults to 1
  and must be finite and positive. Invalid thresholds throw `RangeError`.

### Kit

The Kit exposes the same three getters and `cancel()`. It forwards primary mouse and pen presses in
`select` mode, touch in `touch` mode, middle or Space + primary in `pan` mode and secondary in `order` mode.
Focus the surface before holding Space. Shift or an optional `extend()` callback sets the selection modifier.
Escape consumes and cancels an active gesture. The application can handle other keys, including an idle Escape,
by checking `event.defaultPrevented` in a listener registered after mounting.

- `press(event, at, defaults)` returns a press strategy or `null` to leave the press to another control.
  Use `extendAt: 'release'` to sample modifiers on release and `keyboard: false` to keep both keys in the game.
  A mounted `intent` receives the releasing pointer event as its second argument. Use `cancelled` for
  interrupted gestures and `field.hasPointer('touch')` to check for a finger still on the map.
  The [flight demo](../../apps/input-demo) shows a custom heading preview and order.
- `holdMs` defaults to 400 ms and must be finite and nonnegative or mounting throws `RangeError`.
  `accept(event)` can veto a press before capture. `toScreen(clientX, clientY)` defaults to CSS pixels from
  the upper left of the bounding box. Supply a converter for a scaled canvas or a different SVG coordinate system.
- The Kit focuses the surface on press, suppresses its context menu and sets its touch action to none.
  Capture loss, pointer cancellation, blur or a hidden document cancels input. Call `cancel()` on layout
  or mode changes. `dispose()` also removes all listeners and restores the previous touch action. It is safe
  to call again.
- To add wheel and trackpad handling, use `attachCamera(surface, camera, { window, middleDrag: false })`
  from `@pocketrts/input/browser` with the same coordinate conversion. Keep its separate cleanup function.

## Gestures

- The game forwards pointer events: `down`, `move` and `up` with the pointer's id and position, and `cancel` when the system takes the pointers away. Coordinates are whatever the game uses (canvas pixels, usually); the package never converts them.
- Which pointers reach the recognizer is the game's choice (`usesGestures` below gives a default): touches only, or the mouse's primary button too on a touch layout.
- What a gesture means stays in the game: projecting a position onto the world, which units a box selects, whether a tap on the ground moves or attack-moves, and dragged cards. A pinch can go straight to the camera controller below.

### Interface

| Export | Role |
|--------|------|
| `GestureRecognizer` | Recognizes taps, drags and pinches from pointer events (below). |
| `GestureHandlers` | The callbacks it reports to; all optional. |
| `GestureOptions` | `tapSlop` (default `TAP_SLOP`, 10) and `minPinchSpan` (default `MIN_PINCH_SPAN`, 1), in coordinate units. |
| `pinchStep(a0, b0, a1, b1, minSpan?)` | How two pointers moved: `PinchStep` with `scale`, `rotation` and the midpoints before (`x0`, `y0`) and after (`x1`, `y1`). Spacing is measured by `span0` (before the step) and `spanDelta` (signed change). If either span is below the minimum, `span0` is omitted and `spanDelta` is zero. When only one pointer moved, `singlePointer` identifies it (`'a'` or `'b'`). Otherwise `deltaA` gives the first pointer’s displacement. |
| `Point`, `PinchStep` | `{ x, y }`; the step above. |

#### `GestureRecognizer`

`new GestureRecognizer(handlers, options?)`.

| Member | Role |
|--------|------|
| `down(id, x, y)`, `move(id, x, y)`, `up(id, x, y)` | Forward a pointer event. Unknown pointers and moves to the same position are ignored; `up` counts its position as a last move first. A `down` for a pointer already down means its `up` was missed: the stale pointer is dropped (cancelling what it was doing) and this is a new press. |
| `cancel()` | Abandon the gesture and forget every pointer (`pointercancel`, the window losing focus). It takes no id: once the system takes one pointer, the rest no longer make up the gesture the player began. |
| `active`, `pointers` | Whether any pointer is down; how many. |
| `dragging`, `pinching` | Whether a drag or a pinch is in progress. |

| Callback | When |
|----------|------|
| `tap(x, y)` | A single pointer went up within `tapSlop` of where it went down. `x`, `y` is where it went up. |
| `dragStart(x0, y0, x, y)` | A single pointer strayed beyond `tapSlop`. Return `false` to ignore this drag (a command mode where dragging does nothing, say): no drag callback follows, and lifting the pointer is not a tap. Otherwise `drag` follows at once. |
| `drag(x0, y0, x, y)` | The dragging pointer moved. `x0`, `y0` is always where it went down. |
| `dragEnd(x0, y0, x, y)` | The dragging pointer went up: apply the drag. |
| `dragCancel(x0, y0)` | A second pointer went down, the dragging pointer went down again after a missed up, or `cancel()`: remove the drag's preview and do not apply it. |
| `pinchStart(x, y)` | Two pointers form the pinch pair; `x`, `y` is their midpoint. |
| `pinch(step)` | A pointer of the pair moved; `step` is relative to the previous position of both. Multiply the zoom by `scale`, turn by `rotation` and anchor on the midpoints. |
| `pinchEnd()` | A pointer of the pair went up or went down again after a missed up, or `cancel()`. |

Rules:

- A second pointer ends the single-pointer gesture, and from then until every pointer is up no tap or drag is reported: the finger left after a pinch is not a new gesture.
- The pair is the first two pointers down. Once a pointer of the pair goes up, the others drive nothing until another pointer goes down; the two earliest pointers still down then form a new pair.
- `rotation` is in radians in (−π, π], positive clockwise on a y-down screen. When the pointers are closer than `minPinchSpan`, a step neither scales nor rotates but still moves the midpoint.

### Usage

```ts
import { GestureRecognizer } from '@pocketrts/input';

const gestures = new GestureRecognizer({
  tap: (x, y) => issueTap(x, y),
  dragStart: () => mode !== 'command',
  drag: (x0, y0, x, y) => showBox(x0, y0, x, y),
  dragEnd: (x0, y0, x, y) => { hideBox(); selectInBox(x0, y0, x, y); },
  dragCancel: () => hideBox(),
  // A CameraController, below
  pinchStart: () => camera.pinchStart(),
  pinch: s => camera.pinch(s),
  pinchEnd: () => camera.pinchEnd(),
});

const at = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
// Capture, so a mouse released outside the canvas still reports its up
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); gestures.down(e.pointerId, ...at(e)); });
canvas.addEventListener('pointermove', e => gestures.move(e.pointerId, ...at(e)));
canvas.addEventListener('pointerup', e => gestures.up(e.pointerId, ...at(e)));
canvas.addEventListener('pointercancel', () => gestures.cancel());
window.addEventListener('blur', () => gestures.cancel());
```

## Minimap (`@pocketrts/input/minimap`)

- **Core** — `@pocketrts/input/minimap/core` and `@pocketrts/input/minimap` expose the same geometry, overlays and gestures for a custom renderer.
- **Kit** — `@pocketrts/input/minimap/kit` manages a Canvas minimap and its pointer listeners using information the game has filtered for the current viewer.

| Name | Purpose |
| --- | --- |
| `Minimap` | Map between world and rotated panel coordinates and project camera outlines, routes and markers. |
| `MapMarker` | Carry game-defined content for entity, selection, group and order layers. |
| `fogLayer` | Combine visibility and exploration into a fog mask. |
| `CombatPings`, `CombatPing` | Filter, space and expire combat alerts per side. |
| `minimapGestures` | Turn taps and drags into locate or order events in world coordinates. |
| `mountMinimap`, `MinimapOptions` (Kit) | Mount a panel that manages cached layers, pointer input, observer changes and disposal. |
| `panel.clientToWorld`, `panel.localToWorld` (Kit) | Convert client or content coordinates using the same projection as pointer actions. |
| `panel.update`, `MinimapFrame`, `MinimapFog` (Kit) | Draw terrain, visibility, markers, routes, alerts and the camera outline for the current observer. |
| `MinimapRasterOptions`, `FogColor` (Kit) | Choose terrain and fog sampling and set the colours and opacity of unseen and explored cells. |
| `panel.notify`, `MinimapAlerts` (Kit) | Record hits and independent signals between frames. |
| `MinimapAlertOptions`, `PingStyle`, `PingAnimation` (Kit) | Configure alert timing, hit merging and ring animation or draw custom pings. |
| `MinimapStroke` (Kit) | Style camera and ping outlines. |
| `MapPainter`, `worldLayer` (Kit) | Draw custom layers in panel space or from the rotated world origin, with a final panel overlay outside the world clip. |

### Mounted panel

Size the canvas with CSS. Give the Kit the same observer and monotonic millisecond clock for events and paints.
The game decides what the viewer knows, including remembered positions, routes and custom artwork.

```ts
import { mountMinimap, worldLayer } from '@pocketrts/input/minimap/kit';

const panel = mountMinimap(canvas, {
  worldWidth, worldHeight, initialObserver: viewer.id,
  terrainSampling: 'smooth', fogSampling: 'smooth',
  unseen: [18, 21, 24, 255], explored: [10, 16, 18, 96],
  durationMs: 3000, spacingPx: 20,
  hitStyle: {
    pulses: 3, radiusPx: [5, 20], widthPx: 2, color: '#ff684d',
    outline: { color: '#411e18', widthPx: 4 },
  },
  signalStyle: { pulses: 2, color: '#ffdd80' },
  action: (kind, world) => kind === 'order' ? issueOrder(world) : focusCamera(world),
});

// Between paints, pass the visibility test at impact. Submit each event once.
panel.notify({ observer: viewer.id, nowMs, hits, signals: [{ at: depot }] }, p => viewer.sees(p));

// On each presentation frame, including frames without new events.
panel.update({
  observer: viewer.id, nowMs, terrain, radians: yaw,
  fog: { columns, rows, visible, explored, revision: visionTick },
  camera: groundCorners,
  layers: {
    terrain: worldLayer((ctx, scale) => drawKnownBuildings(ctx, scale)),
    panel: (ctx, map) => drawGroupLabels(ctx, map),
  },
});

// A card dropped at the same client position as a pointer uses the same world point.
const drop = panel.clientToWorld(event.clientX, event.clientY);
if (drop) issueOrder(drop);
```

- **Buffers.** Keep the terrain `ImageData` and replace it or change `terrainRevision` after editing its pixels.
  Fog defaults to scanning the two arrays each frame, reusing its mask and uploading only when cell states change.
  Supplying `fog.revision` also skips the scan at the same revision, dimensions and observer. Change it whenever
  visibility or exploration changes, even when replacing the arrays. The mask also filters markers and pings.
  Omit fog for full visibility. Both samplers default to `'nearest'`. RGBA bytes default to opaque black for unseen
  and black with alpha 112 for explored. Smooth edges blend neighbouring pixels, so keep secret positions out of
  terrain and custom layers.
- **Alerts.** Instead of calling `notify`, submit `hits` and `signals` directly on a frame when events coincide
  with drawing. Hidden hits are discarded at admission. Hits within or exactly at `spacingPx` of a shown hit merge
  without extending its lifetime. Defaults are 20 panel CSS pixels, 3000 ms and one pulse. Independent signals
  can overlap at one site and are retained until expiry, even while hidden. Only submit signals known to this viewer.
  Both kinds are shown only in sight. Set `frame.pingVisible` to supply the game's own authoritative test in place of
  the grid. Each style accepts `draw(ctx, ping, map)` to replace the ring using projected `at`, `color`, lifetime
  `progress` and per-pulse `phase`.
- **Drawing.** Each custom painter follows its built-in stage in order of terrain, fog, markers, routes, pings
  and camera. These stages are clipped to the world. The final `panel` painter can extend outside it.
  `worldLayer` rotates the axes and moves the origin to the world corner. Multiply positions by the supplied scale
  to keep line widths in panel pixels. Use `cameraStyle` for the camera colour, width, outline and join.
- **Input and teardown.** `clientToWorld` accounts for borders, padding and axis-aligned CSS scaling, even before
  repaint. It returns `null` with no measurable box or after disposal. `localToWorld` takes content pixels and
  uses the last projection while collapsed. Set `initialObserver` to preserve presses before the first paint.
  Observer changes cancel input, clear alerts and invalidate caches. Use `cancel()` on mode changes and
  `dispose()` when unmounting.

Run the [1944 armoured convoy example](examples/convoy.html) from the repository root with
`pnpm --filter @pocketrts/input build`, then `python3 -m http.server 8000 --bind 127.0.0.1 --directory packages/input`.
Open [the sector map](http://127.0.0.1:8000/examples/convoy.html) to move a tank, follow its supply line and try both alerts.

## Touch controls (`@pocketrts/input/hud`)

| Export | Role |
|--------|------|
| `HudLayout`, `Size`, `Insets` | Fit the HUD inside the screen's safe area and convert between screen and logical coordinates. |
| `HudButtons`, `HudButton`, `HudAction` | Track each pointer captured by a button and report taps and holds separately from battlefield gestures. |

`@pocketrts/input/hud/core` exports the same Core as `@pocketrts/input/hud`, including
`placeTooltip` for arranging a floating label within given bounds and
[`placeActionMenu`](src/hud.ts) for positioning a menu within the HUD.

## DOM HUD (`@pocketrts/input/hud/kit`)

| Export | Responsibility |
|--------|----------------|
| [`mountTooltips`](src/hudTooltips.ts) | Attaches hover, keyboard focus and touch or pen hold descriptions to DOM controls. |
| [`mountCards`](src/hudCards.ts) | Owns card presses and pointer capture and reports taps, holds, drag previews and drops. |
| [`mountHorizontalScroll`](src/hudScroll.ts) | Maps wheel and drag movement onto an overflowing row. |
| [`mountActionMenu`](src/hudActionMenu.ts) | Binds a dynamic button menu and holds the displayed choice while it is being confirmed. |
| [`mountHudScaling`](src/hudScaling.ts) | Lays a full-viewport HUD root out at the size its layout needs and scales it onto the viewport. |
| [`elementFrame`](src/hudScaling.ts) | Converts between client coordinates and an element's own CSS pixels, scaled or not. |

The controllers are independently mountable. The application owns the controls, their content and the actions
that follow each gesture. See the [flight deck](../../apps/input-demo/src/deck.ts) for their public imports and wiring, and the
[sample HUD](../../apps/input-demo/src/fitting.ts) for scaling.

## On-screen controls

`@pocketrts/input/controls/kit` binds five independent controls to elements you own. The page supplies the markup,
styles and accessible names. The controls take callbacks, so they work with or without `CameraController`.

```ts
import { mountCompass, mountHoldButton, mountJoystick, mountPress, mountSlider } from '@pocketrts/input/controls/kit';

const stick = mountJoystick(base, { knob });
const zoom = mountSlider(slider, { track, handle, change: f => camera.setZoomFraction(f) });
const left = mountHoldButton(turnLeft, { start: () => camera.pressTurn(-1), end: () => camera.releaseTurn(-1) });
const compass = mountCompass(north, { needle, northYaw: 0, reset: () => camera.reset(true) });
const squad = mountPress(squadButton, { tap: centerSquad, hold: followSquad });

function frame(dt: number) {
  camera.holdPan('stick', stick.value.x, stick.value.y);
  zoom.sync(camera.zoomFraction);
  compass.update(camera.rig.yaw ?? 0);
  camera.update(dt);
}
```

```css
/* The Kit writes 0 to 1. Logical properties keep the handle and the finger together in either text direction. */
.handle { position: absolute; width: 26px; inset-inline-start: calc(var(--slider-value, 0) * (100% - 26px)); }
```

| Function | Behaviour |
|----------|-----------|
| `mountJoystick(base, { knob?, dead?, curve?, change? })` | `value` is the reading of `stickVector`. The knob follows the finger inside the base through its CSS `translate`. Pointer only, so give players another way to pan and hide the joystick from assistive technology. |
| `mountSlider(element, { track?, handle?, vertical?, value?, keyStep?, text?, change })` | Makes the element an ARIA slider with arrow, Home and End keys. `sync(value)` follows outside changes silently and is ignored while pressed. `nudge(amount)` moves it for buttons beside it. `change` runs only when the value changes. |
| `mountHoldButton(element, { start, end })` | Acts while a pointer, Enter or Space is held, even after the pointer slides off. Every `start` gets exactly one `end`. |
| `mountCompass(element, { needle, northYaw?, reset, tapSlopPx? })` | A tap calls `reset`. `update(yaw)` turns the needle through its CSS `rotate`. |
| `mountPress(element, { tap, hold?, holdMs?, tapSlopPx? })` | A tap, or a hold after `holdMs` (500 ms) that rules out the tap. Moving beyond `tapSlopPx` (8 px) abandons both. |

All take `pressedClass` and return `active`, `release()` and `dispose()`.

- **One press each.** Controls run side by side under different fingers. A new press on a control takes it over, since an
  interrupted touch may never report its end. A control inside another one keeps its press to itself.
- **Every ending counts.** Lost capture, cancellation, a missed release, window blur, a hidden page and a hidden, removed,
  disabled or inert element all drop the press. Call `release()` when the layout switches. A dropped joystick reads zero, a held
  button ends, a slider keeps its value and a press does nothing. An idle control reports nothing.
- **Taps come from the pointer.** A browser may send no click after a prevented touch, so do not add a click listener for
  the same action. Clicks without a pointer, from assistive technology, count as a tap.
- **Style.** The Kit sets `touch-action: none` on every control but presses and compasses. Add `user-select: none` and
  `-webkit-touch-callout: none` yourself. Positions account for CSS scaling but not rotation. Pressing a control does not focus it.
- **Direction.** A horizontal slider follows the CSS `direction` of its track. Set `direction: ltr` for one that never mirrors.
  The joystick, turn buttons and compass always use physical directions.

Without a DOM, use `JoystickInput`, `SliderInput`, `PressInput` and `ControlInput` from `@pocketrts/input/controls/core` with
your own pointer ids and coordinates. `trackFraction` and `needleDegrees` provide the geometry. The package root exports them too.

## Pointer lock

| Entry point | Export | Responsibility |
|-------------|--------|----------------|
| `@pocketrts/input/pointer-lock/core` | [`moveVirtualCursor`, `clickCount`](src/pointerLock.ts) | Compute cursor movement within the viewport and the click sequence without browser state. |
| `@pocketrts/input/pointer-lock/kit` | [`mountPointerLock`](src/pointerLockKit.ts) | Owns the browser lock lifecycle and routes mouse events and DOM pointer capture through the virtual cursor. |

The [flight deck](../../apps/input-demo/src/deck.ts) draws the cursor and handles the lock controls.
Its [page wiring](../../apps/input-demo/src/main.ts) mounts the lock ahead of camera listeners on
the window. The locked cursor and DOM gestures share client CSS-pixel coordinates. The game maps
those coordinates into the scene.

## Page guards (`@pocketrts/input/page/kit`)

Three guards keep the browser's own behaviour from interrupting a match. Each is mounted on its own and returns `dispose()`.

| Function | Behaviour |
|----------|-----------|
| [`mountZoomReset()`](src/pageKit.ts) | Returns a zoomed page to its normal size once the zoom settles and no pinch is in progress, by briefly changing the viewport meta element. |
| [`mountBackGuard({ marker, blocked? })`](src/pageKit.ts) | Absorbs a back navigation with an extra history entry and calls `blocked`. `armed` tells whether the next one will be absorbed. |
| [`mountEdgeSwipeGuard({ owns, edgePx? })`](src/pageKit.ts) | Prevents the default of touches that begin within `edgePx` (24) of either side of the screen on elements `owns` accepts, where iOS Safari starts its back and forward swipes. |

- **The back guard has gaps.** It adds its entry on the player's press or key, since browsers skip entries added without
  one. The page is unguarded after mounting, unless it is still on an entry that an earlier guard left, and after each
  absorbed back, until the player acts.
- **Guarded edge touches produce no click.** Accept only surfaces driven by pointer or touch events and reject buttons on them.
- **The zoom reset is best effort.** iOS Safari occasionally keeps the zoom until the player pinches again.
- **Zooming helps some players read.** Mount the zoom reset for the match and dispose of it on pages with text.

See [Keep the browser from interrupting a match](../../docs/rts-integration.md#keep-the-browser-from-interrupting-a-match) for wiring.

## Camera control

### Concepts

- The camera stays in the game, behind a `CameraRig`: its position `x`, `y`, `zoom`, optional `yaw` and `pitch`, the view size `width`, `height`, `toWorld(sx, sy)` (the ground under a screen position) and an optional `clamp()` (the game's bounds, called after every change). Moving `x`, `y` by `dx`, `dy` must shift every `toWorld` result by the same; the rig may zoom, turn and tilt about any pivot, since the controller keeps its anchors itself. `toWorld` must also vary smoothly with the screen position, since the controller moves the camera by differences involving its results: a picking function that hits the first surface along the view ray (walls, roofs, bridge decks) makes panning stall or reverse over them. A horizontal plane through the camera's look-at point is the usual choice. A fixed top-down camera and a turning, tilting 3D one work alike.
- Screen coordinates are the rig's (canvas pixels, usually); every position passed to the controller, the pointer positions given to `GestureRecognizer` included, must be in them. World coordinates are whatever `toWorld` returns. Times are in seconds.
- The game keeps key bindings, control styling and placement, which units can be followed and what the player may see, and calls the controller's actions from its own keys and controls. Turning and tilting apply only when the `rotate` and `tilt` options enable them.

### `CameraController`

`new CameraController(rig, options?)`.

| Action | What it does |
|--------|--------------|
| `pan(dx, dy)` | Move the view by a screen offset, like scrolling a page. Ends following. |
| `grab(x0, y0, x1, y1)` | Drag the ground: the point under `x0`, `y0` comes under `x1`, `y1`. Ends following. |
| `zoomAt(x, y, factor)`, `zoomCenter(factor)` | Zoom about a screen point (the ground under it stays) or the centre. While following, about the centre. |
| `zoomFraction`, `setZoomFraction(f)` | The zoom on a logarithmic 0–1 slider over `minZoom`–`maxZoom`; setting it zooms about the centre. |
| `turn(rad)`, `tilt(rad)` | Turn (positive turns the ground clockwise on screen) or tilt about the centre. |
| `orbit(dx, dy)` | An orbit drag: right turns by `−dx × orbitTurn` (the camera swings right), down tilts by `dy × orbitTilt`. |
| `pressTurn(dir)`, `releaseTurn(dir)` | A turn key or button: turns at `turnSpeed` while held; released within `turnTapTime` it completes a `turnStep` turn, easing in. Two quick taps make two steps. |
| `reset(smooth?)` | Restore the enabled home angles about the view centre. `reset()` and `reset(false)` act immediately. `reset(true)` eases both axes in `update(dt)`, taking the shortest turn to an equivalent home yaw. |
| `pinchStart()`, `pinch(step)`, `pinchEnd()` | A finger pinch as reported by `GestureHandlers`. By default the camera pans, zooms and optionally twists about the moving midpoint. |
| `trackpadPinchStart()`, `trackpadPinchChange(scale, x, y)`, `trackpadPinchEnd()` | Safari's trackpad pinch (`gesturestart` / `gesturechange` / `gestureend`), zooming about `x`, `y`. |
| `wheel(e, x, y, now, motion?)` | A wheel event (`WheelInput`): with Ctrl (a trackpad pinch) zooms at the pointer, a mouse wheel zooms at the pointer, a trackpad scroll pans, with Alt orbits. Optional `motion` converts trackpad pan and orbit deltas from CSS pixels to rig units. Returns the `WheelAction` taken (`'ignored'` when another pinch source drives). |
| `hoverAt(x, y, pressed?)`, `leave(x, y, mx, my)`, `hoverEnd()` | The mouse, for edge scrolling: where it is (a button down pauses scrolling), that it left the page last moving `mx`, `my` (keep scrolling that way, see `exitDirection`), that it is gone. |
| `holdPan(source, x, y)` | A held pan from one source (`'keys'`, `'stick'`, …): a direction in screen axes, 1 long at full push. Sources add up; `0, 0` releases one. |
| `holdZoom(dir)` | Held zoom about the centre: 1 in, −1 out, 0 stop. |
| `focus(x, y)`, `focusOn(xs, ys, list, radius)` | Centre a world point, or the densest cluster of a group of units (`false`, nothing moved, for an empty list). Ends following. |
| `follow(target)`, `stopFollow()`, `following` | Follow the point `target()` returns each update. |
| `update(dt, { edge? })` | Apply held pans and zoom, edge scrolling, turn keys and easing, and following; call once a frame. `edge: false` pauses edge scrolling (a dialog is open, the game is dragging something). |
| `release()` | Drop all input in progress (the window lost focus, the layout changed); following and the camera are kept. |

| Property | Meaning |
|----------|---------|
| `edgeScroll` | Whether the mouse at the edge scrolls (default true). |
| `panSpeed` | Held pans' and edge scrolling's speed, as the option (below); writable, for a player's scroll speed setting. |
| `twist` | Whether twisting two fingers turns the camera when `rotate` is on (default true): a touch scheme may twist, one where fingers only pan and zoom may not. |
| `rotates`, `tilts`, `minZoom`, `maxZoom` | The options as set. |

`CameraOptions`:

| Option | Default | Meaning |
|--------|---------|---------|
| `rotate`, `tilt` | false | Whether the camera turns (`yaw`) and tilts (`pitch`). |
| `minZoom`, `maxZoom` | 0.25, 4 | Zoom range. |
| `panSpeed` | one view height a second | Speed of held pans (keys, joystick) and edge scrolling at full push, in screen units a second: a number, or `(width, height) => number`, read each `update`, so the speed follows the view's size (`(w, h) => 1.5 * h` is one and a half view heights a second at any window size or pixel ratio). Keys, joystick and edge share it: pass `holdPan` directions unscaled. |
| `wheelZoomRate` | 0.0015 | Mouse wheel: zoom × `exp(−deltaY × rate)`, deltas in pixels. |
| `pinchWheelRate` | 0.01 | Ctrl+wheel, each event's delta capped at ±50. |
| `pinchMode` | `'combined'` | Combine pan, zoom and turn, or choose `'exclusive'` to lock each pair to one action. |
| `pinchSlop` | 6 | Screen units each finger and the dominant motion must exceed before an exclusive pinch locks. |
| `zoomSpeed` | 1.5 | Held zoom: zoom × `exp(zoomSpeed)` a second. |
| `turnSpeed`, `turnTapTime`, `turnStep` | 1.5, 0.25, π/4 | Turn keys: radians a second, the tap time in seconds, the tap's turn. |
| `orbitTurn`, `orbitTilt` | 0.006, 0.004 | Radians per screen unit of an orbit drag. |
| `followRate` | 4 | Following closes `1 − exp(−followRate × dt)` of the gap each update. |
| `followBreak` | 10 | Screen units a pinch's midpoint may drift from where the pinch began before it counts as panning. |
| `edgeZone`, `exitBand` | `EDGE_ZONE` 6, `EXIT_BAND` 64 | See `edgeSpeed` and `exitDirection`. |
| `wheelBurstGap` | `WHEEL_BURST_GAP` 0.3 | See `WheelClassifier`. |
| `homeYaw`, `homePitch` | the rig's at construction | What `reset()` returns to. |
| `fingersDown()` | a finger pinch is in progress | Whether fingers are on the screen; pass `() => gestures.active`. |
| `onFollowEnd(reason)` | — | Following ended: `FollowEnd` is `'moved'`, `'lost'` or `'stopped'`. |

Rules:

- **One source per pinch.** Fingers first, then Safari's trackpad pinch events, then Ctrl+wheel; a lower source is ignored while a higher one is in progress, and trackpad pinches and Ctrl+wheel are ignored while `fingersDown()`. Safari reports a finger pinch both as pointer events and as gesture events; only one applies.
- **Following.** Pure zooms and turns keep following, about the centre, so the target stays there. Panning (keys, edge, joystick, trackpad scroll, grabs, a pinch that allows panning and whose midpoint drifts more than `followBreak` over the whole pinch) or focusing ends it with `onFollowEnd('moved')`; the target returning `null` ends it with `'lost'`. Following another target replaces the current one without an end.
- **Edge scrolling is for the mouse only.** Pass `hoverAt` only mouse positions, and call `hoverEnd` when a finger or pen takes over, so a finger lifted at the edge does not scroll.
- **Reset.** Either mode cancels held turns and unfinished taps. During a smooth reset the yaw can finish a whole number of turns away from `homeYaw`. A new turn, tilt, twist or turn key takes over from the current orientation. Calling `release()` stops the easing. Reset keeps the zoom and following.
- **Fixed orientation.** Without `rotate` and `tilt`, `yaw` and `pitch` are never written (only read once, for the default home orientation); turn keys, orbits and twisting do nothing, while pinches still zoom and pan about the fingers.

### Choosing how two fingers move the camera

```ts
const camera = new CameraController(rig, { pinchMode: 'exclusive', rotate: true });
```

Pass this camera to `mountBattlefield` or keep the [gesture handlers](#gestures) above.
If you track the pair yourself, call `camera.pinchStart()` once when it forms,
`camera.pinch(pinchStep(a0, b0, a1, b1))` for each move and `camera.pinchEnd()` when it breaks or is cancelled.
Keep the same pointer order across steps.

In `'exclusive'` mode the camera waits for both fingers to move beyond `pinchSlop` from their starting
positions. It compares midpoint travel (pan), half the change in spacing (zoom) and arc length at
the starting radius (turn). A turn requires at least 0.04 radians. Once the largest motion exceeds
`pinchSlop`, the camera applies it from the start and ignores the other two until the pair breaks
or you call `release()`.

A pan follows the moving midpoint. A zoom or turn keeps the starting midpoint fixed, or the view
centre while following, so drift cannot break the follow. For example, spreading the fingers first
locks zoom even if they twist later. Lift a finger and touch again to choose another action.

Use the default `'combined'` to mix motions or keep one finger stationary. In both modes, turning
requires `rotate: true` and `camera.twist` (on by default). Trackpad and wheel controls are unchanged.

### Browser adapter

`attachCamera(element, camera, options)` from `@pocketrts/input/browser` wires the browser events the controller can take directly, and returns a function that removes every listener. Its parameter types name only the members it uses, so the camera adapter can be used without DOM types. In browsers pass the real canvas and `window`.

| It handles | As |
|------------|----|
| `wheel` that `wheelAt` places (by default, targeting the element) | `camera.wheel` there; the page does not scroll. Other wheels (a panel's list) scroll as usual; Ctrl+wheel anywhere is kept from zooming the page. |
| Safari's `gesturestart` / `gesturechange` / `gestureend` | A trackpad pinch that `pinchAt` takes (by default, one that began targeting the element) zooms where it says (by default, at the mouse); anywhere, the page does not zoom. |
| Mouse movement, presses and releases over the element's box (panels laid over it included) | `hoverAt`, pressed while a button is down, so edge scrolling resumes as soon as the last button comes up; outside the box, and on a mouse `pointercancel` (a native drag starting) until the next move, `hoverEnd`. Leaving the page from inside the box: `leave` with the last move's direction. Edge scrolling thus runs at the element's edges, which are the page's when the element fills the window. |
| Finger and pen pointers, and the mouse events WebKit sends after a touch (`InputKindTracker.mouseIgnored`) | `hoverEnd`. |
| Middle-button drags on the element | `orbit`, or `grab` with Shift or when the camera neither turns nor tilts. A missed up ends the drag at the next move without the button. |
| `blur` | `release`. |

`BrowserCameraOptions`:

| Option | Meaning |
|--------|---------|
| `window` | Where page-wide listeners go (required): usually `window`. |
| `toScreen(clientX, clientY)` | Convert client positions and trackpad pan and orbit deltas to the rig's screen coordinates. Default: relative to the element's bounding box, scaled from its CSS size to the rig's `width` and `height`. |
| `middleDrag` | Whether middle-button drags drive the camera (default true). A game that sends the mouse to `GestureRecognizer` (a mobile layout) must leave `button === 1` out of it. |
| `now()` | Seconds (default `performance.now() / 1000`). |
| `wheelAt(e)` | Where a wheel event acts on the camera: the screen position to zoom about, or `null` to leave it to the page (over a panel, a dialog open). Default: events targeting the element (or inside it, when it has `contains`), at `toScreen` of the event's position. |
| `pinchAt(e, mouse)` | Whether a Safari trackpad pinch acts on the camera and where: asked at `gesturestart` (`null`: not the camera's) and at each `gesturechange` of a pinch it took (the point to zoom about; `null` skips the step). `mouse` is the mouse's last position on the view, or `null`. Default: pinches that begin targeting the element, at the mouse. |

Under pointer lock every event targets the locked element and the mouse's client position stays put. A game drawing its own cursor passes a `toScreen` that returns that cursor's screen position (so edge scrolling follows it; update the cursor in a capturing `pointermove` listener added before `attachCamera`, so it is current when the adapter asks), and a `wheelAt` and `pinchAt` that return the cursor's position over the view and `null` over its panels.

Keys, on-screen controls, finger gestures and the minimap stay with the game, which calls the controller for them.

### Helpers

| Export | Role |
|--------|------|
| `WheelSample`, `looksLikeTrackpad(e)`, `WheelClassifier` | Whether one wheel event looks like a trackpad; a burst's kind (`classify(e, now)`), kept a trackpad through an inertial tail. |
| `wheelPixels(e, pageSize)`, `WHEEL_LINE`, `WHEEL_BURST_GAP` | Line and page deltas in pixels (33 a line); seconds between bursts (0.3). |
| `edgeSpeed(v, zone?)`, `exitDirection(x, y, mx, my, w, h, band?, zone?)`, `EDGE_ZONE`, `EXIT_BAND` | Edge scroll speed, 0.5 to 1, by distance from the edge; which way the mouse left the page, or `null`. |
| `clusterCenter(xs, ys, list, radius, cap?)` | The centroid of a group's densest cluster, or `null` for an empty list. |
| `zoomToFraction(zoom, min, max)`, `fractionToZoom(f, min, max)` | Zoom slider position, logarithmic. |
| `stickVector(dx, dy, radius, dead?, curve?)`, `STICK_DEAD`, `STICK_CURVE` | A joystick's reading with a dead zone (0.12) and a curve (1.5). |
| `Layout`, `LayoutChoice`, `resolveLayout(choice, touchFirst)` | `desktop` or `mobile`: the player's choice, or for `auto` whatever the game counts as touch-first. |
| `usesGestures(layout, pointerType)` | Whether a pointer goes to `GestureRecognizer`: every pointer on a mobile layout, fingers only on a desktop one. |
| `InputKind`, `InputKindTracker`, `MOUSE_SWITCH_PX`, `MOUSE_COMPAT_TIME`, `MOUSE_TRAVEL_GAP` | The last input kind (`mouse` or `touch`), for hints: fingers and pens switch at once, the mouse after 30 px of travel, and mouse events within 0.8 s of a finger are the finger's (`mouseIgnored(now)`). |

### Usage

```ts
import { CameraController, GestureRecognizer, resolveLayout, usesGestures } from '@pocketrts/input';
import { attachCamera } from '@pocketrts/input/browser';

const camera = new CameraController(rig, {
  rotate: true,
  tilt: true,
  fingersDown: () => gestures.active,
  onFollowEnd: () => hud.showFollowing(false),
});
const gestures = new GestureRecognizer({
  tap: (x, y) => issueTap(x, y),
  pinchStart: () => camera.pinchStart(),
  pinch: s => camera.pinch(s),
  pinchEnd: () => camera.pinchEnd(),
});
const detach = attachCamera(canvas, camera, { window });

// Keys, joystick and controls are the game's: it calls the controller's actions
const layout = resolveLayout(setting, matchMedia('(pointer: coarse) and (orientation: portrait)').matches);
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 1 && usesGestures(layout, e.pointerType)) gestures.down(e.pointerId, ...at(e));
});
zoomSlider.oninput = () => camera.setZoomFraction(zoomSlider.valueAsNumber);
minimap.onclick = e => camera.focus(...minimapToWorld(e));
function frame(dt: number) {
  camera.holdPan('keys', (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0), (keys.has('s') ? 1 : 0) - (keys.has('w') ? 1 : 0));
  camera.holdPan('stick', stick.x, stick.y);
  camera.update(dt, { edge: layout === 'desktop' && !dialogOpen });
}
```

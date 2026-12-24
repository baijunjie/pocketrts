# @pocketrts/input-demo

Select blue drones on the [flight map](src/main.ts), send them to open ground and follow their routes on the radar.

- Click or tap a drone. Drag a box with the mouse or hold a finger still for 400 ms before dragging.
  Use Shift or **Add / remove** to toggle individual drones or the contents of a box.
- Tap open ground or right-click to order a flight. Without a selection this places a flag.
  The map and radar show each route. A new order redirects the selected drones.
- Select drones and turn on **Aim flight**. Drag from the landing spot toward the desired heading.
  With the map focused, Shift + an arrow key lands the drones at the crosshair facing that direction.
- Pan by dragging with one finger, the middle mouse button or Space on a focused map.
  Scroll, pinch or use **+** and **−** to zoom. Twist or use **Turn** to rotate.
  **Reset view** returns to the starting camera, easing the turn unless reduced motion is requested.
  **Restart drill** also clears orders, selection and the flag and returns all drones to their starting places.
- With the map focused, 1–6 select a drone, A selects all, Escape cancels an active gesture or clears
  the selection, arrows pan, Enter orders a flight to the crosshair and Home resets the camera.
- Click the radar to recenter, right-click or tap to order, or hold to pan. With radar focus, arrows
  move the flag (Shift for fine movement) and Enter centers on it. Moving the flag leaves flights in progress
  bound to their original destinations.

The [input package](../../packages/input) provides `BattlefieldInput` and `mountBattlefield` for gesture
intents and browser input, `CameraController` for camera motion, and `mountMinimap` for the Canvas radar.
The demo supplies the [map projection](src/view.ts), SVG artwork, hit tests and [flight animation](src/flight.ts).
[`src/main.ts`](src/main.ts) maps **Aim flight** drags and keyboard input to landing orders, and
[`src/flight.ts`](src/flight.ts) applies the requested heading on arrival.

## Camera pad

Below the map, push the stick to pan, tap a turn arrow for 45° or hold it to keep turning, tap the compass to point north
up, and drag the slider or tap its **+** and **−** to zoom. Tap **Find squad** to center the selected drones, or all of
them without a selection. Hold it to follow them. The controls work together under several fingers. The buttons take Enter and Space, and the
slider takes arrows, Home and End.

[`src/pad.ts`](src/pad.ts) exports `mountPad`, which binds the pad's elements to the camera with
`@pocketrts/input/controls/kit`. **Remove kits** disposes it with the deck.

## Flight deck and mouse controls

Open **Flight offers** or right-click a card. Hold **West pad** with a pointer or Space until the live fares change. Release to fly at the displayed price. Slide outside the panel to cancel a pointer press, or press Escape to return to the trigger. **Restart drill** resets the fuel and receipt.

- [`src/deck.ts`](src/deck.ts) exports `mountDeck`, which binds the drone cards, tooltip and scroll controllers,
  the menu behind **Flight offers**, and the optional pointer lock and cursor. The page supplies selection, flight orders and the drop projection.
- [`src/main.ts`](src/main.ts) wires the deck to the battlefield, camera and radar, and owns removing and
  restoring the controllers.
- [`index.html`](index.html) supplies the controls and the standalone link for embedded views.

Try the [standalone flight map](https://pocketrts.com/demos/input/) to use mouse lock from its own tab.
The cards also work with the regular pointer, keyboard and touch.

## One HUD, any screen

Resize the frame as if it were the device to see a sample HUD scale down as a whole, then tap its map.

[`src/fitting.ts`](src/fitting.ts) exports `mountFitting`, which scales the HUD with `mountHudScaling` and places the marker
with `elementFrame` from `@pocketrts/input/hud/kit`. [`src/main.ts`](src/main.ts) mounts and disposes it.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/input-demo dev` there and open the URL Vite prints (default `http://localhost:5186/`).

- `pnpm --filter @pocketrts/input-demo test` checks flight progress, redirection, destination feedback and map projection.
- `pnpm --filter @pocketrts/input-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/input-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/input-demo preview` serves the static build locally.

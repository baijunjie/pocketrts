# @pocketrts/input-demo

Try the [`@pocketrts/input`](../../packages/input) gesture recognizer on a tactical map. [`apps/input-demo/src/main.ts`](src/main.ts) passes pointer events to `GestureRecognizer` and applies its callbacks to the SVG map.

1. Tap or click to place the flag and read its coordinates.
2. Drag to pan. The flag stays at the same map coordinates.
3. Pinch with two fingers to zoom around their midpoint, or use **+** and **−** to zoom around the center. **Reset view** restores the initial view.

For keyboard control, focus the map, pan with the arrow keys and press Enter to place the flag at the center.

The Canvas radar uses `mountMinimap` from `@pocketrts/input/minimap/kit`. Click to recenter, right-click or tap to order, or hold to pan. With the radar focused, move the flag with the arrow keys and press Enter to center on it. For projection alone, use `Minimap` from `@pocketrts/input/minimap/core`.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/input-demo dev` there and open the URL Vite prints (default `http://localhost:5186/`).

- `pnpm --filter @pocketrts/input-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/input-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/input-demo preview` serves the static build locally.

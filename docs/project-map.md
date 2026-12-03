# Project map

Where the code lives and what each part is for. pnpm workspace (`pnpm-workspace.yaml`): deployable applications under `apps/`, shared libraries under `packages/`.

## Applications

| Module | Responsibility |
|---|---|
| [`apps/homepage/`](../apps/homepage/README.md) | Nuxt site `@pocketrts/homepage` publishes the localized game homepage, package catalog, agent-readable copies, and all four workspace demos to GitHub Pages. |
| [`apps/signal/`](../apps/signal/README.md) | Signaling service `@pocketrts/signal` manages per-game lobbies, room lists, room codes and WebRTC handshakes, with separate Node and Cloudflare Workers entry points. |
| [`apps/netplay-demo/`](../apps/netplay-demo/README.md) | Vite playground for `@pocketrts/net`, with two players in one tab and a standalone entry point for each client. |
| [`apps/lockstep-demo/`](../apps/lockstep-demo/README.md) | Static Vite page `@pocketrts/lockstep-demo` (port 5183) showing `@pocketrts/lockstep`: three simulated players on an in-memory network, no server. `src/sim.ts` is the network, the stand-in room layer and every package call, `src/world.ts` the deterministic world, `src/main.ts` the page. |
| [`apps/grid-demo/`](../apps/grid-demo/README.md) | Static Vite page `@pocketrts/grid-demo` (port 5181) showing `@pocketrts/grid` on editable maps and a fixed diagonal crossing. `src/map.ts` owns the grid and preset maps, `src/crossing.ts` the passage geometry, `src/sim.ts` the army (orders, driving the package's march system, goal fitting, walking rules), and `src/main.ts` the controls, drawing and loop. |
| [`apps/determinism-demo/`](../apps/determinism-demo/README.md) | Static Vite page `@pocketrts/determinism-demo` (port 5182) showing `@pocketrts/determinism`: math fingerprint, replay checksums, noise, codec and source check, all in `src/main.ts`. |

The four demo apps import their shared page layout, colors, typography, and focus styles from [`apps/demo-theme.css`](../apps/demo-theme.css).

[`apps/brand.json`](../apps/brand.json) defines the canonical brand name and its localized variants. The homepage, netplay demo, and lockstep demo read this configuration.

## Packages

| Module | Responsibility |
|---|---|
| [`packages/net/`](../packages/net/README.md) | `@pocketrts/net` provides the shared signaling protocol, the signaling client, optional browser verification, peer-to-peer room sessions, named channels and host-authoritative state. |
| [`packages/lockstep/`](../packages/lockstep/README.md) | `@pocketrts/lockstep`, optional deterministic lockstep turn scheduler (`src/lockstep.ts`) with a typed command queue (`src/queue.ts`) and base64 text helpers for binary commands (`src/text.ts`: `bytesToText` / `textToBytes`); no runtime dependencies. |
| [`packages/determinism/`](../packages/determinism/README.md) | `@pocketrts/determinism`, building blocks for deterministic simulations; no runtime dependencies. One file per concern in `src/`: cross-engine math (`dmath.ts`, exported as the `dmath` namespace), seeded random and noise (`random.ts`), `smooth` (`ease.ts`), state checksums (`checksum.ts`), a binary codec (`bytes.ts`), a source check for engine-dependent calls (`guard.ts`) and a math fingerprint (`fingerprint.ts`). |
| [`packages/grid/`](../packages/grid/README.md) | `@pocketrts/grid`, grid algorithms for RTS games, depending on `@pocketrts/determinism`. One file per concern in `src/`: direction tables (`dirs.ts`), budgeted flow fields (`flowfield.ts`), bounded local A* (`localpath.ts`), float-cost A* within an area (`costpath.ts`), 4-connected regions (`regions.ts`), line reach, nearest cell and distance fields (`cells.ts`), bucket grid (`buckets.ts`), field of view (`vision.ts`), polygons (`polygon.ts`), 8-connected wall chains (`chain.ts`), formations: line, column, wedge, loose (`formation.ts`) and the column march system: its types and rule values (`marchTypes.ts`), creating, updating and steering a march (`march.ts`), ranks and members (`marchSlots.ts`), the trail (`marchTrail.ts`), narrow places (`marchChoke.ts`) and a ready-made ground for a plain grid (`marchGround.ts`). |
| [`packages/units/`](../packages/units/README.md) | `@pocketrts/units`, unit references that survive slot reuse (`src/refs.ts`) and one player's selection and control groups (`src/selection.ts`); no runtime dependencies. |
| [`packages/input/`](../packages/input/README.md) | `@pocketrts/input`, DOM-free input handling driven by pointer ids and positions; no runtime dependencies. Gestures: the recognizer for taps, single-pointer drags and two-pointer pinches (`src/gestures.ts`), the pinch step math (`src/pinch.ts`) and the `Point` type (`src/point.ts`). Camera control: `CameraController` over a game-supplied `CameraRig` (`src/camera.ts`), with its helpers split by concern: wheel and trackpad classification (`src/wheel.ts`), edge scrolling (`src/edge.ts`), focus point of a unit cluster (`src/focus.ts`), zoom slider and joystick mapping (`src/controls.ts`), and layout resolution, pointer routing and the mouse-or-touch input kind tracker (`src/devices.ts`). The optional browser wiring `attachCamera` (`src/browser.ts`) is not exported from the main entry and is imported as `@pocketrts/input/browser`. |
| [`packages/sync/`](../packages/sync/README.md) | `@pocketrts/sync`, delta snapshots of the state fields a game declares and a simulation Worker session; no runtime dependencies. In `src/`: the field declaration (`schema.ts`: `defineSync`), the snapshot writer and replica (`snapshot.ts`), a fixed-size record queue (`queue.ts`), the simulation's end of a session (`host.ts`: `SimRules`, `SimHost`), how host and client connect (`transport.ts`: `serveSim`, `LocalTransport`) and the main thread's end (`client.ts`: `SimClient`); `equal.ts` and `typed.ts` are internal helpers. |

## Workspace root

- `package.json` and `pnpm-workspace.yaml`: workspace definition (`apps/*`, `packages/*`); most root scripts run a script across all packages or forward to `apps/homepage`; `publish:packages` instead runs `scripts/publish-packages.mjs`.
- `scripts/publish-packages.mjs`: publishes the seven npm packages (`@pocketrts/net`, `@pocketrts/lockstep`, `@pocketrts/determinism`, `@pocketrts/grid`, `@pocketrts/units`, `@pocketrts/input`, `@pocketrts/sync`) to npm in the order of its `PACKAGES` list, which puts a package after the workspace packages it depends on (root script `pnpm publish:packages`, optional `--dry-run`). It checks that a package's workspace dependencies are on npm or published in the same run, and builds them before packing. It is the only file under the root `scripts/`; the per-app `apps/netplay-demo/scripts/` is separate.
- `tsconfig.base.json` and `vitest.shared.ts`: shared TypeScript and Vitest settings of the libraries; both enable the `@pocketrts/source` export condition so workspace packages resolve each other's `src/` without a build.
- `.github/workflows/pages.yml`: builds `apps/homepage` and publishes it to GitHub Pages on pushes to `main`. No other workflow exists.
- `packages/net/tests/fakes.ts` imports `apps/signal/src/core.ts` by relative path, so `packages/net` tests run against the real signaling core.

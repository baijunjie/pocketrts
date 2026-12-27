# Pocket RTS

Pocket RTS provides open-source TypeScript libraries for building real-time strategy games in the browser. You can add touch controls to an existing game, move an army through a narrow pass, or keep a multiplayer match in sync. Install only the packages you need. Each works independently of the other Pocket RTS packages.

This repository also hosts the [official website](https://pocketrts.com/), [interactive demos](https://pocketrts.com/packages/) and [WebRTC signaling service](apps/signal/README.md).

Looking for a game to play? [Browse the Pocket RTS games](https://pocketrts.com/#games).

## Quick start

To choose the same starting resources in a match and its replay, install the deterministic simulation package in your game.

```sh
pnpm add @pocketrts/determinism
```

```ts
import { RNG } from '@pocketrts/determinism';

function startingResources(seed: number) {
  const rng = new RNG(seed);
  return { wood: rng.int(50, 100), gold: rng.int(10, 30) };
}

console.log(startingResources(42));
```

Save the seed with the replay. With the same package version and sequence of calls, the same seed gives you the same amounts. [Try two replays side by side](https://pocketrts.com/demos/determinism/).

## Choose a package

| What you want to do | Package documentation | Try it in your browser |
| --- | --- | --- |
| Find or host rooms, join by code and exchange messages over WebRTC. | [@pocketrts/net](packages/net/README.md) | [Recover a seat or try two real WebRTC clients](https://pocketrts.com/demos/netplay/) |
| Run a match in lockstep, detect disagreements and help reconnecting players catch up. | [@pocketrts/lockstep](packages/lockstep/README.md) | [Disconnect, catch up and verify a return](https://pocketrts.com/demos/lockstep/) |
| Reproduce random sequences and weather from a seed, sample daylight and compare simulation checksums. | [@pocketrts/determinism](packages/determinism/README.md) | [Compare two replays](https://pocketrts.com/demos/determinism/) |
| Generate maps, find paths, move units in formation and resolve collisions with walls. | [@pocketrts/grid](packages/grid/README.md) | [March an army across a map](https://pocketrts.com/demos/grid/) |
| Select units, queue orders, acquire targets, time attacks and resolve projectiles. | [@pocketrts/units](packages/units/README.md) | [Save and recall a squad](https://pocketrts.com/demos/units/) |
| Handle gestures, camera and minimap controls, scale the HUD and guard against accidental back navigation. | [@pocketrts/input](packages/input/README.md) | [Box-select drones and send them across the map](https://pocketrts.com/demos/input/) |
| Run a simulation in a Web Worker, send delta snapshots and restore complete saves from the same build. | [@pocketrts/sync](packages/sync/README.md) | [Compare snapshots and restore a saved map](https://pocketrts.com/demos/sync/) |
| Batch animated units, scenery and sprites in Three.js, cache unit portraits and pool effects. | [@pocketrts/three](packages/three/README.md) | [Pick a unit, change detail and rebuild the scene](https://pocketrts.com/demos/three/) |
| Combine nearby sounds, pan them relative to a listener and limit simultaneous voices. | [@pocketrts/audio](packages/audio/README.md) | [Mix drums and a signal](https://pocketrts.com/demos/audio/) |
| Run headless simulation batches across Node processes and compare paired samples. | [@pocketrts/measure](packages/measure/README.md) | [Compare two couriers on the same routes](https://pocketrts.com/demos/measure/) |

## Choose Core or Kit

Some packages offer two ways to use the same features. Import **Core** to run the operations in your own loop or **Kit** to let the library manage resources and cleanup. Both come in the same package. The [package catalog](https://pocketrts.com/packages/) lists Kit entry points alongside their Core counterparts where available.

| Task | Core | Kit |
| --- | --- | --- |
| Play audio | `@pocketrts/audio/core` · schedule voices | `@pocketrts/audio/kit` · manage Web Audio playback |
| Command units | `@pocketrts/input/battlefield/core` · interpret pointer samples | `@pocketrts/input/battlefield/kit` · manage captures, holds and cancellation |
| Draw a battlefield | `@pocketrts/three/scene/core` · batch scenery | `@pocketrts/three/scene/kit` · own batches, detail changes and picking |
| Run a lobby | `@pocketrts/net/lobby/core` · reduce a request | `@pocketrts/net/lobby/kit` · synchronize a room and verify returning players |

See the [RTS integration examples](docs/rts-integration.md) for independent imports, game-owned rules and recovery.

To add multiplayer to an existing game, start with the [netplay integration guide](docs/netplay/integration-guide.md). It walks through joining a room, exchanging game messages, and choosing whether your game needs lockstep.

## Work on the project

Use Node.js 22.x (22.22.3 or later) and pnpm 10.33.2. From the repository root, install dependencies and start the website with its demos.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by the server. The [website README](apps/homepage/README.md) explains how to run a single demo with live updates. The [project map](docs/project-map.md) lists all packages and apps.

The website publishes the demos in `apps/*-demo`. In the [grid demo](apps/grid-demo/README.md), you give an army orders. The separate [march lab](apps/march-lab/README.md) runs scripted orders for regression tests and lets you replay them step by step to inspect stalls, overlaps and movement through narrow passages. Run it locally with `pnpm --filter @pocketrts/march-lab dev`.

## License

All ten public packages under [`packages/`](packages/) use the MIT License. Each includes its own `LICENSE` file.

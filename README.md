# Pocket RTS

Pocket RTS makes mobile-friendly real-time strategy games. If you're building a browser game, you can use our TypeScript packages for multiplayer, deterministic simulation, unit movement, unit selection, and drawing animated armies in Three.js. Each package has an [interactive demo](https://pocketrts.com/packages/).

Looking for a game to play? [Browse the Pocket RTS games](https://pocketrts.com/#games).

## Choose a package

| What you want to do | Package documentation | Try it in your browser |
| --- | --- | --- |
| Let players host a room, join by code, and exchange messages over WebRTC. | [@pocketrts/net](packages/net/README.md) | [Recover a seat or try two real WebRTC clients](https://pocketrts.com/demos/netplay/) |
| Advance a multiplayer simulation in lockstep and detect when peers disagree. | [@pocketrts/lockstep](packages/lockstep/README.md) | [Disconnect, catch up and verify a return](https://pocketrts.com/demos/lockstep/) |
| Reproduce random sequences and weather from a seed, sample daylight and compare simulation checksums. | [@pocketrts/determinism](packages/determinism/README.md) | [Compare two replays](https://pocketrts.com/demos/determinism/) |
| Find paths on a grid and move groups of units through narrow passages in formation. | [@pocketrts/grid](packages/grid/README.md) | [March an army across a map](https://pocketrts.com/demos/grid/) |
| Select units, queue orders, acquire targets, time attacks and resolve projectiles. | [@pocketrts/units](packages/units/README.md) | [Save and recall a squad](https://pocketrts.com/demos/units/) |
| Handle gestures, touch controls, minimap input and camera movement. | [@pocketrts/input](packages/input/README.md) | [Box-select drones and send them across the map](https://pocketrts.com/demos/input/) |
| Run the simulation in a Web Worker and keep a replica on the main thread in step with delta snapshots. | [@pocketrts/sync](packages/sync/README.md) | [Compare full and incremental snapshots](https://pocketrts.com/demos/sync/) |
| Batch animated units, scenery and sprites in Three.js, cache unit portraits and pool effects. | [@pocketrts/three](packages/three/README.md) | [Pick a unit, change detail and rebuild the scene](https://pocketrts.com/demos/three/) |
| Combine nearby sounds, pan them relative to a listener and limit simultaneous voices. | [@pocketrts/audio](packages/audio/README.md) | [Mix drums and a signal](https://pocketrts.com/demos/audio/) |
| Run headless simulation batches across Node processes and compare paired samples. | [@pocketrts/measure](packages/measure/README.md) | [Compare two couriers on the same routes](https://pocketrts.com/demos/measure/) |

## Choose Core or Kit

Install the package once. **Core** gives you operations to combine in your own loop.
**Kit** manages the common lifecycle. Both use the same underlying implementation.
Previously published import paths remain available.

| Task | Core | Kit |
| --- | --- | --- |
| Measure in Node.js | `@pocketrts/measure/core` · run a batch | `@pocketrts/measure/kit` · reuse a process pool |
| Play audio | `@pocketrts/audio/core` · schedule voices | `@pocketrts/audio/kit` · manage Web Audio playback |
| Command units | `@pocketrts/input/battlefield/core` · interpret pointer samples | `@pocketrts/input/battlefield/kit` · manage captures, holds and cancellation |
| Draw a battlefield | `@pocketrts/three/scene/core` · batch scenery | `@pocketrts/three/scene/kit` · own batches, detail changes and picking |
| Draw sprites | `@pocketrts/three/sprites/core` · pack an atlas and fill batches | `@pocketrts/three/sprites/kit` · own the atlas and its layers |
| Show unit portraits | `@pocketrts/three/portraits/core` · draw offscreen and cache | `@pocketrts/three/portraits/kit` · get canvases on demand or when idle |
| Recover a match | `@pocketrts/lockstep/core` · schedule turns | `@pocketrts/lockstep/kit` · drive a simulation through disconnection and verified return |
| Move the camera on a touchscreen | `@pocketrts/input/controls/core` · read a stick, slider or press | `@pocketrts/input/controls/kit` · bind controls to your elements |
| Show a minimap | `@pocketrts/input/minimap/core` · project coordinates | `@pocketrts/input/minimap/kit` · mount an interactive canvas |
| Run a lobby | `@pocketrts/net/lobby/core` · reduce a request | `@pocketrts/net/lobby/kit` · synchronize a room and verify returning players |

See the [RTS integration examples](docs/rts-integration.md) for independent imports, game-owned rules and recovery.

To add multiplayer to an existing game, start with the [netplay integration guide](docs/netplay/integration-guide.md). It walks through joining a room, exchanging game messages, and choosing whether your game needs lockstep.

## Work on the project

The [project map](docs/project-map.md) points to the packages, demos, and signaling service. To run the website and demos locally, follow the [website README](apps/homepage/README.md).

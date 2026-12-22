# Pocket RTS

Pocket RTS makes mobile-friendly real-time strategy games. If you're building a browser game, you can use our TypeScript packages for multiplayer, deterministic simulation, unit movement, unit selection, and drawing animated armies in Three.js. Most packages have a [playable demo](https://pocketrts.com/packages/).

Looking for a game to play? [Browse the Pocket RTS games](https://pocketrts.com/#games).

## Choose a package

| What you want to do | Package documentation | Try it in your browser |
| --- | --- | --- |
| Let players host a room, join by code, and exchange messages over WebRTC. | [@pocketrts/net](packages/net/README.md) | [Join a room with two players](https://pocketrts.com/demos/netplay/) |
| Advance a multiplayer simulation in lockstep and detect when peers disagree. | [@pocketrts/lockstep](packages/lockstep/README.md) | [Simulate lag or a desync](https://pocketrts.com/demos/lockstep/) |
| Reproduce random sequences from a seed and compare simulation state using checksums. | [@pocketrts/determinism](packages/determinism/README.md) | [Compare two replays](https://pocketrts.com/demos/determinism/) |
| Find paths on a grid and move groups of units through narrow passages in formation. | [@pocketrts/grid](packages/grid/README.md) | [March an army across a map](https://pocketrts.com/demos/grid/) |
| Select units, save and recall control groups, and keep orders away from new units that reuse a slot. | [@pocketrts/units](packages/units/README.md) | — |
| Tell taps, drag boxes and pinches apart, and drive the camera the same way from mouse, trackpad and touch. | [@pocketrts/input](packages/input/README.md) | — |
| Run the simulation in a Web Worker and keep a replica on the main thread in step with delta snapshots. | [@pocketrts/sync](packages/sync/README.md) | — |
| Draw thousands of animated units in Three.js, each with its own animation and team color, in a few draw calls. | [@pocketrts/three](packages/three/README.md) | [Watch animated armies clash under fog](https://pocketrts.com/demos/three/) |
| Run headless simulation batches across Node processes and compare paired samples. | [@pocketrts/measure](packages/measure/README.md) | — |

See the [RTS integration examples](docs/rts-integration.md) for independent imports, game-owned rules and recovery.

To add multiplayer to an existing game, start with the [netplay integration guide](docs/netplay/integration-guide.md). It walks through joining a room, exchanging game messages, and choosing whether your game needs lockstep.

## Work on the project

The [project map](docs/project-map.md) points to the packages, demos, and signaling service. To run the website and demos locally, follow the [website README](apps/homepage/README.md).

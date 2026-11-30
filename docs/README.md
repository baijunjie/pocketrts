# Documentation index

## Project map

- [project-map.md](project-map.md) — which module owns a piece of code (apps, packages, workspace configuration) and which module README to read next.

## Product

- [product/netplay-overview.md](product/netplay-overview.md) — the netplay pieces (signaling service, `@pocketrts/net`, `@pocketrts/lockstep`), the design rules every package follows, shared terms, the trust model and known limits.
- [product/netplay-signaling.md](product/netplay-signaling.md) — signaling service behaviour: per-game lobbies, game registry and defaults, room list per network, hosting, codes, joins and refusals, passwords, transport limits, heartbeat, wire protocol.
- [product/netplay-rooms.md](product/netplay-rooms.md) — `@pocketrts/net` behaviour: configuration, creating and joining rooms, members and host migration, room and match phases, heartbeats, room codes and registration retries, occupancy and the host's full check, messages, channels (closing and reopening), `HostState` (direct host changes, quiet host change, pure hooks), reason codes.
- [product/netplay-lockstep.md](product/netplay-lockstep.md) — `@pocketrts/lockstep` behaviour: when it applies, phases, turns, waiting, checksums, drops, host migration, options and defaults, reason codes.

## Development memory

- [memory/net.md](memory/net.md) — rules before changing the netplay connection layer: interleaving walk-throughs, fake-network tests for every fix, the ported tests as the behavioural baseline.

## Netplay topics

- [netplay/integration-guide.md](netplay/integration-guide.md) — how to add online play to a new game: which pieces to use, when lockstep fits, minimal wiring (with the demo), config and build versions, reason-code text, registering the game on the signaling service, design choices.
- [netplay/pocket-war-migration.md](netplay/pocket-war-migration.md) — how Pocket War's online play maps onto the shared layer: file-by-file mapping, what stays in the game, the glue it must write, behaviour changes, a section-by-section check of its multiplayer spec, and the gaps.
- [netplay/publishing.md](netplay/publishing.md) — publishing `@pocketrts/net` and `@pocketrts/lockstep` to npm by hand with `BJJ_NPM_TOKEN`, and why there is no project `.npmrc`.

# Documentation index

## Project map

- [project-map.md](project-map.md) — which module owns a piece of code (apps, packages, workspace configuration) and which module README to read next.

## Product

- [product/homepage.md](product/homepage.md) — the homepage at pocketrts.com as visitors see it: the 17 languages and their URLs, choosing and remembering a language, layout and navigation, the showcase, vision and FAQ sections, the open-source package catalog and demos, not-found pages and redirects, publishing to GitHub Pages.
- [product/homepage-seo-and-agent-documents.md](product/homepage-seo-and-agent-documents.md) — what the homepage publishes for search engines, link previews and agents: per-language metadata, JSON-LD, share cards, sitemap and robots, Markdown and `llms.txt` agent documents, and the release check before deployment.
- [product/netplay-overview.md](product/netplay-overview.md) — the netplay pieces (signaling service, `@pocketrts/net`, `@pocketrts/lockstep`), the design rules every package follows, shared terms, the trust model and known limits.
- [product/netplay-signaling.md](product/netplay-signaling.md) — signaling service behaviour: per-game lobbies, game registry and defaults, the deployed service (address and registered games), room list per network, hosting, codes, joins and refusals, passwords, transport limits, heartbeat, wire protocol.
- [product/netplay-rooms.md](product/netplay-rooms.md) — `@pocketrts/net` behaviour: configuration, creating and joining rooms, members and host migration (waiting on an unreachable successor, unruled broken links after a host change), room and match phases, heartbeats, room codes and registration retries, occupancy, `max` and the host's full check, messages, channels (closing and reopening), `HostState` (direct host changes, quiet host change, pure hooks), reason codes.
- [product/algorithms-determinism.md](product/algorithms-determinism.md) — `@pocketrts/determinism` behaviour: the determinism it promises, results as part of the contract (both algorithm packages), `dmath` error bounds and special values, the math fingerprint, `RNG` and noise, what `Hasher` / `StateHasher` hash, the byte codec and its errors, the nondeterminism source check.
- [product/algorithms-grid.md](product/algorithms-grid.md) — `@pocketrts/grid` behaviour: grid conventions, flow fields (costs, budget, refresh, eviction, defaults), local A*, line reach, nearest cell, distance field, bucket grid, field of view, polygons, wall chains, formations in ranks (line, column, wedge, loose; named shapes); the column march is in its own doc.
- [product/algorithms-grid-march.md](product/algorithms-grid-march.md) — `@pocketrts/grid`'s column march: ground, members and rules (including `flank`, `faceRoute`, `wheel`, `lookClear`), setting a group marching and forming up, the step and the tally, probe and trail, narrow places, ranks and places, steering members, arriving and winding up, new routes, march state.
- [product/netplay-lockstep.md](product/netplay-lockstep.md) — `@pocketrts/lockstep` behaviour: when it applies, phases, turns, waiting, checksums, drops, host migration, leaving after a freeze, options and defaults, reason codes.

## Development memory

- [memory/algorithms.md](memory/algorithms.md) — rules before adding to or changing `packages/determinism` or `packages/grid`: extract Pocket War's own code rather than rewriting it, generalize it without changing checksums (property order, identity-default rules, options off by default), keep operation order and tie-breaks bit-identical, prove unchanged results by installing the built package into a copy of Pocket War.
- [memory/motion-checks.md](memory/motion-checks.md) — rules before changing how units move on screen (the march system in `packages/grid`, the units of `apps/grid-demo`): measure the motion, not only the end state, and have an independent tester try it before asking the user to look.
- [memory/net.md](memory/net.md) — rules before changing the netplay connection layer: interleaving walk-throughs, fake-network tests for every fix, the ported tests as the behavioural baseline.

## Netplay topics

- [netplay/integration-guide.md](netplay/integration-guide.md) — how to add online play to a new game: which pieces to use, when lockstep fits, minimal wiring (with the demo), config and build versions, reason-code text, registering the game on the signaling service, design choices.
- [netplay/pocket-war-migration.md](netplay/pocket-war-migration.md) — how Pocket War's online play maps onto the shared layer: file-by-file mapping, what stays in the game, the glue it must write, behaviour changes, a section-by-section check of its multiplayer spec, and the gaps.

## Algorithm topics

- [algorithms/pocket-war-migration.md](algorithms/pocket-war-migration.md) — how Pocket War's simulation maps onto `@pocketrts/determinism` and `@pocketrts/grid`: file-by-file mapping, what stays in the game, the `Nav` and checksum glue, building from workspace sources (esbuild needs the export condition), and how behaviour was proven unchanged.

## Publishing

- [publishing.md](publishing.md) — publishing the four public packages to npm by hand with `pnpm publish:packages` and `BJJ_NPM_TOKEN`: what the script checks, dependency order (`determinism` before `grid`), new versions, and why there is no project `.npmrc`.

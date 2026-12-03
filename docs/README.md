# Documentation index

## Project map

- [project-map.md](project-map.md) — which module owns a piece of code (apps, packages, workspace configuration) and which module README to read next.

## Product

- [product/homepage.md](product/homepage.md) — the homepage at pocketrts.com as visitors see it: the 17 languages and their URLs, choosing and remembering a language, layout and navigation, analytics consent (shared across Pocket RTS sites, absent without a measurement ID), the showcase, vision and FAQ sections, the open-source package catalog and demos, error pages, publishing to GitHub Pages.
- [product/homepage-seo-and-agent-documents.md](product/homepage-seo-and-agent-documents.md) — what the homepage publishes for search engines, link previews and agents: per-language metadata, JSON-LD, share cards, sitemap and robots, Markdown and `llms.txt` agent documents, and the release check before deployment.
- [product/netplay-overview.md](product/netplay-overview.md) — the netplay pieces (signaling service, `@pocketrts/net`, `@pocketrts/lockstep`), the design rules every package follows, shared terms, the trust model and known limits.
- [product/netplay-signaling.md](product/netplay-signaling.md) — signaling service behaviour: per-game lobbies, the deployed service, browser verification and tickets, room lists, hosting, joins, passwords, transport limits and wire protocol.
- [product/netplay-rooms.md](product/netplay-rooms.md) — `@pocketrts/net` behaviour: configuration, creating and joining rooms, members and host migration (waiting on an unreachable successor, unruled broken links after a host change), room and match phases, heartbeats, room codes and registration retries, occupancy, `max` and the host's full check, messages, channels (closing and reopening), `HostState` (direct host changes, quiet host change, pure hooks), reason codes.
- [product/algorithms-determinism.md](product/algorithms-determinism.md) — `@pocketrts/determinism` behaviour: the determinism it promises, versions and results (both algorithm packages), `dmath` error bounds and special values, the math fingerprint, `RNG` and noise, what `Hasher` / `StateHasher` hash, the byte codec and its errors, the nondeterminism source check.
- [product/algorithms-grid.md](product/algorithms-grid.md) — `@pocketrts/grid` behaviour: grid conventions, flow fields (costs, budget, refresh, eviction, defaults), local A*, cost pathfinding (float-cost A* within an area, `findAround`), connected regions, line reach, nearest cell, distance field, bucket grid, field of view, polygons, wall chains, formations in ranks (line, column, wedge, loose; named shapes); the column march is in its own doc.
- [product/algorithms-grid-march.md](product/algorithms-grid-march.md) — `@pocketrts/grid`'s column march: ground, members and rules, setting a group marching and forming up, the step and the tally, probe and trail, narrow places, ranks and places, steering members, arriving and winding up, new routes, march state.
- [product/units-selection.md](product/units-selection.md) — `@pocketrts/units` behaviour: what stays in the game, unit identity and references (slot + UID, when a reference is live, the filter, `rememberUnits` / `liveSlots` / `liveUids` / `pruneUnits`), the selection (`marks`, `set` modes and their ordering rules, `prune`) and control groups (keyed by any integer, dead or reused members dropped for good, filter-rejected members kept, `assignGroup` / `appendGroup` / `recallGroup` / `hasGroup` / `occupiedGroups`).
- [product/input-gestures.md](product/input-gestures.md) — `@pocketrts/input` behaviour: what stays in the game, the gesture recognizer (pointer events, taps and drags with the `dragStart` veto, pinches and the pointer pair, further pointers and re-forming the pair, missed ups, whole-gesture `cancel()`, options `tapSlop` / `minPinchSpan` and their defaults) and pinch steps (scale, rotation in (−π, π] clockwise on a y-down screen, midpoints, minimum span).
- [product/netplay-lockstep.md](product/netplay-lockstep.md) — `@pocketrts/lockstep` behaviour: when it applies, phases, turns, waiting, checksums, drops, host migration, leaving after a freeze, options and defaults, reason codes.

## Development memory

- [memory/algorithms.md](memory/algorithms.md) — rules before adding to or changing `packages/determinism` or `packages/grid`: a fix or improvement becomes the default at once with no way back to earlier versions' results, and refactors can silently change bit-exact results, so any change that may alter results is released as a result change.
- [memory/library-scope.md](memory/library-scope.md) — rules before adding to or changing any package or app: the repo's own demos are the end-to-end test of a package change (every demo using it must run without bugs and demonstrate at least as well as before, though its output may change and nothing is kept just so it looks the same), downstream games are not tested against; nothing is shaped to suit one downstream game (results, tie-breaks or precision in the algorithm packages; interface shape, wire protocol, limits, defaults or behaviour in net, lockstep and signal), and briefs that ask for such compatibility are stopped and reported.
- [memory/motion-checks.md](memory/motion-checks.md) — rules before changing how units move on screen (the march system in `packages/grid`, the units of `apps/grid-demo`): measure the motion, not only the end state, and have an independent tester try it before asking the user to look.
- [memory/net.md](memory/net.md) — rules before changing the netplay connection layer: interleaving walk-throughs, re-walking neighbouring cases after a fix, fake-network tests that pin behaviour (change assertions only for intentional changes, each fix or change backed by a failing-without-it test), and refusing rather than disconnecting in the signaling service.

## Netplay topics

- [netplay/integration-guide.md](netplay/integration-guide.md) — how to add online play to a new game: which pieces to use, when lockstep fits, minimal wiring (with the demo), config and build versions, reason-code text, registering the game on the signaling service, design choices.

## Publishing

- [publishing.md](publishing.md) — publishing the six public packages to npm by hand with `pnpm publish:packages` and `BJJ_NPM_TOKEN`: what the script checks, dependency order (`determinism` before `grid`), new versions, and why there is no project `.npmrc`.

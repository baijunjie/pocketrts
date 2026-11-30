# Pocket RTS

A multilingual home for approachable, mobile-friendly real-time strategy games to play with friends. The homepage features [Pocket War](https://war.pocketrts.com/) with an “In development” label. The pixel-art battle illustration represents the site's vision.

## Local preview

Use Node.js 22.22.3 or later in the 22.x series and pnpm 10.33.2.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open the local address printed by Nuxt. For a phone on the same trusted Wi-Fi network, run `pnpm dev --host 0.0.0.0` and open the printed network address.

## Workspace

The repository is a pnpm workspace with a single lockfile at the root. `pnpm-workspace.yaml` includes `apps/*` for deployable applications and `packages/*` for shared libraries.

- `apps/homepage/` is the Nuxt website, the private workspace package `@pocketrts/homepage`.
- `apps/signal/` is `@pocketrts/signal` (private), the signaling service shared by the games: room lists, room codes and WebRTC handshakes, one lobby per game, with a Node entry and a Cloudflare Workers entry. See its README for configuration and deployment.
- `packages/net/` is `@pocketrts/net`, the browser netplay client: wire protocol (`@pocketrts/net/protocol`), signaling client, peer-to-peer room session, channels, and host-authoritative state.
- `packages/lockstep/` is `@pocketrts/lockstep`, an optional deterministic lockstep turn scheduler for games that run the same simulation on every peer and synchronize only commands. It has no runtime dependencies; see its [README](packages/lockstep/README.md).
- `apps/netplay-demo/` is `@pocketrts/netplay-demo` (private), a two-player Vite demo for rooms, chat and host-authoritative state.
- `apps/lockstep-demo/` is `@pocketrts/lockstep-demo` (private), a static page where three simulated players run one lockstep match on an in-memory network; see its [README](apps/lockstep-demo/README.md).
- `packages/determinism/` is `@pocketrts/determinism`: math with bit-identical results on every engine, seeded randomness and noise, state checksums, a binary command codec and a source check against nondeterminism; see its [README](packages/determinism/README.md).
- `packages/grid/` is `@pocketrts/grid`: grid algorithms for RTS games (budgeted flow fields, bounded local A*, bucket grids, field of view, distance fields, wall chains, line formations, column march); see its [README](packages/grid/README.md).
- `apps/determinism-demo/` and `apps/grid-demo/` (private) are interactive static pages demonstrating those two packages.

Run `pnpm install` once at the root. The root scripts `build`, `typecheck`, and `test` run the script of the same name in every workspace package that has one (`build` includes the homepage's `nuxt generate`). The root scripts `dev`, `generate`, `check:seo`, `preview`, and `cards` forward to the homepage through `pnpm --filter @pocketrts/homepage`, and pass on any extra arguments. The root script `publish:packages` runs `scripts/publish-packages.mjs`, which publishes the npm packages. To run one package's script, use `pnpm --filter <package> <script>`.

Libraries share `tsconfig.base.json` (TypeScript 5.9, ES modules with `NodeNext` resolution) and `vitest.shared.ts` (Vitest 3, at most two workers). Each library's `exports` map also has a `@pocketrts/source` condition pointing at its TypeScript sources. The base TypeScript configuration and the shared Vitest configuration enable it, so workspace packages typecheck and test against each other's sources without a build. Build configurations clear it and compile `src/` to `dist/` with `tsc`. Any other tool that resolves workspace packages must enable the condition too, as the demo's Vite configuration does with `resolve.conditions` and the signaling service's wrangler scripts do with `WRANGLER_BUILD_CONDITIONS`; without it the tool resolves `dist/`, which exists only after the library's own `build` has run.

## Netplay shared layer

Online play for the games is split into the signaling service (`apps/signal`), the browser client `@pocketrts/net` and the optional `@pocketrts/lockstep`. Players find each other through the service, then link directly over WebRTC; game data never passes through a server. To add online play to a game, start with [docs/netplay/integration-guide.md](docs/netplay/integration-guide.md); the full documentation list is in [docs/README.md](docs/README.md).

Run the signaling service and netplay demo in separate terminals, then open http://localhost:5180 to use both player panels.

```sh
pnpm --filter @pocketrts/signal dev          # signaling service on ws://localhost:8787, game "demo"
pnpm --filter @pocketrts/netplay-demo dev    # demo page on http://localhost:5180
pnpm --filter @pocketrts/lockstep-demo dev   # http://localhost:5183, no signaling service needed
pnpm --filter @pocketrts/grid-demo dev       # http://localhost:5181
pnpm --filter @pocketrts/determinism-demo dev   # http://localhost:5182
```

Package commands:

```sh
pnpm --filter @pocketrts/net test            # also lockstep, determinism, grid, signal
pnpm --filter @pocketrts/signal dev:worker   # the Workers entry under wrangler dev
CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/netplay-demo e2e   # browser end-to-end check, not part of pnpm test
```

`@pocketrts/net`, `@pocketrts/lockstep`, `@pocketrts/determinism` and `@pocketrts/grid` are published to npm by hand with `pnpm publish:packages` (needs `BJJ_NPM_TOKEN`); see [docs/publishing.md](docs/publishing.md). The signaling service is deployed by hand; see [apps/signal/README.md](apps/signal/README.md).

## Homepage structure

The homepage lives in `apps/homepage/`; its [module README](apps/homepage/README.md) says where each part is. What visitors see is described in [docs/product/homepage.md](docs/product/homepage.md), and what it publishes for search engines and agents in [docs/product/homepage-seo-and-agent-documents.md](docs/product/homepage-seo-and-agent-documents.md).

The catalog at `/packages/` links all four packages to npm and opens their demos in a new tab. Each package has its own demo: `/demos/netplay/` (the multiplayer playground), `/demos/lockstep/`, `/demos/determinism/` and `/demos/grid/`. To run the multiplayer playground with a local signaling service, follow the [netplay demo instructions](apps/netplay-demo/README.md). Site builds use the deployed signaling service by default. Set `VITE_SIGNAL_URL` before starting or generating the homepage to use a different endpoint.

## Build and verify

```sh
pnpm typecheck
pnpm generate
pnpm check:seo
pnpm preview
```

The preview command uses Python 3 to serve the generated files at http://127.0.0.1:4173/.

The production site is pre-rendered to `apps/homepage/.output/public/`. Every language has its own HTML, canonical URL, and alternate-language links.

## Search and agent-readable content

The single XML sitemap lists 34 canonical URLs for the homepage and the open-source packages page across 17 languages, with reciprocal language links and English as `x-default`. Open `/sitemap.xml` in a browser to view the table. The compatibility redirects at `/zh/` and `/zh-Hant/`, and the static 404 fallback, request exclusion from indexing. The robots policy allows search, agent retrieval, and model training.

Each localized homepage and packages page advertises its Markdown alternate and the English `/llms.txt` discovery index in its HTML head. GitHub Pages serves these at separate static URLs. The Markdown sitemap is at `/sitemap.md`, with English at `/index.md` and other homepages at `/<locale>.md`. Packages pages have Markdown at `/packages.md` and `/<locale>/packages.md`. Use `/llms-full-<locale>.txt` for one language or `/llms-full.txt` for all languages. These files are generated from the same translations and section definitions as the visible page. The FAQ and the development status of Pocket War are also present in the homepage JSON-LD.

Each locale has its own 1200 × 630 PNG for Open Graph and Twitter cards. After changing the hero artwork or headline, run `pnpm cards` with Google Chrome installed, or set `CHROME_PATH` to a Chromium executable. A different Chrome or Chromium version, or a different system with other fonts, renders byte-different PNGs from identical sources, so commit regenerated cards only when the artwork or headline changed. The generated images live in `apps/homepage/public/`. The Pages workflow checks the generated metadata, cards, sitemap, and agent documents before uploading the site.

## GitHub Pages

Every push to `main`, including a merged pull request, triggers **Publish Pocket RTS**. The workflow installs the workspace at the root, builds the homepage, and runs the SEO checks before deploying `apps/homepage/.output/public/` to https://pocketrts.com/. The repository uses GitHub Actions as its Pages source and serves the site from the domain root.

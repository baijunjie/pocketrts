# Pocket RTS

A multilingual home for approachable, mobile-friendly real-time strategy games to play with friends. Pocket War has a reserved showcase slot while it is in development. The pixel-art battle illustration represents the site's vision.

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
- `apps/netplay-demo/` is `@pocketrts/netplay-demo` (private), a minimal Vite page that exercises the netplay layer: rooms, chat, host-authoritative state and a lockstep counter.

Run `pnpm install` once at the root. The root scripts `build`, `typecheck`, and `test` run the script of the same name in every workspace package that has one (`build` includes the homepage's `nuxt generate`). The root scripts `dev`, `generate`, `check:seo`, `preview`, and `cards` forward to the homepage through `pnpm --filter @pocketrts/homepage`, and pass on any extra arguments. To run one package's script, use `pnpm --filter <package> <script>`.

Libraries share `tsconfig.base.json` (TypeScript 5.9, ES modules with `NodeNext` resolution) and `vitest.shared.ts` (Vitest 3, at most two workers). Each library's `exports` map also has a `@pocketrts/source` condition pointing at its TypeScript sources. The base TypeScript configuration and the shared Vitest configuration enable it, so workspace packages typecheck and test against each other's sources without a build. Build configurations clear it and compile `src/` to `dist/` with `tsc`.

## Netplay shared layer

Online play for the games is split into the signaling service (`apps/signal`), the browser client `@pocketrts/net` and the optional `@pocketrts/lockstep`. Players find each other through the service, then link directly over WebRTC; game data never passes through a server. To add online play to a game, start with [docs/netplay/integration-guide.md](docs/netplay/integration-guide.md); the full documentation list is in [docs/README.md](docs/README.md).

Try it locally in two terminals, then open http://localhost:5180 in two windows:

```sh
pnpm --filter @pocketrts/signal dev          # signaling service on ws://localhost:8787, game "demo"
pnpm --filter @pocketrts/netplay-demo dev    # demo page on http://localhost:5180
```

Package commands:

```sh
pnpm --filter @pocketrts/net test            # also lockstep, signal
pnpm --filter @pocketrts/signal dev:worker   # the Workers entry under wrangler dev
CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/netplay-demo e2e   # browser end-to-end check, not part of pnpm test
```

`@pocketrts/net` and `@pocketrts/lockstep` are prepared for npm but published by hand only; see [docs/netplay/publishing.md](docs/netplay/publishing.md). The signaling service is deployed by hand; see [apps/signal/README.md](apps/signal/README.md).

## Homepage structure

Paths in this section are relative to `apps/homepage/`.

- `app/pages/index.vue` composes the homepage from the game showcase, vision, and FAQ.
- `app/components/` holds navigation, the battle illustration panel, and the Pocket War showcase.
- The default layout shares the header, skip link, and footer. On phones the language picker uses the system selector. The root homepage starts in English and restores an explicitly selected language on subsequent visits. A direct link to a localized page always opens in that language.
- `shared/locales.ts` defines the 17 supported locales and drives language selection, pre-rendering, and the sitemap. English uses the root URL (`/`). Other homepages use their BCP 47 tag, including `/zh-CN/` for Simplified Chinese, `/zh-TW/` for Traditional Chinese, and `/pt-BR/` for Brazilian Portuguese.
- `i18n/locales/` contains one translation file per locale, including navigation, accessibility labels, and search and sharing metadata.
- `@nuxtjs/sitemap` generates the XML sitemap and its stylesheet from the localized Nuxt routes. `@nuxtjs/robots` publishes the crawler policy and sitemap URL in `/robots.txt`.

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

The single XML sitemap lists the 17 canonical homepages, with reciprocal language links and English as `x-default`. Open `/sitemap.xml` in a browser to view the table. The compatibility redirects at `/zh/` and `/zh-Hant/`, and the static 404 fallback, request exclusion from indexing. The robots policy allows search, agent retrieval, and model training.

Every homepage advertises its Markdown alternate and the English `/llms.txt` discovery index in its HTML head. GitHub Pages serves these at separate static URLs. The Markdown sitemap is at `/sitemap.md`, with English at `/index.md` and other homepages at `/<locale>.md`. Use `/llms-full-<locale>.txt` for one language or `/llms-full.txt` for all languages. These files are generated from the same translations and section definitions as the visible page. The FAQ and the development status of Pocket War are also present in the homepage JSON-LD.

Each locale has its own 1200 × 630 PNG for Open Graph and Twitter cards. After changing the hero artwork or headline, run `pnpm cards` with Google Chrome installed, or set `CHROME_PATH` to a Chromium executable. The generated images live in `apps/homepage/public/`. The Pages workflow checks the generated metadata, cards, sitemap, and agent documents before uploading the site.

## GitHub Pages

Every push to `main`, including a merged pull request, triggers **Publish Pocket RTS**. The workflow installs the workspace at the root, builds the homepage, and runs the SEO checks before deploying `apps/homepage/.output/public/` to https://pocketrts.com/. The repository uses GitHub Actions as its Pages source and serves the site from the domain root.

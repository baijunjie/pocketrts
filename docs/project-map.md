# Project map

Where the code lives and what each part is for. pnpm workspace (`pnpm-workspace.yaml`): deployable applications under `apps/`, shared libraries under `packages/`.

## Applications

| Module | Responsibility |
|---|---|
| [`apps/homepage/`](../apps/homepage/README.md) | Nuxt site `@pocketrts/homepage`, pre-rendered in 17 languages and published to GitHub Pages: pages and components in `app/`, the language list in `shared/locales.ts`, translations in `i18n/locales/`, generated agent-readable documents in `modules/agent-documents.ts`. |
| [`apps/signal/`](../apps/signal/README.md) | Signaling service `@pocketrts/signal`: one lobby per game, room lists, room codes and WebRTC handshakes. Runtime-independent core in `src/core.ts`, with a Node entry (`src/node/`) and a Cloudflare Workers entry (`src/worker/`). |
| [`apps/netplay-demo/`](../apps/netplay-demo/README.md) | Minimal Vite page `@pocketrts/netplay-demo` that exercises the netplay layer (rooms, chat, host-authoritative state, a lockstep counter). `src/config.ts` is its `NetConfig`, `src/main.ts` the page, `src/counter.ts` the lockstep world, `src/text.ts` its reason-code wording; `scripts/e2e.mjs` is a real-browser end-to-end check. |

## Packages

| Module | Responsibility |
|---|---|
| [`packages/net/`](../packages/net/README.md) | `@pocketrts/net`, the browser netplay client: wire protocol shared with the signaling service (`src/protocol.ts`, also exported as `@pocketrts/net/protocol`), signaling client, peer-to-peer room session, named channels, host-authoritative state. Transports are injected (`src/transport.ts`), browser implementations are in `src/browser.ts`. |
| [`packages/lockstep/`](../packages/lockstep/README.md) | `@pocketrts/lockstep`, optional deterministic lockstep turn scheduler (`src/lockstep.ts`) with a typed command queue (`src/queue.ts`) and base64 text helpers for binary commands (`src/text.ts`: `bytesToText` / `textToBytes`); no runtime dependencies. |

## Workspace root

- `package.json` and `pnpm-workspace.yaml`: workspace definition (`apps/*`, `packages/*`); most root scripts run a script across all packages or forward to `apps/homepage`; `publish:packages` instead runs `scripts/publish-packages.mjs`.
- `scripts/publish-packages.mjs`: publishes `@pocketrts/net` and `@pocketrts/lockstep` to npm (root script `pnpm publish:packages`, optional `--dry-run`). It is the only file under the root `scripts/`; the per-app `apps/netplay-demo/scripts/` is separate.
- `tsconfig.base.json` and `vitest.shared.ts`: shared TypeScript and Vitest settings of the libraries; both enable the `@pocketrts/source` export condition so workspace packages resolve each other's `src/` without a build.
- `.github/workflows/pages.yml`: builds `apps/homepage` and publishes it to GitHub Pages on pushes to `main`. No other workflow exists.
- `packages/net/tests/fakes.ts` imports `apps/signal/src/core.ts` by relative path, so `packages/net` tests run against the real signaling core.

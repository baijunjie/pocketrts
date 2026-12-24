# @pocketrts/homepage

This Nuxt 4 app builds the localized homepage and package catalog at [pocketrts.com](https://pocketrts.com/). The site builds each public package’s standalone Vite demo from the same source used for local development.

## Local development

Use Node.js 22.22.3 or later in the 22.x series and pnpm 10.33.2. From the repository root, start the development server and open the URL it prints.

```sh
pnpm install --frozen-lockfile
pnpm dev
```

From the repository root, run `pnpm --filter @pocketrts/homepage run check` to type-check the homepage, test catalog discovery, generate the static site and demos, and validate the generated output. The release check and preview server require Python 3.

To build and preview the production site from the repository root, run:

```sh
pnpm generate
pnpm check:seo
pnpm preview
```

On pushes to `main`, the [GitHub Pages workflow](../../.github/workflows/pages.yml) generates the site, runs the release check, and deploys the resulting files.

## Package demos

Each public package has its own demo under `apps/*-demo`. To work on one demo with live updates, run its own `dev` command from the repository root, for example `pnpm --filter @pocketrts/input-demo dev`. The homepage serves a static build of each demo, refreshed when the homepage starts or builds.

[`apps/homepage/scripts/catalog.ts`](scripts/catalog.ts) matches public `packages/*` manifests to direct dependencies in the demo manifests. It prefers a matching directory name and can infer a different name from a single public dependency, as with [`apps/netplay-demo`](../netplay-demo) and `@pocketrts/net`. Missing, duplicate or ambiguous matches stop the build.

The site supplies the `<id>Description` message in every locale and the icon in [`apps/homepage/app/pages/packages.vue`](app/pages/packages.vue). The catalog generates each public package’s npm link from its manifest name and lists each Kit export after its corresponding Core export, if it has one. The HTML and Markdown catalogs share those paths, localized labels and trial hints for the grid, input, three, lockstep and netplay demos.

### Browser checks

Run `pnpm --filter @pocketrts/homepage check:demos` from the repository root to exercise the individual Vite dev servers. With `pnpm preview` running, use `pnpm --filter @pocketrts/homepage check:demos http://127.0.0.1:4173/` to check the generated site instead. Set `CHROME_PATH` to use a specific Chrome or Chromium executable. The [netplay](../netplay-demo/README.md) and [lockstep](../lockstep-demo/README.md) demos have separate end-to-end checks.

## Public build settings

The committed [`.env`](.env) supplies the official site's public settings. [`.env.example`](.env.example) describes each setting. Nuxt reads `NUXT_PUBLIC_GTAG_ID` and `NUXT_PUBLIC_ANALYTICS_COOKIE_DOMAIN` during generation. The official build uses the same Google Analytics Measurement ID as participating game sites and shares consent under `pocketrts.com`. An empty domain or a host outside the configured domain uses a host-only cookie. The demo build script reads the signaling URL and Turnstile site key from the same file.

Shell variables override the file for a single build. When switching to a different signaling URL through the shell, also supply its Turnstile site key if it requires tickets. The [Worker secret example](../signal/.env.secret.example) lists the separate server credentials.

## Layout

| Path | Role |
|------|------|
| `app/pages/index.vue` | The homepage: composes the hero (with the `BattleMap` illustration), `GameShowcase`, and the vision and FAQ sections written inline. |
| `app/pages/packages.vue` | Renders localized package cards with available Core and Kit imports and links to source, npm listings, hosted demos and local run instructions. |
| `app/pages/404.vue` | English-only static 404 page, pre-rendered to `/404/` (outside the i18n routes) |
| `app/error.vue` | Runtime error page; picks the language from the first path segment |
| `app/layouts/default.vue` | Shared page frame: skip link, header, footer |
| `app/components/` | `SiteHeader` (navigation and language picker), `BrandMark` (the logo, used in the header and footer), `BattleMap` (the hero illustration) and `GameShowcase` (loads and renders the game showcase from game sites) |
| `app/composables/`, `app/plugins/` | Page metadata and structured data for both routes, plus the remembered-language cookie and the client plugin that restores it on the root URL |
| `app/composables/useAnalyticsConsent.ts`, `app/plugins/analytics-consent.client.ts`, `app/components/AnalyticsConsent.vue` | Analytics consent state, client-side restoration, and the localized prompt |
| `app/assets/css/main.css` | Shared site styles and homepage styles |
| `shared/locales.ts` | The single list of supported languages and their URL helpers; language selection, the pre-rendered routes and the sitemap all derive from it |
| `shared/site.ts` | Site identity (brand, origin, operator), game-site root URLs in `site.gameSites`, brand formatting helpers, and the ordered vision principles and FAQ items shared by the page, SEO data, and agent documents |
| `shared/game-card.ts` | Validates game-card resources and resolves links and media URLs against the game-site root |
| `shared/packages.ts` | Defines the `PackageEntry` type and the shared links for the repository, integration examples and npm. |
| `i18n/locales/<code>.ts` | One translation object per language (navigation, accessibility labels, search and sharing metadata, page copy); `en.ts` defines the full set of keys |
| `modules/agent-documents.ts` | Nuxt module that builds the Markdown pages, `llms.txt`, `llms-full*.txt` and `sitemap.md` from the translations and shared site and package data, and publishes them as static assets |
| `nuxt.config.ts` | Modules (`@nuxtjs/i18n`; `@nuxtjs/robots` for the crawler policy in `/robots.txt`; `@nuxtjs/sitemap` for the XML sitemap), the static prerender route list, the Nitro mounts for staged demos, the public runtime config (`packages`, `packageDemos`; `analyticsEnabled`, true only when `NUXT_PUBLIC_GTAG_ID` is set, otherwise the consent UI is hidden; `analyticsCookieDomain`), the hook that derives `404.html` from the pre-rendered `/404/` page, and the `nitro:build:public-assets` hook that writes redirect pages for the legacy `/pt-BR/` URLs and copies the Portuguese Markdown, `llms-full` and share-card files under their `pt-BR` names |
| `public/` | Static assets including icons, `CNAME`, battle artwork, and one share card per language (`og-image-<code>.png`) |
| `scripts/catalog.ts` | Matches packages with demos and lists Kit exports with any matching Core paths and their translation keys for the HTML and Markdown catalogs. |
| `scripts/build-demos.mjs` | Builds each discovered Vite app into `.demo-build/<demo>/` before `dev`, `generate` and `build`, then writes `.demo-build/catalog.json` for the release check. Nitro serves each build at `/demos/<demo>/`. |
| `scripts/catalog.test.mjs` | Checks demo discovery and Core and Kit pairs against temporary manifests and the workspace exports. |
| `scripts/check-demos.mjs` | Exercises the public demos in Chromium. The checks cover directed passages, obstacle contacts, flight gestures and offers, HUD scaling, WebGL outlines, and the simulated recovery controls. Preview checks also open demos from the catalog, verify import paths and reload deep links. |
| `scripts/check-seo.py` | Checks `.output/public/` against the locales and `.demo-build/catalog.json` and verifies each public package's demo and the trial hint association on the catalog cards. |
| `scripts/generate-share-cards.mjs` | Renders the per-language share cards into `public/` with a local Chromium and the wordmark from `shared/site.ts` |
| `scripts/preview.py` | Serves `.output/public/` locally, answering misses with `404.html`. It reads `apps/brand.json` for the startup message |

## Interfaces shared inside the app

- `shared/locales.ts`: `defaultLocale`, `locales`, `LocaleCode`, `homePath`, `markdownPath`, `homePaths`.
- `shared/site.ts`: `site`, `siteWordmark`, `siteNameParams`, `formatSiteName`, `principles`, `questions`.
- `useSitePageSeo(page)` sets the title, social metadata, language links, Markdown alternate, and JSON-LD for the requested page.
- `scripts/catalog.ts` exports `discover` to match packages and demos and `packages` for the Nuxt config, Markdown generator and demo builder.
- `runtimeConfig.public.packages` supplies the discovered entries to the Vue page and JSON-LD generator.
- `runtimeConfig.public.packageDemos` lists the staged demos that the catalog and its Markdown copy can link to.
- `useLanguagePreference()`: the cookie holding the language a visitor chose explicitly.

## Design notes

- A new language is a `shared/locales.ts` entry plus its `i18n/locales/<code>.ts`; the agent-documents module fails the build when a locale lacks any key or has an empty string for one that `en.ts` has.
- Keep brand names in [`apps/brand.json`](../brand.json). Locale messages use the named parameter `{siteName}` for the canonical name or `{localizedSiteName}` for a localized variant with the canonical name as the fallback. The Vue pages and the agent-documents module share the values provided by `shared/site.ts`.
- The module reads the locale files itself at build time rather than through the Nuxt runtime, so the Markdown output and the visible page are generated from the same translations and shared catalog and site definitions.

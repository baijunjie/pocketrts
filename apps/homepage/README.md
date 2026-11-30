# @pocketrts/homepage

Nuxt 4 site for pocketrts.com (private workspace package), pre-rendered to static files with `nuxt generate` and served by GitHub Pages. It has one real page, the homepage, rendered once per language. Commands and the deployment workflow are described in the repository's root README ("Build and verify", "Search and agent-readable content", "GitHub Pages"). This document only says where things live.

## Layout

| Path | Role |
|------|------|
| `app/pages/index.vue` | The homepage: composes the hero (with the `BattleMap` illustration), `GameShowcase`, and the vision and FAQ sections written inline. Its SEO head comes from `useHomepageSeo` |
| `app/pages/404.vue` | English-only static 404 page, pre-rendered to `/404/` (outside the i18n routes) |
| `app/error.vue` | Runtime error page; picks the language from the first path segment |
| `app/layouts/default.vue` | Shared page frame: skip link, header, footer |
| `app/components/` | `SiteHeader` (navigation and language picker), `BrandMark` (the logo, used in the header and footer), `BattleMap` (the hero illustration) and `GameShowcase` (the Pocket War showcase section) |
| `app/composables/`, `app/plugins/` | Homepage SEO and structured data; the remembered-language cookie and the client plugin that restores it on the root URL |
| `app/assets/css/main.css` | All site styling |
| `shared/locales.ts` | The single list of supported languages and their URL helpers; language selection, the pre-rendered routes and the sitemap all derive from it |
| `shared/site.ts` | Site identity (name, origin, operator, the Pocket War entry) and the ordered vision principles and FAQ items, shared by the page, the SEO data and the agent documents |
| `i18n/locales/<code>.ts` | One translation object per language (navigation, accessibility labels, search and sharing metadata, page copy); `en.ts` defines the full set of keys |
| `modules/agent-documents.ts` | Nuxt module that builds the Markdown pages, `llms.txt`, `llms-full*.txt` and `sitemap.md` from the translations and `shared/site.ts`, and publishes them as static assets |
| `nuxt.config.ts` | Modules (`@nuxtjs/i18n`; `@nuxtjs/robots` for the crawler policy in `/robots.txt`; `@nuxtjs/sitemap` for the XML sitemap), the static prerender route list, and the hook that derives `404.html` from the pre-rendered `/404/` page |
| `public/` | Static assets: icons, `CNAME`, battle artwork, one share card per language (`og-image-<code>.png`), and the `zh/` and `zh-Hant/` redirect stubs to `/zh-CN/` and `/zh-TW/` |
| `scripts/check-seo.py` | Checks the generated `.output/public/` against what Pages will serve (locale list taken from `i18n/locales/`) |
| `scripts/generate-share-cards.mjs` | Renders the per-language share cards into `public/` with a local Chromium |
| `scripts/preview.py` | Serves `.output/public/` locally, answering misses with `404.html` |

## Interfaces shared inside the app

- `shared/locales.ts`: `defaultLocale`, `locales`, `LocaleCode`, `homePath`, `markdownPath`, `homePaths`.
- `shared/site.ts`: `site`, `principles`, `questions`.
- `useHomepageSeo()`: title, social and `hreflang` metadata, Markdown alternate and JSON-LD for the homepage.
- `useLanguagePreference()`: the cookie holding the language a visitor chose explicitly.

## Design notes

- A new language is a `shared/locales.ts` entry plus its `i18n/locales/<code>.ts`; the agent-documents module fails the build when a locale lacks any key or has an empty string for one that `en.ts` has.
- The module reads the locale files itself at build time rather than through the Nuxt runtime, so the Markdown output and the visible page are generated from the same translations and `shared/site.ts` definitions.

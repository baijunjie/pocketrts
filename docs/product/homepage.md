# Homepage

The Pocket RTS homepage (`apps/homepage`) is a static, multilingual site at https://pocketrts.com. The homepage and the open-source package catalog are pre-rendered in every language. The site also serves interactive demos and a 404 fallback. Its search metadata, share cards, sitemap, robots policy and agent-readable documents are described in `docs/product/homepage-seo-and-agent-documents.md`.

## Languages and URLs

- 17 languages. English is the default language and lives at the root URL `/`; every other language has its homepage at `/<code>/`, where the code is a BCP 47 tag. Append `packages/` to the language’s homepage URL for its package catalog, for example `/packages/` or `/zh-CN/packages/`. Both page URLs end with a slash.
- The supported languages, in the order the language picker lists them:

| Code | Name shown | Homepage | Open Graph locale |
|------|------------|----------|-------------------|
| `ar` | العربية | `/ar/` | `ar_AR` |
| `de` | Deutsch | `/de/` | `de_DE` |
| `en` | English | `/` | `en_US` |
| `es` | Español | `/es/` | `es_ES` |
| `fr` | Français | `/fr/` | `fr_FR` |
| `hi` | हिन्दी | `/hi/` | `hi_IN` |
| `id` | Bahasa Indonesia | `/id/` | `id_ID` |
| `it` | Italiano | `/it/` | `it_IT` |
| `ja` | 日本語 | `/ja/` | `ja_JP` |
| `ko` | 한국어 | `/ko/` | `ko_KR` |
| `pt` | Português | `/pt/` | `pt_BR` |
| `ru` | Русский | `/ru/` | `ru_RU` |
| `th` | ไทย | `/th/` | `th_TH` |
| `tr` | Türkçe | `/tr/` | `tr_TR` |
| `vi` | Tiếng Việt | `/vi/` | `vi_VN` |
| `zh-CN` | 简体中文 | `/zh-CN/` | `zh_CN` |
| `zh-TW` | 繁體中文 | `/zh-TW/` | `zh_TW` |

- The Portuguese homepage and catalog are at `/pt/` and `/pt/packages/`. The legacy paths `/pt-BR/` and `/pt-BR/packages/` redirect to the corresponding pages. With JavaScript enabled, the redirects retain query parameters and fragments.
- Each localized page's `<html>` carries its language code; Arabic is laid out right to left, every other language left to right. The brand mark always stays left to right.
- Every language has the full set of built-in site text. The build fails if a language lacks a translation supplied in English or the translation is empty. The page, metadata and agent documents use the same site translations.
- Site copy, package descriptions and their links are available in static HTML. Game cards and interactive demos require JavaScript.

## Choosing and remembering a language

- The browser's language is never detected. Without a remembered choice, `/` is English, and a link to `/<code>/` always opens in that language.
- Choosing a language in the picker remembers it in the cookie `pocketrts_language` (path `/`, one year, `SameSite=Lax`) and opens the current page in that language. Choosing English is remembered too.
- **Root URL restore** works with JavaScript. When a visitor opens `/` and the cookie holds a supported language other than English, the page switches to that language's homepage once it has loaded.
- A remembered Portuguese preference of `pt-BR` is saved as `pt` when a page loads with JavaScript enabled.

## Page layout and navigation

The homepage and the package catalog share these navigation controls:

- A **skip link** ("skip to content") to the main content.
- A **header** with the brand mark linking to the localized homepage. “Games” and “Our vision” jump to their homepage sections, including from the catalog. “Open-source packages” opens the catalog in the current language. The language picker is available on both pages.
- The **footer** brand links to the localized homepage. The footer displays a copyright notice naming BaiJunjie, and the back-to-top link stays on the current page. The repository link uses the official white Invertocat and opens the Pocket RTS repository in the current tab. [GitHub Brand Toolkit](https://brand.github.com/foundations/logo)

### Language picker

- Above 590 px of viewport width: a button showing the current language's name opens a list of all 17 languages, each written in its own language, with the current one checked and marked as the current page.
- At 590 px or less: the button is the device's native selector instead.

### Narrow screens

- At 590 px or less the navigation links fold behind a menu button. Opening it moves focus to the first link and makes the rest of the page (skip link, main content, footer) inert until it closes.
- The menu and the language list close on Escape (focus returns to the button that opened them), on a pointer press outside the header, when focus leaves the header, when a link is followed, and when the viewport crosses 590 px.

## Analytics consent

The main Pocket RTS site (`pocketrts.com`) and the game sites under `pocketrts.com` that participate in its shared Analytics setting use the same Google Analytics measurement ID and consent choice. A homepage build without a measurement ID (`NUXT_PUBLIC_GTAG_ID` empty) collects nothing: it shows no prompt and no Analytics settings, and neither reads nor writes the consent cookie. The rest of this section applies to builds with an ID, such as the official site. The homepage and package catalog show a localized prompt that explains the scope of the choice, describes cookie use and data sent to Google, and links to Google's privacy policy. The Analytics script loads only with permission.

While open, the prompt stays near the bottom of the viewport as visitors scroll. At the end of the page, it sits above the footer so the footer's links and controls remain reachable.

The shared cookie, `pocketrts_analytics_consent_v2`, stores the plain value `granted` or `denied` for one year on the `pocketrts.com` domain with `Path=/`, `SameSite=Lax`, and `Secure` on HTTPS. A deployment without a matching shared domain keeps the choice on the current host and prompts for that site alone. When the shared cookie is absent, the homepage carries forward a prior host-only refusal and asks a visitor who previously allowed Analytics to choose again.

Visitors can change their choice at any time in Analytics settings on any participating site. On the main site, the setting is in the footer. Open tabs pick up a changed choice while visible or when the visitor returns to them. Withdrawing consent stops collection and clears accessible Analytics cookies in each tab as it applies the updated choice.

## Homepage sections

The hero pairs a pixel-art battle illustration and caption with the genre, headline, introduction and links to the game showcase and vision sections.

- The **game showcase** displays cards in the configured order. Each card shows the game's name and description, with buttons to play and visit its official website. The play button uses the game address supplied for the card's language. The official website button uses the configured game site root and is labeled in the portal's language. Both buttons open in new tabs. The card also displays a status, screenshot, icon and logo when supplied. The artwork sits beside the details on wide screens and above them at widths of 780 px or less.
- **Vision** has three principles in order, each with a title and paragraph. They cover ease of play, phone controls and playing with friends.
- The **FAQ** contains two questions about the portal. Each expands to show its answer.

| Topic | Answer |
|-------|--------|
| What Pocket RTS is | The hero's introduction text. |
| Where to learn about a game | The showcase introduces each game and links to its site for more details. |

### Game site resource

To list a game, add its site root URL, with a trailing slash, to the portal's `site.gameSites` configuration. Each game site publishes one public `game-card.json` at its root. The browser requests it when the homepage opens, omits credentials, and allows up to five seconds per request. For a cross-origin response, allow `https://pocketrts.com` with `Access-Control-Allow-Origin` or use `*`. Game sites can update their cards through this resource without a new portal build.

```json
{
  "version": 1,
  "defaultLocale": "en",
  "locales": {
    "en": {
      "name": "Example RTS",
      "description": "A real-time strategy game for the browser.",
      "playLabel": "Play",
      "url": "/play/",
      "status": "Playtesting",
      "imageAlt": "Two armies meet at a river crossing."
    }
  },
  "image": { "src": "/images/gameplay.webp", "width": 960, "height": 540 },
  "icon": { "src": "/images/icon.png", "width": 512, "height": 512 },
  "logo": { "src": "/images/logo.webp", "width": 1280, "height": 266 }
}
```

The card uses the entry that matches the portal's language code exactly, then falls back to `defaultLocale` if that entry is missing or invalid. A locale requires non-empty strings for `name`, `description`, `playLabel` and `url`. It may supply `status` and `imageAlt`; a screenshot without alternate text is treated as decorative. The shared `image`, `icon` and `logo` fields are optional. Each valid image has a `src` URL and positive integer dimensions in pixels. Relative `url` and `src` values resolve against the configured site root. URLs use HTTPS, or HTTP on the same origin when previewing an HTTP game site. Embedded URL credentials are rejected.

The portal omits invalid optional artwork and skips an entire card when its resource fails to load, has an unsupported version, or lacks a valid default locale. The showcase shows a localized loading message while requests run and an unavailable message if none yields a card. With JavaScript disabled, it shows the unavailable message in static HTML.

## Open-source packages

The catalog lists five TypeScript packages. All translations share the demo URLs.

| Package | Purpose | Demo |
|---|---|---|
| `@pocketrts/net` | Host or join rooms by code and exchange messages over WebRTC | `/demos/netplay/` |
| `@pocketrts/lockstep` | Run a synchronized simulation on every peer and check for divergence | `/demos/lockstep/` |
| `@pocketrts/determinism` | Reproduce calculations, random sequences and state checksums | `/demos/determinism/` |
| `@pocketrts/grid` | Find paths, trace sight lines and arrange unit formations on a grid | `/demos/grid/` |
| `@pocketrts/three` | Draw thousands of animated units in Three.js in a few draw calls, each with its own animation and team color | `/demos/three/` |

Each card links to the package on npm, its source code, its hosted demo and instructions for running the demo locally. The hosted demo opens in a new tab. Every site build includes all five demos. The cards sit in two columns and stack into one at widths of 720 px or less; when the number of cards is odd, the last card spans both columns. The `@pocketrts/net` and `@pocketrts/lockstep` cards also show a short hint on what to try in their demo, and the catalog's Markdown copy carries the same hints. The demo pages themselves are English only, so translated hints keep the English button label "Leave" with a translation beside it.

The netplay demo opens two independent clients in the same tab. Create a room as Player A and enter its code as Player B to chat, mark players ready, and press Leave as Player A to see Player B take over as host. The player panels sit side by side on wide screens and stack at widths of 780 px or less, with links to jump to either player. To join from separate windows or devices, open the single-client page at `/demos/netplay/client.html` on each.

The lockstep demo runs on one page with no server: three simulated players play one match over an in-memory network, and the first player starts as host. Visitors click a player's field to move its ship (or leave the ships on autopilot) and can restart the match. Each player has a latency setting (none, +100, +300 or +800 ms) and Freeze, Cut off and Desync controls; Desync is not offered on the current host, whose checksum is the reference. Each player card shows its slot, world checksum and last checksum reported to the host, and an event log records the host's verdicts and which players were dropped. The player cards sit side by side and stack at widths of 900 px or less.

The determinism demo lets visitors compare checksums from two seeded replays, generate terrain, inspect binary encoding and check code for nondeterministic operations. In the grid demo, one army of 549 units in eight unit classes, named in a colour legend under the map, marches on one of nine editable preset maps: Walls, gates and mud; Fortress; River, bridges and a ford; Boulder field; Winding corridor; Several gates; Parallel streets; Pillars in the way; and Open field. `/demos/grid/?map=<id>` opens a preset directly, with the ids `mixed`, `fortress`, `river`, `rocks`, `corridor`, `gates`, `streets`, `pillars` and `open`; any other value opens the first preset. On every map, and after Reset map, the army starts standing in formation in the west, facing east, and waits: it marches only when the visitor taps or clicks the map, dragging to choose its facing at the goal. Visitors pick one of four formations (line, column, wedge or loose); the army forms up along the start of its route, marches in that formation through gates and narrow passages and then takes its spots at the goal in it. Visitors can paint walls or erase them at any time, also while the army marches, and turn on overlays for flow directions, formation spots and the march route. Changing the formation while an order stands makes the army form up again and carry the order out in the new formation; while the army still stands with no order, it re-forms in place. Routes keep to the middle of the way, away from walls; units gather speed and slow down gradually rather than starting and stopping at once. When walls close every way to the goal, the column stops where it is, and the army is ordered to the goal again the next time the map is edited; a unit walled off from the goal on its own stops where it is. When the goal lies in a place too small for the army, the units that do not fit there take the free cells nearest the goal by walking distance, so the army fills the place from the goal outwards.

The three demo needs WebGL 2. Its battlefield shows an army of blocky spearmen and smooth serpents walking, attacking and resting, darkened by fog outside a vision disc. Visitors set the army size (0 to 4000 spearmen in steps of 50, default 600, plus about one serpent for every eight spearmen), move the camera closer or farther, tint units by level of detail and pause; a line below reports the frame rate, draw calls, units at each level of detail and batch capacity. A second panel shows a spearman and a serpent portrait drawn by the same renderer in a chosen team color, optionally redrawn every frame. A third panel runs pixel checks on the visitor's GPU on load and again on demand (see `docs/product/rendering-unit-batches.md` "Demo checks").

## Error pages

- **404 fallback**: any URL that does not exist is answered with a static, English-only "page not found" page (status 404) with a link to `/`. It contains no scripts, is excluded from indexing (`noindex, nofollow`), and has no canonical or alternate-language links. The same content is also published at `/404/` as an ordinary pre-rendered page that does load the site's scripts; it is likewise excluded from indexing and has no canonical or alternate-language links.
- **Load errors**: if the page fails after it has loaded in the browser, an error page shows "page not found" or "this page could not be loaded", in the language named by the first path segment (English otherwise), with a link to that language's homepage; it is excluded from indexing.

## Publishing

- The site is published to GitHub Pages under the custom domain `pocketrts.com`, served from the domain root.
- Every push to `main` (including a merged pull request) runs the GitHub Actions workflow "Publish Pocket RTS": it installs the workspace, generates the static site, runs the release check (see `docs/product/homepage-seo-and-agent-documents.md` "Release check"), and only then deploys the generated files. A failed build or check publishes nothing. Publishing runs one at a time; a newer push waits for the running one instead of cancelling it.

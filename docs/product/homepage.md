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

The catalog lists all ten public TypeScript packages in alphabetical order. Each has a standalone English demo. All 17 catalog languages share the same demo URLs. The hosted and local versions of each demo share one source.

| Package | What visitors can try | Demo |
|---|---|---|
| `@pocketrts/audio` | Move the listener and limit the voices to hear distance, stereo pan, grouping and priority | `/demos/audio/` |
| `@pocketrts/determinism` | Compare seeded replays and inspect checksums, noise, binary commands and engine-dependent operations | `/demos/determinism/` |
| `@pocketrts/grid` | March a formation across different terrain and inspect its flow field and route | `/demos/grid/` |
| `@pocketrts/input` | Tap to place a flag, drag to pan, pinch to zoom and navigate from a radar panel | `/demos/input/` |
| `@pocketrts/lockstep` | Simulate delays, disconnections and divergent checksums in one match | `/demos/lockstep/` |
| `@pocketrts/measure` | Compare courier travel times in pairs on the same seeded routes | `/demos/measure/` |
| `@pocketrts/net` | Host and join a WebRTC room by code, chat and transfer hosting | `/demos/netplay/` |
| `@pocketrts/sync` | Edit a supply map, compare full and incremental updates to its replica, and restore a separate save | `/demos/sync/` |
| `@pocketrts/three` | Change army size and detail levels and inspect the draw calls for animated units | `/demos/three/` |
| `@pocketrts/units` | Save and recall a group after another unit takes a member's slot | `/demos/units/` |

Each localized card describes the package and links to its npm page, source, hosted demo and local run instructions. The npm URL uses the full package name, including the `@pocketrts/` scope. The hosted demo opens in a new tab. The `net` and `lockstep` cards also give localized hints about what to try. Equal-width cards fill two columns in the page's reading direction and stack into one column at widths of 720 px or less.

The audio, input, measure and net cards show two import paths with localized descriptions. Core supplies operations for the game to combine. Kit manages playback, an interactive minimap, a worker pool or a synchronized lobby respectively. Each path ends in `/core` or `/kit`, under `@pocketrts/audio`, `@pocketrts/input/minimap`, `@pocketrts/measure` or `@pocketrts/net/lobby`. The corresponding demos identify both levels. A Kit export without its matching Core export stops catalog generation.

The catalog automatically matches each public package to one distinct demo that depends directly on it. A matching name takes precedence. Otherwise the demo must have a single public package dependency, which preserves the `netplay` URL for `net`. Missing, ambiguous or duplicate matches stop the build.

The audio demo starts sound only after a visitor requests playback. Three drum cues share a voice. With one voice available, the signal takes priority whenever it is audible. The last burst shows the scheduled groups, gain and pan. The live voice count drops as playback ends. Changing the limit stops the current burst.

The input demo's radar shows two forts, a supply route to the flag and the current camera footprint. A left click recentres the view within the map limits. A right click or short touch places the flag. Holding and moving pans. With the radar focused, arrow keys move the flag by ten units, or one with Shift. Enter centres the view on the flag.

The measure demo runs four rounds of paired simulations at build time, reusing two Node.js workers. The browser reads the resulting table and lets visitors select 4, 8, 16 or 32 routes and a trial speed from 1 to 6 units per tick in water. It shows both mean travel times, the standard error of their paired differences and the individual results by seed. Matching the baseline speed of 2 gives identical times on every route.

The netplay demo opens two independent clients in the same tab. Create a room as Player A and enter its code as Player B to chat, mark players ready, and press Leave as Player A to see Player B take over as host. Only the host can change the shared title, which must be nonblank and at most 40 UTF-16 code units long. A title change or another player entering or leaving preserves the readiness of players who keep their seats. Each client accepts up to eight chat messages per sender in four seconds, with a limit of 200 UTF-16 code units per message. Duplicate sequence numbers are ignored. The player panels sit side by side on wide screens and stack at widths of 780 px or less, with links to jump to either player. To join from separate windows or devices, open the single-client page at `/demos/netplay/client.html` on each.

The lockstep demo runs on one page with no server: three simulated players play one match over an in-memory network, and the first player starts as host. Visitors click a player's field to move its ship (or leave the ships on autopilot) and can restart the match. Each player has a latency setting (none, +100, +300 or +800 ms) and Freeze, Cut off and Desync controls; Desync is not offered on the current host, whose checksum is the reference. Each player card shows its slot, world checksum and last checksum reported to the host, and an event log records the host's verdicts and which players were dropped. The player cards sit side by side and stack at widths of 900 px or less.

The determinism demo compares two runs every 30 steps through step 300 and reports the first differing checksum. When visitors replace a seeded draw at step 100, the next comparison is at step 120. Visitors can expand the checkpoint table and the cross-engine math comparison.

In the grid demo, an army of 549 units in eight unit classes marches on one of five maps. Several gates (`gates`) shows ranks passing through nearby gates side by side. Parallel streets (`streets`) shows the army choosing a street and narrowing to fit. River, bridges and a ford (`river`) offers two bridges and a shorter, slower ford. Winding corridor (`corridor`) leaves 27 cells of open ground for the full column west of the first of four alternating walls. Boulder field (`rocks`) shows units threading around rocks and adjusting blocked goal spots. The URL parameters `map` and `formation` select the initial map and formation independently. A missing or unrecognized map defaults to Several gates. The supported formations are `column`, `line`, `wedge` and `loose`. A missing or unrecognized formation defaults to Column. For example, `/demos/grid/?map=gates&formation=wedge` opens Several gates with the army standing in a wedge.

On opening a map or selecting **Start over**, the army stands in the selected formation facing east, with no destination set. The clock reads zero and the progress bar and pause button are disabled. **Run example route** restarts the current map with the chosen formation and sends the army to that map’s preset destination. Click or tap a destination to start marching and face the direction of arrival. For a short shift on clear ground, the ranks keep their current orientation. On the march this is the direction of travel, even if a previous drag set a different facing for arrival. To set the facing on arrival, start at the destination and drag more than one cell in the desired direction.

Each destination order starts a new timeline at the positions currently shown, even when the previous march is paused or rewound. The clock counts simulated seconds since that order. The progress bar estimates the percentage complete from elapsed time, the army's pace and the distances remaining to the units' spots. It can hold steady during a detour and reaches 100% only when the march has ended and all units are at rest.

**Pause** stops playback. Dragging the bar in either direction also pauses the march at the selected point. **Resume** continues from there. At the end, **Replay** starts the same order again, including formation changes at their original times. A long jump shows a seeking indicator. If advancing another 300 simulated seconds fails to reach the requested point, the demo reports the limit and stays paused.

The army moves as one group. Before the first order, a unit more than its own radius from its starting spot makes the army gather first, even if everyone is still inside the original formation's footprint. A short shift keeps the army's pace. Units whose bodies would clip a wall can step aside.

All five maps use the same route costs. The army favours room to turn near isolated walls. Where walls stay close on both sides, the extra cost of walking near a wall falls gradually by up to 90%. The same discount applies at tight bends where units can reach little open ground even on the roomiest side. The remaining cost still favours the middle of the passage. On Parallel streets, units on the lower wing can take the nearby U-shaped passage while others go straight. No street has a fixed share of the army.

A new order can keep the army moving through a street even if the route turns sharply beyond the exit. Each unit can finish its street or turn back according to the route from where it stands.

As the army deploys, a small adjustment on the same open ground can shift the destination spots without interrupting the files still crossing. Extending the march farther through an occupied street can make the army stop and re-form along the route it already occupies.

For a sharp change of direction, each unit walks to its new place at its own speed. Friendly units can pass through one another to exchange ends in a tunnel. When turning back across a barrier, the rear can wait on the side nearer the new goal. The army advances once each participating unit is within its own radius of its place.

When turning or changing formation, the army can gather closer to its slowest units to reduce the wait before setting off. Faster units may walk further and the army may set off further from the destination. Walls can limit or prevent the shift. A small correction in the same direction and formation keeps the shift. Cancelling the turn drops it. If the new ranks would reach beyond the map or a wall cuts them off, the army can use the distance each unit has left along the new route to choose where to gather. Repeating the same order leaves assembly in progress.

The army keeps its chosen formation on open ground. On successive hairpins, ranks stagger to fit each bend and spread out again as space allows. Loose ranks can close their extra gaps first. Units may still slow down or wait. Clicking farther along the next leg can keep the army moving through the turn even while the front faces across it.

At the destination the army fits its formation to the available ground. If Loose spacing would leave units across a wall, the demo tries the closer spacing of Line. It uses that spacing only if everyone then fits on the goal side. The selected formation stays Loose.

Changing formation stops the advance while units take nearby places that fit the terrain. The ranks can follow a bend already occupied by the army. Units in a street that still leads ahead can hold their positions, and units at the back of a longer file can step sideways and wait for their places to catch up. The army resumes towards the same destination without resetting the clock. An army with no order re-forms in place.

**Speed** offers ¼×, ½×, 1× (default), 2×, 4× and 8×. Changing speed preserves the current position and playback state. During normal playback the simulation advances in fixed steps of 1/30 second. Each frame counts at most 250 ms of elapsed time before applying the speed multiplier and advances at most 12 steps. On a slow device or after the tab has been in the background, playback can fall short of the selected speed.

The **Trail and band** and **Goal spots** overlays are on by default. The **Flow field** overlay starts off. At the goal, units keep spots they can reach and fit into. Units whose spots are blocked step aside. If more than a quarter of the spots cannot be kept, the army gathers near the goal instead.

The Three.js demo needs WebGL 2. Its battlefield shows an army of blocky spearmen and smooth serpents walking, attacking and resting, darkened by fog outside a vision disc. Visitors set the army size (0 to 4000 spearmen in steps of 50, default 600, plus about one serpent for every eight spearmen), move the camera closer or farther, tint units by level of detail and pause. A line below reports the frame rate, draw calls, units at each level of detail and batch capacity. A second panel shows a spearman and a serpent portrait drawn by the same renderer in a chosen team color, optionally redrawn every frame. Pixel checks run on the visitor's GPU on load. An expandable panel shows the results and lets visitors repeat the checks (see `docs/product/rendering-unit-batches.md` "Demo checks").

## Error pages

- **404 fallback**: any URL that does not exist is answered with a static, English-only "page not found" page (status 404) with a link to `/`. It contains no scripts, is excluded from indexing (`noindex, nofollow`), and has no canonical or alternate-language links. The same content is also published at `/404/` as an ordinary pre-rendered page that does load the site's scripts; it is likewise excluded from indexing and has no canonical or alternate-language links.
- **Load errors**: if the page fails after it has loaded in the browser, an error page shows "page not found" or "this page could not be loaded", in the language named by the first path segment (English otherwise), with a link to that language's homepage; it is excluded from indexing.

## Publishing

- The site is published to GitHub Pages under the custom domain `pocketrts.com`, served from the domain root.
- Every push to `main` (including a merged pull request) runs the GitHub Actions workflow "Publish Pocket RTS": it installs the workspace, generates the static site, runs the release check (see `docs/product/homepage-seo-and-agent-documents.md` "Release check"), and only then deploys the generated files. A failed build or check publishes nothing. Publishing runs one at a time; a newer push waits for the running one instead of cancelling it.

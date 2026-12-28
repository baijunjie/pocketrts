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
- **Vision** opens with three paragraphs. The first explains that Pocket RTS has no plans to make AAA games and aims to let people play real-time strategy without a high-end PC or a desk. The second describes playing anytime on a phone or tablet. A bold tagline emphasizes keeping the strategic depth of the game. Three principles follow, each with a title and paragraph, covering ease of play, phone controls and playing with friends in that order.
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
| `@pocketrts/grid` | March a formation, open passages, compare reachable destinations by unit class and drive long bodies between walls | `/demos/grid/` |
| `@pocketrts/input` | Select drones, steer the map with a camera pad, drag cards, aim a landing, hold a changing fare, try the virtual cursor and shrink a sample HUD | `/demos/input/` |
| `@pocketrts/lockstep` | Disconnect a ship, replay missed turns and verify who regains control | `/demos/lockstep/` |
| `@pocketrts/measure` | Compare courier travel times in pairs on the same seeded routes | `/demos/measure/` |
| `@pocketrts/net` | Find, join and cancel rooms, and recover or give up a seat on a simulated network or in a real WebRTC race | `/demos/netplay/` |
| `@pocketrts/sync` | Edit a supply map, compare full and incremental updates to its replica, and restore a separate save | `/demos/sync/` |
| `@pocketrts/three` | Pick units, grow a sprite atlas, cache portraits, compare overlapping outlines at different resolutions and rebuild the battlefield | `/demos/three/` |
| `@pocketrts/units` | Save and recall a group after another unit takes a member's slot | `/demos/units/` |

An index links to the cards by package name, moving focus to the chosen card. The catalog also links to integration examples. Each localized card describes the package and links to its npm page, source, hosted demo and local run instructions. The npm URL uses the full package name, including the `@pocketrts/` scope. The hosted demo opens in a new tab. The `grid`, `input`, `three`, `net` and `lockstep` cards give localized hints about what to try. Equal-width cards fill two columns in the page's reading direction and stack into one column at widths of 720 px or less.

Cards of packages with Kit exports have an expandable list of import paths and localized descriptions. Each Kit entry is preceded by its matching Core entry, if the package has one. Core supplies operations the game can combine. Kit manages a workflow and its lifetime. The pairs use the suffixes `/core` and `/kit` under `@pocketrts/audio`, `@pocketrts/input/battlefield`, `@pocketrts/input/controls`, `@pocketrts/input/minimap`, `@pocketrts/input/hud`, `@pocketrts/input/pointer-lock`, `@pocketrts/lockstep`, `@pocketrts/measure`, `@pocketrts/net/lobby`, `@pocketrts/three/portraits`, `@pocketrts/three/scene` and `@pocketrts/three/sprites`. `@pocketrts/input/page/kit` has no Core and is listed on its own. The catalog discovers these entries from the package exports.

The catalog automatically matches each public package to one distinct demo that depends directly on it. A matching name takes precedence. Otherwise the demo must have a single public package dependency, which preserves the `netplay` URL for `net`. Missing, ambiguous or duplicate matches stop the build.

The audio demo starts sound only after a visitor requests playback. Three drum cues share a voice. With one voice available, the signal takes priority whenever it is audible. The last burst shows the scheduled groups, gain and pan. The live voice count drops as playback ends. Changing the limit stops the current burst.

In the input demo, tap one of six drones or drag a box around several. A dashed ring appears when the box touches a drone’s circular body. At any zoom, a gap of up to 4 CSS pixels still counts for a previewed drone when you release. Pull the box farther back to remove it from the preview. Shift or the selection toggle adds and removes drones. By default a touch drag pans unless a hold of 400 ms arms box selection first. Space-drag and middle drag pan, and a two-finger gesture zooms and rotates. Tap open ground or right-click to set a flag and move the selection. Without a selection only the flag changes. The map and radar show routes and the view footprint, and the arrival report distinguishes the ordered destination from a flag moved during flight.

Below the map, a camera pad works with several fingers at once. The stick pans. A tap on a turn arrow turns the map 45° and holding it keeps turning. The compass points north up. The slider zooms, and **+** and **−** move it by an eighth of its range. **Find squad** centres the selected drones, or all of them without a selection. Holding it follows them until the view is panned or centred again. The buttons take Enter and Space, and the slider takes the arrow keys, Home and End.

Each drone has a card. Tap or activate it by keyboard to select the drone. Double-tapping selects it alone and centres the view. Hover, keyboard focus and holding reveal its flight status. The disabled selection-clear control also explains what enables it. Scroll the card row with the wheel or the side buttons. Dragging a card previews whether the destination is valid. Dropping it on the map or radar selects that drone alone and sends it there. Escape cancels a drag.

The flight menu opens for the first selected drone, defaulting to drone 1. Right-click a card to choose that drone directly. Fuel starts at 12 and rises by one every two seconds up to 18. At the same interval the west fare cycles from 5 to 9 and the east fare from 14 to 10. Unaffordable routes are disabled. Hold a route while the live fares change, then release over it to fly at the original price. Leaving the panel before release cancels the press even if the pointer returns. The receipt shows the drone, destination and fuel spent.

The optional mouse lock starts at the button click or at the viewport centre for keyboard activation. Visitors can cancel while waiting, release with the button or Escape, and use ordinary controls if the browser refuses or lacks support. Embedded views offer a link to open the standalone page in a new tab. Removing the kits takes away the cards, tooltips, camera pad and mouse lock, and leaves the map and radar active. Restoring them keeps the current drill.

With drones selected, turn on **Aim flight** and drag from the landing spot to preview a heading. Release to send the drones to the spot where the drag began. They face the chosen direction on arrival. Space-drag and middle drag still pan. A second finger or Escape cancels the preview without sending an order. With the map focused, Shift and an arrow key order a landing at the crosshair facing that screen direction, even on a rotated map. Restart turns aiming off.

With the map focused, 1–6 select drones, A selects all, arrows pan, Enter orders a move to the centre and Home resets the view. Escape cancels a gesture or clears the selection. The radar accepts a left click to centre the view, a short touch or right click to order a move and a held drag to pan. Its arrow keys move only the flag by ten units, or one with Shift. Enter centres the view on the flag. View reset eases the rotation home unless reduced motion is requested. Restart also restores drone positions and clears orders and selection.

A sample HUD at the end of the page sits in a frame that stands for a device, 220 to 720 pixels wide and 150 to 420 high. When its layout no longer fits, the HUD shrinks as a whole. At heights of 230 pixels or less it switches to a flatter layout. The page reports the logical size and scale. Tapping the HUD's map, or using the arrow keys on it, places a marker that lands under the pointer at any scale. Turning off **Scale to fit** shows the HUD cut off instead.

The measure demo runs four rounds of paired simulations at build time, reusing two Node.js workers. The browser reads the resulting table and lets visitors select 4, 8, 16 or 32 routes and a trial speed from 1 to 6 units per tick in water. It shows both mean travel times, the standard error of their paired differences and the individual results by seed. Matching the baseline speed of 2 gives identical times on every route.

Both network demos let one visitor operate three independent clients on a simulated network without contacting a service. Select a client to add 0, 100, 300 or 800 ms of latency each way, cut its connection or reconnect. The panels show the link, controller, frame and checksum information. A progress list and event log distinguish a restored connection from a verified return. The computer keeps control during verification. A wrong state or withdrawn eligibility prevents handback. Reset creates a fresh exercise.

The netplay demo opens in simulated mode (`#simulated`). Visitors can chat, ready the guests and start a race with at least two players. Each move advances a lane by one. The computer moves for absent players every four host frames. The first lane to reach 24 wins. Finishing the match and returning from results reopen the room. A rejected player can correct the rebuild or restore eligibility and retry verification. When the host disappears during play, the simulated service waits for its lease to expire before selecting a successor, which can take about 15 seconds.

The room finder view (`#finder`) runs one visitor on the same simulated network, with an open room, a full room and one that needs the password shown on the page. Visitors join from the list or by code, create a room, cancel an attempt halfway and leave a room. Three switches make the service unreachable, slow the network down and ask for verification, which the visitor can pass or fail. The page shows the connection status, the open connections and an event log. While the service is unreachable it tries again by itself, and **Connect now** tries at once. Losing the service leaves a joined room open. Changing the verification switch outside a room starts over with a new connection.

A simulated disconnection starts automatic retries with a visible countdown. Visitors can restore the network immediately or give up the seat. Recovery stops after eight consecutive failures or when the match is gone.

Opening `/demos/netplay/#webrtc` loads two independent clients that use a signaling service and real WebRTC links. Before entering a room, a client can cancel an attempt to create or join one, and connect again at once after losing the service. Switching back hides these clients without closing their connections. Create a room as A and join by code as B to chat, mark players ready and transfer hosting by leaving as A. Only the host can change the nonblank shared title (at most 40 UTF-16 code units). Changing it or another player joining or leaving preserves readiness for players who keep their seats. Each client accepts up to eight messages per sender in four seconds, at most 200 UTF-16 code units each, ignoring duplicate sequence numbers. The panels stack at widths of 760 px or less. A single client is available at `/demos/netplay/client.html`.

The WebRTC clients can run the same race with at least two seated players once the guests are ready. During play a visitor can cut a client's connections, damage its retained copy while offline, reconnect or give up. A checksum mismatch discards the retained copy and starts a fresh attempt from a snapshot. Automatic recovery stops after twelve consecutive failures. The computer keeps the seat until verification succeeds.

The current host can withhold permission for individual players to return. A denied player can retry verification on the same connection after the host grants permission. Those choices are local to the host. A successor uses its own settings. The host can finish and return the group to the room for another race.

When session storage is available, each WebRTC client saves its private ticket and playing setup in the current tab. Reloading resumes from a snapshot only for matching signaling URL, game and build version and a valid setup containing that player. Giving up, ending the match or terminal failure clears the saved entry.

In the lockstep demo, A starts as host and runs each slot synchronously. B and C run batches on the same virtual clock, processing each batch on the next clock step unless frozen. Tap a field or use its arrow keys to steer a ship. Automatic orders and slow motion are independent options. A brief freeze reveals catch-up. Corrupting a disconnected world causes its return to fail the checksum comparison. The next attempt can replace the world from a snapshot. A former host can rejoin as a guest.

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

A separate passage map starts with infantry ordered into a town with its gate closed. The bridge and ford are open. Choose a destination on the map or from the preset list. Clicking a passage toggles it. Changing a passage or unit class rechecks the original destination from the current position. Wagons cannot cross the ford. Sappers can pass through the timber wall. Units can drop into the quarry but cannot climb back out.

The map marks a closed-off area when the search can identify one within 200 cells. If that budget runs out, a forward search checks whether the destination can still be reached. For a blocked or unreachable destination the map shows the closest reachable alternative. The unit stays put if none exists.

Below it, visitors drive a tank (the default), a long-nosed truck or a soldier around a yard with walls, a slanted fence, an alley and a house. Hold on the yard to steer there, in reverse if the point lies behind, or use the arrow keys with the yard focused. A body that would overlap an obstacle is moved to a clear place on its own side, with a dashed outline where the step would have put it. A turn or move without room does not happen. The page reports pushes, refusals and the distance from the body's surface to the house. The tank can turn round in the alley, while the truck has to back out.

The Three.js demo reports when WebGL 2 is unavailable. The battlefield shows animated spearmen and serpents under fog, with a static forest. Choose 0 to 4000 spearmen in steps of 50 (default 600) plus about one serpent per eight spearmen. Drag to orbit, adjust distance, tap a unit to highlight it or use the arrow keys, Enter to pick near the centre and Escape to deselect. Visitors can pause, tint by detail or switch between automatic, full and coarsest detail. Reduced motion starts the demo paused.

Visitors can switch on screen-space outlines, overlap two large spearmen behind a stone pillar and add a translucent shield. Overlap requires a nonzero unit count. Resolution starts at 100% and can drop to 60%. Outline MSAA starts at up to 4× and can be disabled while outlines are on. A failed support check disables outlines and leaves ordinary rendering available.

Health bars and rings, and smoke and arrows, can be switched off separately and start on. **Name 60 more units** adds names to units as they come into view. The page shows the sprite atlas as it grows, with its size and the numbers of sprites, sprite draw calls and images. When the atlas has no room left, the remaining units stay unnamed and the button is disabled.

The readouts show measured frame rate, battlefield draw calls including shadows and sprites but excluding portraits, frustum-visible and total units, counts per detail level, active unit batches, static batches and renderer-wide geometry and texture counts. Clearing frees the scene, sprites and portraits. Renderer caches can remain. Rebuilding keeps the settings and reuses the renderer. Reset restores defaults. The portrait panel shows one model in a chosen team colour at 64, 128 (default) or 256 pixels. Each combination is drawn once and then comes from a cache, whose contents and counts are shown. Visitors can fill the cache while the page is idle, stop that, clear the cache or redraw the portrait every frame. After a lost WebGL context the last portrait stays until the context returns. Visitors can inspect and repeat the GPU checks described in `docs/product/rendering-unit-batches.md` "Demo checks".

## Error pages

- **404 fallback**: any URL that does not exist is answered with a static, English-only "page not found" page (status 404) with a link to `/`. It contains no scripts, is excluded from indexing (`noindex, nofollow`), and has no canonical or alternate-language links. The same content is also published at `/404/` as an ordinary pre-rendered page that does load the site's scripts; it is likewise excluded from indexing and has no canonical or alternate-language links.
- **Load errors**: if the page fails after it has loaded in the browser, an error page shows "page not found" or "this page could not be loaded", in the language named by the first path segment (English otherwise), with a link to that language's homepage; it is excluded from indexing.

## Publishing

- The site is published to GitHub Pages under the custom domain `pocketrts.com`, served from the domain root.
- Every push to `main` (including a merged pull request) runs the GitHub Actions workflow "Publish Pocket RTS": it installs the workspace, generates the static site, runs the release check (see `docs/product/homepage-seo-and-agent-documents.md` "Release check"), and only then deploys the generated files. A failed build or check publishes nothing. Publishing runs one at a time; a newer push waits for the running one instead of cancelling it.

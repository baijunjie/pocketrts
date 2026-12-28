# Homepage: SEO metadata and agent documents

What the site publishes for search engines, link previews and automated agents: per-language page metadata and structured data, share cards, the XML sitemap, the robots policy, and the Markdown and `llms.txt` documents. Languages, URLs and the visible pages are described in `docs/product/homepage.md`. All URLs below are absolute on `https://pocketrts.com` and every localized HTML page URL ends with a slash.

## Page metadata

The homepage and package catalog each carry the following metadata in all 17 languages:

- Title and description, repeated as the Open Graph and Twitter title and description.
- A canonical link to the URL of the current page.
- Alternate-language links (`hreflang`, type `text/html`) to all 17 translations of the current page. The English version is the `x-default` target. The `pt` tag points to the Portuguese page. The additional language-only tag `zh` points to the `zh-CN` version.
- Open Graph: type `website`, site name "Pocket RTS", URL equal to the canonical URL, `og:locale` set to the language's Open Graph locale (see `docs/product/homepage.md` "Languages and URLs") and one `og:locale:alternate` for each of the other 16.
- The language's share card as the Open Graph and Twitter image (see "Share cards"), with width, height and an alt text made of the site name, the headline and the battle illustration's description; Twitter card type `summary_large_image`.
- A Markdown alternate (`rel="alternate"`, type `text/markdown`) pointing to the language's Markdown page, and `rel="describedby"` pointing to `/llms.txt` (see "Agent documents").
- Theme colour `#161d1b` and favicons (ICO, 32 px PNG, SVG, 180 px Apple touch icon).

Both localized pages are indexable. The 404 fallback and the load-error page are `noindex, nofollow`.

## Structured data

Each homepage embeds one JSON-LD graph (schema.org) with exactly three nodes.

| Node | Content |
|------|---------|
| `Person` | The site operator: name, contact email, and the site's root URL. Shared by every language. |
| `WebSite` | The language's homepage URL, the site name, the description and the language code; published by the `Person`. |
| `FAQPage` | The homepage's URL, title, description and language. It is part of the `WebSite`. Its main entity contains the two portal FAQ questions and their answers as shown on the page. It also lists the three vision principles in order as an item list named after the vision section. |

The catalog graph contains the same `Person` and localized `WebSite` and a `CollectionPage` for the catalog. Its main entity is an `ItemList` with one entry per public package in catalog order. Each entry supplies its package name, one-based position and localized catalog URL with a fragment pointing to the corresponding card.

## Share cards

- Each language has its own 1200 × 630 PNG at `/og-image-<code>.png` (for example `/og-image-pt.png`). The legacy URL `/og-image-pt-BR.png` serves the same image as `/og-image-pt.png`.
- A card shows the brand mark, the genre label, the headline with its accented line and the domain on a dark panel, next to the battle illustration, laid out in the language's direction.
- The cards are static images committed with the site; the site build does not redraw them, so they change only when they are rendered again.
- The 404 fallback uses the English card.

## Sitemap

- One XML sitemap at `/sitemap.xml`, listed in `/robots.txt`. It lists 34 URLs: 17 homepages and 17 package catalogs. Each entry links to all 17 translations of its page and to the English version as `x-default`. Demo applications and error pages are excluded.
- It references the stylesheet `/__sitemap__/style.xsl`, so opening it in a browser shows a readable table.

## Robots policy

`/robots.txt` allows everything for every crawler and states the content-use signals. It contains these lines:

```
User-agent: *
Allow: /
Content-Usage: train-ai=y
Content-Signal: search=yes, ai-input=yes, ai-train=yes
Sitemap: https://pocketrts.com/sitemap.xml
```

There is no `Disallow` line.

## Agent documents

These plain-text documents use the portal's translations and section order. The homepage Markdown links to the live game showcase, which loads card content in a browser from each game site. See `docs/product/homepage.md` "Game site resource".

| URL | Content |
|-----|---------|
| `/index.md` (English), `/<code>.md` (other languages, e.g. `/ja.md`) | The homepage of one language as Markdown (see "Markdown page format"). |
| `/packages.md` (English), `/<code>/packages.md` (other languages) | Package catalog for that language. |
| `/llms-full-<code>.txt` (every language, English included: `/llms-full-en.txt`) | A localized site header followed by the homepage and catalog (see "Full-text format"). |
| `/llms-full.txt` | All languages: the English site header, then both entries for each language, English first, then the others in the order of the language table in `docs/product/homepage.md` "Languages and URLs". |
| `/llms.txt` | The English discovery index (see "`llms.txt` format"). |
| `/sitemap.md` | Markdown sitemap: a heading per language ("Root" for English, the language code for the others) with titled links to both Markdown pages. |

Every link these documents make to the site points to a file that is published. The legacy URLs `/pt-BR.md`, `/pt-BR/packages.md` and `/llms-full-pt-BR.txt` serve the same content as `/pt.md`, `/pt/packages.md` and `/llms-full-pt.txt` respectively.

### Markdown page format

The homepage Markdown contains these sections in order, separated by blank lines:

1. `# <headline> <accent>`
2. `Canonical: <homepage URL>`
3. The introduction.
4. `## <game showcase heading>` and a localized link to `#games` on the canonical homepage.
5. `## <vision heading>`, two introductory paragraphs and a separate `**<tagline>**` paragraph, then `### <principle>` and its paragraph for each of the three principles.
6. `## <FAQ heading>`, then `### <question>` and its answer for each of the two portal questions.

The catalog Markdown includes the localized heading, canonical URL, introduction and a link to the integration examples, followed by one section per package in display order. Each section contains the package name, localized description, npm link, source link, hosted demo and local run instructions. Where a card lists import paths, the Markdown places each one in inline code followed by its localized description, in the card's order, between the package description and links. A missing or blank description for any of them stops generation. The paths and demo hints match the corresponding cards in `docs/product/homepage.md` "Open-source packages".

### Full-text format

- The site header: `# Pocket RTS`, the description as a `>` quote, and `Canonical Origin: https://pocketrts.com/`.
- Each language contributes two entries, homepage first and catalog second. Each begins with a localized heading and `**Source:**` followed by its canonical URL. The homepage entry includes its description, and both entries include the complete page Markdown.

### `llms.txt` format

In English: the site header, then

- **Notes** includes the homepage introduction, the two vision paragraphs and bold tagline, each vision principle with its paragraph, and each portal FAQ question with its answer.
- **Pages**: links to both English Markdown pages.
- **Languages**: one line per language (English first) with its name, code and a link to its full-text file, plus, for every language but English, links to both of its Markdown pages.
- **Indexes**: `/llms-full.txt` (all languages) and `/sitemap.md`.

## Release check

Publishing (see `docs/product/homepage.md` "Publishing") deploys only if the generated site passes a check of what GitHub Pages will serve. Among other things it requires that:

- the sitemap lists all 34 localized pages with the full set of alternate links, and the robots policy is as above;
- every homepage has the right language and direction, its own canonical URL, consistent Open Graph and Twitter fields, the alternate links described above, a distinct Open Graph locale, and an existing 1200 × 630 PNG share card;
- every homepage links its Markdown page and `/llms.txt`, the Markdown page appears in its full-text file and in `/llms-full.txt`, and both indexes link it;
- Both legacy Portuguese page URLs have a static redirect and canonical link to their corresponding pages. The legacy Portuguese agent documents and share card match the current assets byte for byte.
- The homepage JSON-LD graph has exactly the three nodes above. Both FAQ questions and answers match the visible page and the Markdown page. The Markdown showcase link points to the localized homepage's `#games` section.
- Every localized homepage and catalog links to the Pocket RTS GitHub repository.
- The catalog covers every public package exactly once. Each demo is distinct and declares its package as a direct dependency.
- Every localized catalog has canonical and alternate links, a Markdown copy in both bundles, a card for each package and a matching collection size. Each package name appears in the Markdown. Both HTML and Markdown must include the integration examples link, each package’s npm and source links, every import path listed on its card and the demo hints described in `docs/product/homepage.md` "Open-source packages".
- Each card links once to its hosted demo in a new tab and includes a local run link. The catalog contains no embedded frames. Each hosted demo's entry scripts resolve under its own URL. The netplay page must offer simulated and WebRTC modes, with both real client URLs present but neither frame loading its client on initial navigation to the default mode. The client entry script must resolve.
- the 404 fallback and `/404/` are `noindex, nofollow` with no canonical, alternate links or structured data, and the 404 fallback has no scripts;
- every site link in `/llms.txt`, `/sitemap.md` and `/llms-full.txt` resolves to a published file.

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

Each homepage embeds one JSON-LD graph (schema.org) with exactly four nodes:

| Node | Content |
|------|---------|
| `Person` | The site operator: name, contact email, and the site's root URL. Shared by every language. |
| `WebSite` | The language's homepage URL, the site name, the description and the language code; published by the `Person`. |
| `FAQPage` | The homepage's URL, title, description and language. It is part of the `WebSite` and is about the `VideoGame`. Its main entity contains the four FAQ questions and their answers as shown on the page. It also lists the three vision principles in order as an item list named after the vision section. |
| `VideoGame` | The game name and project website URL from the [homepage configuration](../../apps/homepage/shared/site.ts), and the status `Playtesting`. Shared by every language. |

The catalog graph contains the same `Person` and localized `WebSite` and a `CollectionPage` for the catalog. Its main entity is an `ItemList` with five entries, one per package, in display order. Each entry supplies its package name, position and URL with a fragment pointing to the corresponding card.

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

Plain-text documents for automated readers, generated from the same translations and section order as the visible page, so they always say what the page says.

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
4. `## <game showcase heading>`, `### <game name>`, the status, the gameplay introduction and the same localized link to play as the showcase card.
5. `## <vision heading>`, then `### <principle>` and its paragraph for each of the three principles.
6. `## <FAQ heading>`, then `### <question>` and its answer for each of the four questions.

The catalog Markdown includes the localized heading, canonical URL and introduction, followed by the five package names and their descriptions. Each entry links to npm, source code, the hosted demo and its local run instructions. The `@pocketrts/net` and `@pocketrts/lockstep` entries also carry their card's demo hint (see `docs/product/homepage.md` "Open-source packages").

### Full-text format

- The site header: `# Pocket RTS`, the description as a `>` quote, and `Canonical Origin: https://pocketrts.com/`.
- Each language contributes two entries, homepage first and catalog second. Each begins with a localized heading and `**Source:**` followed by its canonical URL. The homepage entry includes its description, and both entries include the complete page Markdown.

### `llms.txt` format

In English: the site header, then

- **Notes** includes the introduction and a line with the featured game's name, status, gameplay introduction and link to play. It then lists each vision principle with its paragraph and each FAQ question with its answer.
- **Pages**: links to both English Markdown pages.
- **Languages**: one line per language (English first) with its name, code and a link to its full-text file, plus, for every language but English, links to both of its Markdown pages.
- **Indexes**: `/llms-full.txt` (all languages) and `/sitemap.md`.

## Release check

Publishing (see `docs/product/homepage.md` "Publishing") deploys only if the generated site passes a check of what GitHub Pages will serve. Among other things it requires that:

- the sitemap lists all 34 localized pages with the full set of alternate links, and the robots policy is as above;
- every homepage has the right language and direction, its own canonical URL, consistent Open Graph and Twitter fields, the alternate links described above, a distinct Open Graph locale, and an existing 1200 × 630 PNG share card;
- every homepage links its Markdown page and `/llms.txt`, the Markdown page appears in its full-text file and in `/llms-full.txt`, and both indexes link it;
- Both legacy Portuguese page URLs have a static redirect and canonical link to their corresponding pages. The legacy Portuguese agent documents and share card match the current assets byte for byte.
- The homepage JSON-LD graph has exactly the four nodes above, with all four FAQ questions and answers matching the visible page and the Markdown page.
- Every localized homepage and catalog links to the Pocket RTS GitHub repository.
- each catalog has its canonical and alternate links and a Markdown copy in both bundles, and is checked against the package list in `docs/product/homepage.md` "Open-source packages": its collection has one item per package; every package has its card and its name in the catalog Markdown, exactly one link to its hosted demo that opens in a new tab, and a link to its local run instructions; every hosted demo link serves its entry scripts; and the catalog shows one demo hint per package that has one, each also appearing in its Markdown;
- the 404 fallback and `/404/` are `noindex, nofollow` with no canonical, alternate links or structured data, and the 404 fallback has no scripts;
- every site link in `/llms.txt`, `/sitemap.md` and `/llms-full.txt` resolves to a published file.

# Homepage: SEO metadata and agent documents

What the homepage publishes for search engines, link previews and automated agents: per-language page metadata and structured data, share cards, the XML sitemap, the robots policy, and the Markdown and `llms.txt` documents. Languages, URLs and the visible page are described in `docs/product/homepage.md`. All URLs below are absolute on `https://pocketrts.com` and every homepage URL ends with a slash.

## Page metadata

Each of the 17 homepages carries, in its own language:

- Title and description, repeated as the Open Graph and Twitter title and description.
- A canonical link to its own homepage URL.
- Alternate-language links (`hreflang`, type `text/html`) to all 17 homepages, `x-default` pointing to the English homepage, plus the language-only tags `zh` (to `/zh-CN/`) and `pt` (to `/pt-BR/`).
- Open Graph: type `website`, site name "Pocket RTS", URL equal to the canonical URL, `og:locale` set to the language's Open Graph locale (see `docs/product/homepage.md` "Languages and URLs") and one `og:locale:alternate` for each of the other 16.
- The language's share card as the Open Graph and Twitter image (see "Share cards"), with width, height and an alt text made of the site name, the headline and the battle illustration's description; Twitter card type `summary_large_image`.
- A Markdown alternate (`rel="alternate"`, type `text/markdown`) pointing to the language's Markdown page, and `rel="describedby"` pointing to `/llms.txt` (see "Agent documents").
- Theme colour `#161d1b` and favicons (ICO, 32 px PNG, SVG, 180 px Apple touch icon).

The homepages are indexable. The 404 fallback, the load-error page and the `/zh/` and `/zh-Hant/` redirects are `noindex, nofollow`.

## Structured data

Each homepage embeds one JSON-LD graph (schema.org) with exactly four nodes:

| Node | Content |
|------|---------|
| `Person` | The site operator: name, contact email, and the site's root URL. Shared by every language. |
| `WebSite` | The language's homepage URL, the site name, the description and the language code; published by the `Person`. |
| `FAQPage` | The homepage itself: URL, title, description, language, part of the `WebSite`, about the `VideoGame`. Its main entity is the three FAQ questions with their answers, exactly as shown on the page; it also lists the three vision principles, in order, as an item list named after the vision section. |
| `VideoGame` | The game name and project website URL from the [homepage configuration](../../apps/homepage/shared/site.ts), and the status `In development`. Shared by every language. |

## Share cards

- Each language has its own 1200 × 630 PNG at `/og-image-<code>.png` (for example `/og-image-pt-BR.png`).
- A card shows the brand mark, the genre label, the headline with its accented line and the domain on a dark panel, next to the battle illustration, laid out in the language's direction.
- The cards are static images committed with the site; the site build does not redraw them, so they change only when they are rendered again.
- The 404 fallback uses the English card.

## Sitemap

- One XML sitemap at `/sitemap.xml`, listed in `/robots.txt`. It lists exactly the 17 homepages, each with alternate links to all 17 plus `x-default` (English); it lists nothing else (no 404, no redirects).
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
| `/llms-full-<code>.txt` (every language, English included: `/llms-full-en.txt`) | The complete homepage of one language: the site header in that language, then that language's part (see "Full-text format"). |
| `/llms-full.txt` | All languages: the English site header, then one part per language, English first, then the others in the order of the language table in `docs/product/homepage.md` "Languages and URLs". |
| `/llms.txt` | The English discovery index (see "`llms.txt` format"). |
| `/sitemap.md` | Markdown sitemap: a heading per language ("Root" for English, the language code for the others) with a link to that language's Markdown page, titled with its page title. |

Every link these documents make to the site points to a file that is published.

### Markdown page format

In order, separated by blank lines:

1. `# <headline> <accent>`
2. `Canonical: <homepage URL>`
3. The introduction.
4. `## <game showcase heading>`, `### <game name>`, the status, the in-development text, and a Markdown link to the game's website with the localized "project website" label.
5. `## <vision heading>`, then `### <principle>` and its paragraph for each of the three principles.
6. `## <FAQ heading>`, then `### <question>` and its answer for each of the three questions.

### Full-text format

- The site header: `# Pocket RTS`, the description as a `>` quote, and `Canonical Origin: https://pocketrts.com/`.
- A language's part: `## <page title>`, `**Source:** <homepage URL>`, the description, and the Markdown page of that language.

A single-language file holds exactly one part; `/llms-full.txt` holds one part per language.

### `llms.txt` format

In English: the site header, then

- **Notes**: the introduction, a line on the featured game (name, status, in-development text, project website link), each vision principle with its paragraph, and each FAQ question with its answer.
- **Pages**: the English Markdown page.
- **Languages**: one line per language (English first) with its name, code and a link to its full-text file, plus, for every language but English, a link to its Markdown page.
- **Indexes**: `/llms-full.txt` (all languages) and `/sitemap.md`.

## Release check

Publishing (see `docs/product/homepage.md` "Publishing") deploys only if the generated site passes a check of what GitHub Pages will serve. Among other things it requires that:

- the sitemap lists exactly the 17 homepages with the full set of alternate links, and the robots policy is as above;
- every homepage has the right language and direction, its own canonical URL, consistent Open Graph and Twitter fields, the alternate links described above, a distinct Open Graph locale, and an existing 1200 × 630 PNG share card;
- every homepage links its Markdown page and `/llms.txt`, the Markdown page appears in its full-text file and in `/llms-full.txt`, and both indexes link it;
- the JSON-LD graph has exactly the four nodes above, with the FAQ questions and answers matching both the visible page and the Markdown page;
- the 404 fallback, `/404/` and both Chinese redirects are `noindex, nofollow` with no canonical, alternate links or structured data, and the 404 fallback has no scripts;
- every site link in `/llms.txt`, `/sitemap.md` and `/llms-full.txt` resolves to a published file.

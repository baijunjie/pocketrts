"""Verify the static files that GitHub Pages will actually serve."""
import json
import re
import struct
import xml.etree.ElementTree as ET
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PUBLIC = ROOT / ".output/public"
ORIGIN = "https://" + (PUBLIC / "CNAME").read_text().strip()
REPOSITORY = "https://github.com/baijunjie/pocketrts"
codes = sorted(p.stem for p in (ROOT / "i18n/locales").glob("*.ts"))
urls = {code: ORIGIN + ("/" if code == "en" else f"/{code}/") for code in codes}
alternates = {**urls, "x-default": urls["en"]}
PACKAGES = json.loads((ROOT / ".demo-build/catalog.json").read_text())
# A new public package needs its own discoverable demo, even if two packages solve related problems.
public_packages = {data["name"] for path in (ROOT.parents[1] / "packages").glob("*/package.json")
                   if not (data := json.loads(path.read_text())).get("private")}
catalog_names = ["@pocketrts/" + pkg["id"] for pkg in PACKAGES]
assert sorted(catalog_names) == sorted(public_packages), "the catalog must cover each public package once"
assert len({pkg["demo"] for pkg in PACKAGES}) == len(PACKAGES), "each package needs a distinct demo"
for pkg in PACKAGES:
    manifest = ROOT.parent / (pkg["demo"] + "-demo") / "package.json"
    assert "@pocketrts/" + pkg["id"] in json.loads(manifest.read_text())["dependencies"], manifest


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.tags = []
        self.chunks = []
        self.feed(path.read_text())

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    def handle_data(self, data):
        self.chunks.append(data)

    def select(self, tag, **filters):
        return [attrs for name, attrs in self.tags if name == tag
                and all(attrs.get(k) == v for k, v in filters.items())]

    def meta(self, key):
        return [a["content"] for a in self.select("meta") if a.get("name", a.get("property")) == key]


def asset(url):
    parts = urlsplit(url)
    assert parts.scheme + "://" + parts.netloc == ORIGIN, url
    return PUBLIC / parts.path.lstrip("/")


for suffix in ("", "packages/"):
    legacy_page = Page(PUBLIC / "pt-BR" / suffix / "index.html")
    target = "/pt/" + suffix
    assert legacy_page.select("meta", **{"http-equiv": "refresh", "content": "0; url=" + target})
    assert legacy_page.select("link", rel="canonical", href=ORIGIN + target)
    assert legacy_page.select("a", href=target)
for source, legacy in (("pt.md", "pt-BR.md"), ("pt/packages.md", "pt-BR/packages.md"),
                       ("llms-full-pt.txt", "llms-full-pt-BR.txt"), ("og-image-pt.png", "og-image-pt-BR.png")):
    assert (PUBLIC / source).read_bytes() == (PUBLIC / legacy).read_bytes(), legacy


netplay_url = ORIGIN + "/demos/netplay/"
playground = Page(asset(netplay_url) / "index.html")
frames = playground.select("iframe")
assert len(frames) == 2
assert playground.select("section", id="simulated")
assert playground.select("a", href="#webrtc")
assert all("src" not in frame for frame in frames)
assert {urljoin(netplay_url, frame["data-src"]) for frame in frames} == {
    netplay_url + "client.html?player=A", netplay_url + "client.html?player=B"}
client = Page(asset(netplay_url + "client.html"))
client_script, = client.select("script", type="module")
assert asset(urljoin(netplay_url, client_script["src"])).is_file()

sitemap = (PUBLIC / "sitemap.xml").read_text()
assert '/__sitemap__/style.xsl' in sitemap
ET.parse(PUBLIC / "__sitemap__/style.xsl")
ns = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9", "h": "http://www.w3.org/1999/xhtml"}
entries = ET.fromstring(sitemap).findall("s:url", ns)
assert sorted(e.findtext("s:loc", namespaces=ns) for e in entries) == sorted([*urls.values(), *(home + 'packages/' for home in urls.values())])
for entry in entries:
    links = entry.findall("h:link", ns)
    assert len(links) == len(alternates)
    suffix = "packages/" if entry.findtext("s:loc", namespaces=ns).endswith("/packages/") else ""
    assert {x.get("hreflang"): x.get("href") for x in links} == {k: v + suffix for k, v in alternates.items()}

robots = (PUBLIC / "robots.txt").read_text().splitlines()
assert {"User-agent: *", "Allow: /", "Content-Usage: train-ai=y",
        "Content-Signal: search=yes, ai-input=yes, ai-train=yes", "Sitemap: " + ORIGIN + "/sitemap.xml"} <= set(robots)
assert not any(line.startswith("Disallow:") for line in robots)
index = (PUBLIC / "llms.txt").read_text()
md_map = (PUBLIC / "sitemap.md").read_text()
combined = (PUBLIC / "llms-full.txt").read_text()
assert combined.count("**Source:** ") == 2 * len(codes)
assert combined.index("**Source:** ") == combined.index("**Source:** " + urls["en"] + "\n")
og_languages = set()
for code, canonical in urls.items():
    page = Page(asset(canonical) / "index.html")
    assert page.select("html", lang=code, dir="rtl" if code == "ar" else "ltr"), code
    assert [a["href"] for a in page.select("link", rel="canonical")] == [canonical], code
    assert page.meta("og:url") == [canonical]
    assert page.meta("og:title") == page.meta("twitter:title")
    assert page.meta("description") == page.meta("og:description") == page.meta("twitter:description")
    assert "noindex" not in str(page.meta("robots"))
    html_links = {a["hreflang"]: a["href"] for a in page.select("link", rel="alternate", type="text/html")}
    assert html_links == {**alternates, "zh": urls["zh-CN"]}, code
    current, = page.meta("og:locale")
    assert re.fullmatch(r"[a-z]{2}_[A-Z]{2}", current)
    others = page.meta("og:locale:alternate")
    assert len(set(others)) == len(codes) - 1 and current not in others
    og_languages.add(current)
    assert page.meta("twitter:card") == ["summary_large_image"]
    image = ORIGIN + f"/og-image-{code}.png"
    assert page.meta("og:image") == page.meta("twitter:image") == [image]
    png = asset(image).read_bytes()
    assert png[:8] == b"\x89PNG\r\n\x1a\n" and struct.unpack(">II", png[16:24]) == (1200, 630)
    assert page.meta("og:image:width") == ["1200"] and page.meta("og:image:height") == ["630"]
    assert page.meta("og:image:alt") == page.meta("twitter:image:alt")
    assert page.select("img", src="/art/battle.webp")[0]["alt"] in page.meta("og:image:alt")[0]
    assert page.select("link", rel="describedby", href=ORIGIN + "/llms.txt")
    md_url = ORIGIN + ("/index.md" if code == "en" else f"/{code}.md")
    assert page.select("link", rel="alternate", type="text/markdown", href=md_url)
    md = asset(md_url).read_text().strip()
    bundle_url = ORIGIN + f"/llms-full-{code}.txt"
    bundle = asset(bundle_url).read_text()
    assert md_url in md_map and md_url in index and bundle_url in index
    assert "Canonical: " + canonical + "\n" in md and md in bundle and md in combined
    assert bundle.count("**Source:** ") == 2 and "**Source:** " + canonical + "\n" in bundle
    assert page.meta("description")[0] in bundle
    assert page.select("section", id="games") and f"]({canonical}#games)" in md
    package_url = canonical + "packages/"
    package_md = asset(canonical + "packages.md").read_text().strip()
    package_page = Page(asset(package_url) / "index.html")
    assert page.select("a", href=REPOSITORY)
    assert package_page.select("a", href=REPOSITORY)
    assert package_page.select("link", rel="canonical", href=package_url)
    assert package_page.select("link", rel="alternate", type="text/markdown", href=canonical + "packages.md")
    assert package_md in bundle and package_md in combined and canonical + "packages.md" in md_map
    assert package_page.select("html", lang=code) and package_page.meta("og:url") == [package_url]
    assert {a["hreflang"]: a["href"] for a in package_page.select("link", rel="alternate", type="text/html")} == {
        k: v + "packages/" for k, v in html_links.items()}
    assert not package_page.select("iframe")
    hints = re.findall(r'<p[^>]*class="demo-hint"[^>]*>(.*?)</p>', (asset(package_url) / "index.html").read_text())
    assert len(hints) == sum(bool(pkg["hint"]) for pkg in PACKAGES) and all(unescape(h) in package_md for h in hints)
    examples = REPOSITORY + "/blob/main/docs/rts-integration.md"
    assert package_page.select("a", href=examples) and examples in package_md
    for pkg in PACKAGES:
        assert package_page.select("a", href=pkg["source"]) and pkg["source"] in package_md
        for level in pkg["levels"]:
            path = level["path"]
            assert path in package_page.chunks and f"`{path}`" in package_md, (code, path)
        npm = "https://www.npmjs.com/package/@pocketrts/" + pkg["id"]
        assert package_page.select("a", href=npm) and npm in package_md
        launch, = package_page.select("a", href=f"/demos/{pkg['demo']}/", target="_blank")
        if pkg["hint"]:
            hint_id = pkg["id"] + "-hint"
            assert launch.get("aria-describedby") == hint_id and package_page.select("p", id=hint_id), (code, pkg["id"])
        assert package_page.select("a", href=f"{REPOSITORY}/tree/main/apps/{pkg['demo']}-demo")
    for link in package_page.select("a"):
        href = link.get("href", "")
        if href.startswith("/demos/"):
            demo = Page(PUBLIC / href.strip("/") / "index.html")
            for script in demo.select("script", type="module"):
                assert script["src"].startswith(href) and (PUBLIC / script["src"].lstrip("/")).is_file()
    collection, = [json.loads(s)["@graph"] for s in package_page.chunks if s.startswith('{"@context"')]
    listing, = [node for node in collection if node["@type"] == "CollectionPage"]
    assert listing["url"] == package_url and len(listing["mainEntity"]["itemListElement"]) == len(PACKAGES)
    for pkg in PACKAGES:
        assert package_page.select("article", id=pkg["id"]) and "@pocketrts/" + pkg["id"] in package_md
    graph, = [json.loads(s)["@graph"] for s in page.chunks if s.startswith('{"@context"')]
    nodes = {node["@type"]: node for node in graph}
    assert set(nodes) == {"Person", "WebSite", "FAQPage"}
    assert nodes["FAQPage"]["url"] == canonical and nodes["FAQPage"]["inLanguage"] == code
    assert "about" not in nodes["FAQPage"]
    assert len(nodes["FAQPage"]["mainEntity"]) == len(page.select("summary")) == 2
    for item in nodes["FAQPage"]["mainEntity"]:
        for value in (item["name"], item["acceptedAnswer"]["text"]):
            assert value in md and value in page.chunks
assert len(og_languages) == len(codes)
for path in ["404.html", "404/index.html"]:
    page = Page(PUBLIC / path)
    assert page.meta("robots") == ["noindex, nofollow"]
    assert not page.select("link", rel="canonical") and not page.select("link", rel="alternate")
    assert not page.select("script", type="application/ld+json")
assert not Page(PUBLIC / "404.html").select("script")
for link in re.findall(r"\]\((https://[^)]+)\)", index + md_map + combined):
    if link.startswith(ORIGIN + "/"):
        assert asset(link).exists(), link
print(f"Verified SEO, agent documents, localized cards and sitemap for {len(codes)} locales.")

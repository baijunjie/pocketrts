import { defaultLocale, homePath, homePaths, locales } from '../../shared/locales'
import { site } from '../../shared/site'

export default defineEventHandler((event) => {
  setResponseHeader(event, 'content-type', 'application/xml; charset=utf-8')
  const alternates = [
    ...locales.map(({ code }) => ({ tag: code, path: homePath(code) })),
    { tag: 'x-default', path: homePath(defaultLocale) },
  ].map(({ tag, path }) => `    <xhtml:link rel="alternate" hreflang="${tag}" href="${site.origin}${path}"/>`).join('\n')
  const urls = homePaths.map(path => `  <url>\n    <loc>${site.origin}${path}</loc>\n${alternates}\n  </url>`)
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?xml-stylesheet type="text/xsl" href="/__sitemap__/style.xsl"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    ...urls, '</urlset>',
  ].join('\n')
})

<?xml version="1.0" encoding="UTF-8"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"
  xmlns:s="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:h="http://www.w3.org/1999/xhtml">
  <xsl:output method="html" encoding="UTF-8"/>
  <xsl:template match="/">
    <html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"/>
      <title>Pocket RTS · Sitemap</title><style>body{max-width:64rem;margin:3rem auto;padding:0 1rem;font:1rem/1.5 system-ui;color:#18201e}table{width:100%;border-collapse:collapse}td,th{text-align:start;padding:.65rem;border-bottom:1px solid #d1d7ce}a{color:#355c39}</style>
    </head><body><h1>Pocket RTS · Sitemap</h1><table><thead><tr><th>Page</th><th>Language alternates</th></tr></thead>
    <tbody><xsl:for-each select="s:urlset/s:url"><tr><td><a href="{s:loc}"><xsl:value-of select="s:loc"/></a></td>
      <td><xsl:for-each select="h:link"><a href="{@href}"><xsl:value-of select="@hreflang"/></a><xsl:text> </xsl:text></xsl:for-each></td></tr></xsl:for-each></tbody>
    </table></body></html>
  </xsl:template>
</xsl:stylesheet>

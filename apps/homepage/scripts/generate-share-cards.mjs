import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { locales } from '../shared/locales.ts'
import { site, siteWordmark } from '../shared/site.ts'

const assets = new URL('../public/', import.meta.url)
async function dataUrl(file, type) {
  const bytes = await readFile(new URL(file, assets))
  return 'data:' + type + ';base64,' + bytes.toString('base64')
}
const battle = await dataUrl('art/battle.webp', 'image/webp')
const handheld = await dataUrl('handheld.svg', 'image/svg+xml')
const browser = await chromium.launch(process.env.CHROME_PATH
  ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 })
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;background:#171e1c;color:#f5f7ec;font-family:system-ui,sans-serif}
  main{height:630px;display:grid;grid-template-columns:54% 46%;border-bottom:8px solid #b7ef77}
  article{padding:52px;display:flex;flex-direction:column;justify-content:space-between;min-width:0}
  header{font-weight:800;font-size:32px;display:flex;align-items:center;gap:10px;width:fit-content}
  header img{width:.84em}b,em{color:#b7ef77}h1{font-size:58px;line-height:1.15;margin:12px 0;letter-spacing:-.035em;overflow-wrap:anywhere}
  em{display:block;font-style:normal}.genre{font-size:21px;color:#ccdfbf}.domain{font:20px monospace;color:#cdd3ca}
  .art{height:100%;min-height:0;width:100%;object-fit:cover}
  :lang(ar) h1,:lang(th) h1,:lang(hi) h1{line-height:1.4;letter-spacing:normal}
  </style><main><article><header dir="ltr"><img src="${handheld}"><span><span></span><b></b></span></header>
  <section><span class="genre"></span><h1><span></span><em></em></h1></section><span class="domain"></span>
  </article><img class="art" src="${battle}"></main>`)
  for (const { code, file, dir } of locales) {
    const { default: copy } = await import(new URL('../i18n/locales/' + file, import.meta.url))
    await page.evaluate(async ({ code, dir, copy, host, wordmark }) => {
      const root = document.documentElement
      root.lang = code
      root.dir = dir
      for (const [selector, value] of Object.entries({
        'header > span > span': wordmark.name, 'header b': wordmark.accent,
        '.genre': copy.genre, 'h1 span': copy.headline, 'h1 em': copy.accent, '.domain': host,
      })) document.querySelector(selector).textContent = value
      await document.fonts.ready
      await Promise.all([...document.images].map(img => img.decode()))
      if (document.querySelector('article').scrollHeight > 622) throw Error(code + ': card text overflows')
    }, { code, dir, copy, host: new URL(site.origin).hostname, wordmark: siteWordmark })
    await page.screenshot({ path: fileURLToPath(new URL('og-image-' + code + '.png', assets)) })
  }
} finally {
  await browser.close()
}

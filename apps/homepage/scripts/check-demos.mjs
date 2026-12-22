// Run against a local catalog preview, or use the demo dev servers directly when no URL is given.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { packages } from './catalog.ts'

const preview = process.argv[2]
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--enable-unsafe-swiftshader'] })

async function exercise(page, demo) {
  const text = selector => page.locator(selector).innerText()
  const restore = (selector, value) => page.locator(selector).evaluate((field, value) => {
    if (field.type === 'checkbox') field.checked = value
    else field.value = value
    window.dispatchEvent(new Event('pageshow'))
  }, value)
  switch (demo) {
    case 'units':
      await page.click('#save')
      await page.click('#replace')
      await page.click('#clear')
      await page.click('#recall')
      assert.equal(await text('#members'), '#13')
      assert.equal(await text('#roster [aria-pressed=true]'), '#13')
      break
    case 'sync': {
      const initial = await page.locator('#copy .stock').count()
      assert.ok(initial > 0)
      assert.equal(await text('#bytes'), '16 / 16 B')
      await page.click('#save')
      await page.click('#source button')
      assert.equal(await page.locator('#source .dirty').count(), 1)
      await page.click('#send')
      assert.equal(await text('#bytes'), '1 / 16 B')
      assert.equal(await page.locator('#copy .stock').count(), initial - 1)
      await page.click('#send')
      assert.equal(await text('#bytes'), '0 / 16 B')
      await page.click('#restore')
      await page.click('#full')
      assert.equal(await page.locator('#copy .stock').count(), initial)
      break
    }
    case 'input': {
      const map = page.locator('#map')
      await map.click({ position: { x: 42, y: 50 } })
      assert.equal(await text('#gesture'), 'Waypoint')
      const waypoint = await text('#status')
      await map.dragTo(map, { sourcePosition: { x: 35, y: 40 }, targetPosition: { x: 110, y: 80 } })
      assert.equal(await text('#gesture'), 'Pan')
      assert.equal(await text('#status'), waypoint)
      await page.click('#in')
      assert.equal(await text('#scale'), '125%')
      await page.click('#reset')
      assert.equal(await text('#scale'), '100%')
      const radar = page.locator('#radar')
      await radar.click({ button: 'right' })
      assert.equal(await text('#status'), 'Flag at 240, 150.')
      await radar.press('ArrowRight')
      assert.equal(await text('#status'), 'Flag at 250, 150.')
      await radar.click()
      assert.equal(await text('#gesture'), 'Pan')
      break
    }
    case 'audio':
      await page.click('#play')
      await page.waitForSelector('#mix div')
      assert.equal(await page.locator('#mix div').count(), 2)
      assert.match(await text('#mix'), /Drums × 3/)
      await restore('#limit', '1')
      await page.click('#play')
      await page.waitForFunction(() => document.querySelector('#mix').children.length === 1)
      assert.match(await text('#mix'), /Signal/)
      await page.waitForFunction(() => document.querySelector('#voices').textContent === '0 / 1 active')
      break
    case 'measure':
      await page.locator('#speed').press('Home')
      assert.match(await text('#status'), /later/)
      await page.locator('#speed').press('ArrowRight')
      assert.equal(await text('#base'), await text('#trial'))
      await restore('#count', '32')
      assert.equal(await page.locator('tbody tr').count(), 32)
      await page.locator('#speed').press('End')
      assert.match(await text('#status'), /earlier/)
      break
    case 'grid':
      await page.click('#example')
      await page.waitForFunction(() => parseFloat(document.querySelector('#time').textContent) > 0.2)
      await page.click('#reset')
      assert.equal(await text('#time'), '0.0 s')
      break
    case 'determinism':
      await page.getByText('All ten checkpoints match', { exact: false }).waitFor()
      await restore('#cheat', true)
      await page.getByText('First differing checksum at step 120.').waitFor()
      break
    case 'three': {
      await page.waitForFunction(() => typeof window.threeDemoChecks === 'function')
      const results = await page.evaluate(() => window.threeDemoChecks())
      assert.ok(results.length && results.every(result => result.ok))
      break
    }
  }
}

try {
  for (const { id, demo, path } of packages) {
    // The network demos have dedicated e2e suites with a local signaling service and isolated peers.
    if (id === 'net' || id === 'lockstep') continue
    let server
    const page = await browser.newPage({ viewport: { width: 1200, height: 820 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    try {
      if (!preview) {
        const root = fileURLToPath(new URL('../../' + demo + '-demo/', import.meta.url))
        const require = createRequire(root + 'package.json')
        const vite = await import(pathToFileURL(require.resolve('vite')))
        server = await vite.createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
        await server.listen()
      }
      await page.goto(preview ? new URL(path, preview).href : server.resolvedUrls.local[0])
      await page.getByRole('heading', { level: 1 }).waitFor()
      assert.equal(await page.locator('.packages').innerText(), '@pocketrts/' + id)
      for (const width of [1200, 320, 390]) {
        await page.setViewportSize({ width, height: 820 })
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), demo + ' overflows at ' + width)
      }
      await exercise(page, demo)
      assert.deepEqual(errors, [])
      console.log('Passed', demo)
    } finally {
      await page.close()
      await server?.close()
    }
  }
} finally {
  await browser.close()
}

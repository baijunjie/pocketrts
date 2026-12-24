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
      const selected = page.locator('#drones > .selected')
      await map.scrollIntoViewIfNeeded()
      await page.waitForFunction(() => document.querySelector('#drones > g')?.hasAttribute('transform'))
      const position = () => page.locator('#drones > g').first().getAttribute('transform')
      const home = await position()
      const first = await droneCenter(page, 0)
      const fourth = await droneCenter(page, 3)
      await page.mouse.click(first.x, first.y)
      await page.waitForSelector('#drones > .selected')
      assert.equal(await selected.count(), 1)
      await map.press('Shift+2')
      await page.waitForFunction(() => document.querySelectorAll('#drones > .selected').length === 2)
      await map.press('Escape')
      await selected.first().waitFor({ state: 'detached' })
      // A small reversal while releasing a box across the same row must keep both dashed rings.
      const fifth = await droneCenter(page, 4)
      const sixth = await droneCenter(page, 5)
      const radius = await page.locator('#world').evaluate(world => 8 * world.getScreenCTM().a)
      for (const edge of [sixth.y, sixth.y - radius]) {
        await page.mouse.move(fifth.x - 14, fifth.y - 14)
        await page.mouse.down()
        await page.mouse.move(sixth.x + 14, edge + 1)
        await page.waitForFunction(() => document.querySelectorAll('#drones > .preview').length === 2)
        await page.mouse.move(sixth.x + 14, edge - 2)
        await page.mouse.up()
        await page.locator('#status').filter({ hasText: 'Selected 5, 6.' }).waitFor()
        await map.press('Escape')
        await selected.first().waitFor({ state: 'detached' })
      }
      await page.mouse.move(first.x - 14, first.y - 14)
      await page.mouse.down()
      await page.mouse.move(fourth.x + 14, fourth.y + 14, { steps: 5 })
      await page.mouse.up()
      await page.waitForFunction(() => document.querySelectorAll('#drones > .selected').length === 4)
      await map.click()
      await page.locator('#status').filter({ hasText: /4 arrived/ }).waitFor()
      assert.notEqual(await position(), home)
      await page.click('#in')
      await page.getByText('125%', { exact: true }).waitFor()
      await page.click('#reset')
      await page.getByText('100%', { exact: true }).waitFor()
      await page.click('#restart')
      await selected.first().waitFor({ state: 'detached' })
      assert.equal(await position(), home)
      await map.click({ position: { x: 32, y: 38 } })
      const flag = await text('#status')
      assert.match(flag, /Flag at/)
      const view = () => page.locator('#world').getAttribute('transform')
      const initial = await view()
      await page.keyboard.down('Space')
      await map.dragTo(map, { sourcePosition: { x: 32, y: 38 }, targetPosition: { x: 120, y: 80 } })
      await page.keyboard.up('Space')
      await page.waitForFunction(start => document.querySelector('#world').getAttribute('transform') !== start, initial)
      assert.equal(await text('#status'), flag)
      await page.click('#reset')
      await page.locator('#camera-pad').scrollIntoViewIfNeeded()
      const stick = await page.locator('#stick').boundingBox()
      await page.mouse.move(stick.x + stick.width / 2, stick.y + stick.height / 2)
      await page.mouse.down()
      await page.mouse.move(stick.x + stick.width, stick.y + stick.height / 2)
      await moves(view)
      await page.mouse.up()
      await rests(view)
      await page.locator('#left').hover()
      await page.mouse.down()
      await moves(view)
      await page.mouse.up()
      await page.click('#compass')
      await rests(view)
      await page.locator('#zoom').press('End')
      await page.getByText('400%', { exact: true }).waitFor()
      await page.click('#reset')
      const range = (selector, value) => page.locator(selector).evaluate((field, value) => {
        field.value = value
        field.dispatchEvent(new Event('input'))
      }, value)
      await range('#device-width', '320')
      await range('#device-height', '180')
      await page.locator('#fit-result').filter({ hasText: 'drawn at 59%' }).waitFor()
      await page.locator('#fit-map').scrollIntoViewIfNeeded()
      const area = await page.locator('#fit-map').boundingBox()
      const tap = { x: area.x + area.width * 0.7, y: area.y + area.height * 0.4 }
      await page.mouse.click(tap.x, tap.y)
      const mark = await page.locator('#fit-mark').boundingBox()
      assert.ok(Math.hypot(mark.x + mark.width / 2 - tap.x, mark.y + mark.height / 2 - tap.y) < 1.5)
      await range('#device-width', '720')
      await range('#device-height', '420')
      await page.locator('#fit-result').filter({ hasText: 'No scaling needed' }).waitFor()
      const radar = page.locator('#radar')
      await radar.click({ button: 'right' })
      assert.match(await text('#status'), /Flag at 480, 320/)
      await radar.press('ArrowRight')
      assert.match(await text('#status'), /Flag at 490, 320/)
      await radar.click()
      await page.click('#all')
      await page.click('#aim')
      await map.scrollIntoViewIfNeeded()
      const bounds = await map.boundingBox()
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y - 60, { steps: 3 })
      await page.waitForSelector('#heading.visible')
      await page.mouse.up()
      await page.locator('#status').filter({ hasText: /6 arrived/ }).waitFor()
      await page.waitForFunction(() => document.querySelectorAll('#drones use[transform="rotate(-90)"]').length === 6)
      await exerciseDeck(page)
      await exerciseOffers(page)
      await simulatedLock(page)
      break
    }
    case 'netplay': {
      // The live clients have their own test with a local signaling service.
      assert.equal(await page.locator('iframe[src]').count(), 0)
      const summary = page.locator('#summary')
      const start = page.getByRole('button', { name: 'Get ready and start' })
      await start.click()
      await page.getByRole('button', { name: 'Cut the network' }).click()
      await summary.filter({ hasText: /computer plays its seat/ }).waitFor()
      await page.getByRole('button', { name: 'Reconnect' }).click()
      await summary.filter({ hasText: /verified.*in control again/ }).waitFor()
      await page.getByRole('button', { name: 'Cut the network' }).click()
      await page.locator('#attempts').filter({ hasText: /Attempt/ }).waitFor()
      await page.click('#give-up')
      await summary.filter({ hasText: /in no room/ }).waitFor()
      assert.equal(await text('#attempts'), '')
      assert.equal(await page.locator('#give-up').isEnabled(), false)
      await page.click('#reset')
      await start.waitFor()
      await page.click('a[href="#finder"]')
      const status = page.locator('#find-status')
      await page.getByRole('button', { name: 'Join Citadel' }).click()
      await page.locator('#find-error').filter({ hasText: /Could not join/ }).waitFor()
      await page.check('#find-slow')
      await page.getByRole('button', { name: 'Join Harbor' }).click()
      await page.click('#find-cancel')
      await page.locator('#find-open').filter({ hasText: /1 to the service, 0 to players/ }).waitFor()
      await page.uncheck('#find-slow')
      await page.getByRole('button', { name: 'Join Harbor' }).click()
      await status.filter({ hasText: /You joined.*Harbor/ }).waitFor()
      await page.click('#find-leave')
      await status.filter({ hasText: /Connected to the service/ }).waitFor()
      assert.equal(await page.locator('iframe[src]').count(), 0)
      break
    }
    case 'lockstep': {
      const summary = page.locator('#summary')
      await summary.filter({ hasText: /player is in control/ }).waitFor()
      await page.selectOption('#latency', '100')
      await page.click('#main')
      await summary.filter({ hasText: /computer steers/ }).waitFor()
      await page.getByRole('button', { name: 'Reconnect' }).click()
      await summary.filter({ hasText: /verified.*in control again/ }).waitFor()
      assert.match(await text('#log'), /checksum.*matches/)
      await page.click('#reset')
      await summary.filter({ hasText: /connected.*in control/ }).waitFor()
      assert.equal(await page.locator('#latency').inputValue(), '0')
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
      await page.click('#passages-reset')
      assert.equal(await page.getByLabel('Town gate open').isChecked(), false)
      assert.match(await text('#passages-status'), /closed off.*nearest cell/)
      await page.selectOption('#unit-class', 'sapper')
      assert.match(await text('#passages-status'), /there is a way/)
      await page.getByLabel('Town gate open').check()
      await page.selectOption('#unit-class', 'infantry')
      assert.match(await text('#passages-status'), /there is a way/)
      await page.getByLabel('Bridge open').uncheck()
      await page.selectOption('#unit-class', 'wagon')
      await page.selectOption('#place', 'west')
      assert.match(await text('#passages-status'), /no way from this side/)
      await page.getByLabel('Bridge open').check()
      assert.match(await text('#passages-status'), /there is a way/)
      // The tank starts below the thick wall: driving up to it ends in a push, not in the wall
      await page.locator('#yard').focus()
      await page.keyboard.down('ArrowLeft')
      await page.waitForTimeout(900)
      await page.keyboard.up('ArrowLeft')
      await page.keyboard.down('ArrowUp')
      await page.locator('#yard-status').filter({ hasText: /Kept off/ }).waitFor()
      await page.keyboard.up('ArrowUp')
      await page.click('#yard-reset')
      await page.locator('#yard-status').filter({ hasText: 'Standing clear.' }).waitFor()
      break
    case 'determinism':
      await page.getByText('All ten checkpoints match', { exact: false }).waitFor()
      await restore('#cheat', true)
      await page.getByText('First differing checksum at step 120.').waitFor()
      break
    case 'three': {
      await page.waitForFunction(() => typeof window.threeDemoChecks === 'function')
      const results = await page.evaluate(() => window.threeDemoChecks())
      assert.ok(results.length && results.every(result => result.ok && !result.skipped), JSON.stringify(results))
      await page.locator('#paused').check()
      await page.locator('#field').press('Enter')
      await page.waitForFunction(() => document.querySelector('#selection').textContent !== 'No unit selected')
      await page.selectOption('#detail', '2')
      await page.waitForFunction(() => Number(document.querySelector('#low').textContent) > 0)
      await page.click('#reset')
      await page.waitForFunction(() => Number(document.querySelector('#calls').textContent) > 0)
      await page.check('#paused')
      await page.check('#overlap')
      await page.check('#shield')
      await page.check('#outline')
      assert.ok(await page.locator('#samples').isEnabled())
      const width = await page.locator('#field').evaluate(canvas => canvas.width)
      await page.selectOption('#samples', '0')
      await page.selectOption('#resolution', '0.6')
      await page.waitForFunction(before => document.querySelector('#field').width < before, width)
      await page.click('#reset')
      await page.waitForFunction(before => document.querySelector('#field').width === before, width)
      assert.equal(await page.locator('#outline').isChecked(), false)
      const atlas = await text('#atlas-stats')
      await page.click('#name-more')
      await page.waitForFunction(before => document.querySelector('#atlas-stats').textContent !== before, atlas)
      await page.click('#redraw')
      const cache = page.locator('#portrait-stats')
      await page.selectOption('#team', { index: 1 })
      await cache.filter({ hasText: / 2 of 24 cached/ }).waitFor()
      const drawn = parseInt(await cache.innerText())
      await page.selectOption('#team', { index: 0 })
      await cache.filter({ hasText: /drawn, [1-9]\d* from the cache, 2 of/ }).waitFor()
      assert.equal(parseInt(await cache.innerText()), drawn)
      // One portrait per idle moment, which software rendering rarely has
      await page.click('#warm')
      await cache.filter({ hasText: / ([4-9]|1\d|2\d) of 24 cached/ }).waitFor()
      await page.click('#reset')
      const memory = await text('#memory')
      for (let i = 0; i < 2; i++) {
        await page.click('#clear')
        assert.equal(await text('#visible'), '0 / 0')
        assert.equal(await text('#sprite-stats') + await text('#atlas-stats') + await text('#portrait-stats'), '')
        assert.equal(await text('#batches'), '0 / 0')
        assert.equal(await text('#selection'), 'No unit selected')
        assert.notEqual(await text('#memory'), memory)
        await page.click('#rebuild')
        await page.waitForFunction(() => Number(document.querySelector('#calls').textContent) > 0)
        assert.equal(await text('#memory'), memory)
      }
      break
    }
  }
}

function watch(context, errors) {
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)))
  context.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  context.on('response', response => {
    if (response.status() >= 400) errors.push(response.url() + ' ' + response.status())
  })
}

/** Waits until a reading changes, or stops changing. */
async function moves(read) {
  const before = await read()
  for (let i = 0; i < 100; i++) {
    if (await read() !== before) return
    await new Promise(done => setTimeout(done, 50))
  }
  assert.fail('Nothing moved')
}

async function rests(read) {
  let previous
  for (let i = 0; i < 100; i++) {
    const now = await read()
    if (now === previous) return
    previous = now
    await new Promise(done => setTimeout(done, 100))
  }
  assert.fail('It never stopped')
}

async function exerciseDeck(page) {
  await page.setViewportSize({ width: 1200, height: 1000 })
  await page.click('#restart')
  const card = page.locator('#cards button').first()
  const tip = page.locator('.flight-tip')
  const map = page.locator('#map')
  await card.hover()
  await tip.waitFor()
  assert.match(await tip.innerText(), /Drone 1/)
  assert.equal(await card.getAttribute('aria-describedby'), await tip.getAttribute('id'))
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert.equal(await card.getAttribute('aria-describedby'), null)
  await page.locator('#next').focus()
  await page.keyboard.press('Shift+Tab')
  await tip.waitFor()
  assert.match(await tip.innerText(), /Drone 6/)
  await page.keyboard.press('Enter')
  await page.locator('#status').filter({ hasText: 'Selected 6.' }).waitFor()
  await page.click('#restart')
  for (let i = 0; i < 3; i++) {
    await page.click('#toggle')
    assert.equal(await page.locator('#cards button').count(), 0)
    assert.equal(await page.locator('[role="tooltip"]').count(), 0)
    await page.click('#toggle')
    assert.equal(await page.locator('#cards button').count(), 6)
  }
  const scale = await page.innerText('#scale')
  await card.hover()
  await page.mouse.wheel(0, 120)
  await page.waitForFunction(() => document.querySelector('#cards').scrollLeft > 0)
  assert.equal(await page.innerText('#scale'), scale)
  await page.click('#back')
  await card.dragTo(map)
  await page.locator('#status').filter({ hasText: /Moving 1|1 arrived/ }).waitFor()
  await page.waitForFunction(() => document.querySelectorAll('#drones > .selected').length === 1)
  await page.click('#restart')
  await page.locator('#drones > .selected').waitFor({ state: 'detached' })
  await card.hover()
  await page.mouse.down()
  await map.hover()
  await page.locator('#drop.valid').waitFor()
  await page.mouse.move(2, 2)
  const marker = await page.locator('#drop').boundingBox()
  assert.ok(marker.x >= 0 && marker.y >= 0)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.locator('#drop').isVisible(), false)
  assert.equal(await page.locator('#flag').isVisible(), false)
  assert.equal(await page.locator('#drones > .selected').count(), 0)
}

async function exerciseOffers(page) {
  const initial = await page.innerText('#receipt')
  const trigger = page.locator('#offers')
  await trigger.press('Enter')
  await page.waitForFunction(() => document.activeElement?.id === 'west')
  await page.keyboard.press('Escape')
  assert.ok(await trigger.evaluate(el => el === document.activeElement))
  await trigger.click()
  const fare = page.locator('#west b')
  await fare.hover()
  await page.mouse.down()
  const quoted = await fare.innerText()
  const wind = await page.innerText('#wind')
  await page.waitForFunction(previous => document.querySelector('#wind').innerText !== previous, wind)
  assert.equal(await fare.innerText(), quoted)
  await page.mouse.up()
  assert.ok((await page.innerText('#receipt')).endsWith(quoted + ' spent.'))
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
  await page.click('#toggle')
  await page.click('#toggle')
  await page.click('#restart')
  assert.equal(await page.innerText('#receipt'), initial)
}

// Deterministic refusal and interrupted capture, even on headless browsers that never grant a lock.
// Reload into a clean document afterwards. A simulated grant checks routing only.
async function simulatedLock(page) {
  await page.evaluate(() => {
    const root = document.documentElement
    root.requestPointerLock = () => Promise.reject(new DOMException('Blocked', 'NotAllowedError'))
  })
  if (await page.locator('#lock').isEnabled()) await page.click('#lock')
  await page.locator('#lock-state').filter({ hasText: /denied|unavailable/ }).waitFor()
  const card = page.locator('#cards button').first()
  await card.click()
  await page.locator('#status').filter({ hasText: 'Selected 1.' }).waitFor()
  if (await page.locator('#lock').isDisabled()) return
  await page.click('#restart')
  await page.evaluate(() => {
    document.documentElement.requestPointerLock = () => new Promise((_, reject) => {
      window.denyLock = () => reject(new DOMException('Blocked', 'NotAllowedError'))
    })
  })
  await page.click('#lock')
  await page.keyboard.press('Tab')
  await page.getByRole('button', { name: 'Cancel request' }).click()
  await page.evaluate(() => window.denyLock())
  assert.equal(await page.innerText('#lock'), 'Lock mouse')
  assert.match(await page.innerText('#lock-state'), /regular pointer/)
  await page.evaluate(() => {
    const root = document.documentElement
    root.requestPointerLock = () => {
      Object.defineProperty(document, 'pointerLockElement', { configurable: true, value: root })
      document.dispatchEvent(new Event('pointerlockchange'))
      return Promise.resolve()
    }
  })
  await page.click('#lock')
  await page.waitForSelector('#cursor')
  const move = (selector, buttons) => page.evaluate(({ selector, buttons }) => {
    const r = document.querySelector(selector).getBoundingClientRect()
    const cursor = document.querySelector('#cursor').getBoundingClientRect()
    document.pointerLockElement.dispatchEvent(new PointerEvent('pointermove', {
      bubbles: true, pointerType: 'mouse', pointerId: 7, button: -1, buttons,
      movementX: Math.round(r.x + r.width / 2 - cursor.x - 2),
      movementY: Math.round(r.y + r.height / 2 - cursor.y - 2),
    }))
  }, { selector, buttons })
  await move('#cards button', 0)
  await page.locator('.flight-tip').waitFor()
  await page.evaluate(() => document.pointerLockElement.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 7, button: 0, buttons: 1,
  })))
  await move('#map', 1)
  await page.locator('#drop.valid').waitFor()
  await page.evaluate(() => {
    delete document.pointerLockElement
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await page.locator('#drop').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#cursor').isVisible(), false)
  assert.equal(await page.locator('#flag').isVisible(), false)
  await page.reload()
}

// Two simultaneous touches and touchcancel are not available through Playwright's tap helper.
async function touchMap(url, errors) {
  const context = await browser.newContext({
    hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
  })
  watch(context, errors)
  try {
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints })
    const selected = n => page.waitForFunction(n => document.querySelectorAll('#drones > .selected').length === n, n)
    await page.goto(url)
    const map = page.locator('#map')
    await map.scrollIntoViewIfNeeded()
    await page.waitForFunction(() => document.querySelector('#drones > g')?.hasAttribute('transform'))
    const first = await droneCenter(page, 0)
    const last = await droneCenter(page, 3)
    await page.touchscreen.tap(first.x, first.y)
    await selected(1)
    await touch('touchStart', { x: first.x - 16, y: first.y - 16 })
    await page.locator('#box.visible').waitFor({ state: 'attached' })
    await touch('touchMove', { x: last.x + 16, y: last.y + 16 })
    await touch('touchEnd')
    await selected(4)
    const rect = await map.boundingBox()
    const pair = span => [-1, 1].map((side, id) => ({
      x: rect.x + rect.width / 2 + side * span, y: rect.y + rect.height / 2, id,
    }))
    await touch('touchStart', ...pair(35))
    await touch('touchMove', ...pair(60))
    await touch('touchEnd')
    await page.waitForFunction(() => parseInt(document.querySelector('#scale').textContent) > 100)
    await selected(4)
    assert.equal(await page.locator('#flag').isVisible(), false)
    await page.tap('#restart')
    await selected(0)
    await map.scrollIntoViewIfNeeded()
    const point = await droneCenter(page, 0)
    await touch('touchStart', point)
    await page.locator('#box.visible').waitFor({ state: 'attached' })
    await touch('touchMove', { x: point.x + 65, y: point.y + 60 })
    await touch('touchCancel')
    await page.locator('#box.visible').waitFor({ state: 'detached' })
    await selected(0)

    const card = page.locator('#cards button').first()
    await card.scrollIntoViewIfNeeded()
    const box = await card.boundingBox()
    const press = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await touch('touchStart', press)
    await page.locator('.flight-tip').waitFor()
    await touch('touchEnd')
    await selected(0)
    await touch('touchStart', press)
    const area = await map.boundingBox()
    await touch('touchMove', { x: area.x + area.width / 2, y: area.y + area.height / 2 })
    await page.locator('#drop.valid').waitFor()
    await touch('touchEnd')
    await selected(1)
    await page.locator('#flag.visible').waitFor()
    await page.tap('#restart')
    await selected(0)

    // The second finger starts a map tap while the radar still holds the first.
    await page.setViewportSize({ width: 390, height: 1300 })
    await page.evaluate(() => window.scrollTo(0, 0))
    const radar = await page.locator('#radar').boundingBox()
    const held = { x: radar.x + radar.width / 2, y: radar.y + radar.height / 2, id: 1 }
    const drone = { ...await droneCenter(page, 0), id: 2 }
    await touch('touchStart', held)
    await touch('touchStart', held, drone)
    await touch('touchEnd', held)
    await touch('touchEnd')
    await selected(1)
    assert.equal(await page.locator('#flag').isVisible(), false)
  } finally {
    await context.close()
  }
}

async function droneCenter(page, i) {
  return page.locator('#drones > g').nth(i).evaluate(drone => {
    const { e, f } = drone.getScreenCTM()
    return { x: e, y: f }
  })
}

async function launch(catalog, { id, levels, path }) {
  await catalog.locator(`.package-index a[href="#${id}"]`).click()
  const card = catalog.locator('#' + id)
  assert.ok(await card.evaluate(el => el === document.activeElement))
  if (levels.length) {
    await card.locator('summary').press('Enter')
    const imports = card.locator('code')
    assert.ok(await imports.first().isVisible())
    assert.deepEqual(await imports.allTextContents(), levels.map(level => level.path))
  }
  const [page] = await Promise.all([catalog.waitForEvent('popup'), card.locator('.launch').click()])
  await page.waitForLoadState()
  assert.equal(page.url(), new URL(path, preview).href)
  await page.reload()
  return page
}

try {
  const errors = []
  const context = await browser.newContext({ viewport: { width: 1200, height: 820 }, reducedMotion: 'reduce' })
  watch(context, errors)
  let catalog
  if (preview) {
    catalog = await context.newPage()
    await catalog.goto(new URL('/packages/', preview).href)
    const decline = catalog.locator('.analytics-consent-actions button').last()
    if (await catalog.locator('[data-analytics-settings]').count()) await decline.click()
  }
  for (const pkg of packages) {
    const { id, demo } = pkg
    let server, page
    try {
      if (catalog) {
        page = await launch(catalog, pkg)
      } else {
        const root = fileURLToPath(new URL('../../' + demo + '-demo/', import.meta.url))
        const require = createRequire(root + 'package.json')
        const vite = await import(pathToFileURL(require.resolve('vite')))
        server = await vite.createServer({ root, server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' })
        await server.listen()
        page = await context.newPage()
        await page.goto(server.resolvedUrls.local[0])
      }
      await page.getByRole('heading', { level: 1 }).waitFor()
      const label = await page.locator('.packages').innerText()
      assert.ok(label === pkg.name || label.startsWith(pkg.name + '/'), label)
      for (const width of [1200, 320, 390]) {
        await page.setViewportSize({ width, height: 820 })
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), demo + ' overflows at ' + width)
      }
      await exercise(page, demo)
      if (demo === 'input') await touchMap(page.url(), errors)
      assert.deepEqual(errors, [])
      console.log('Passed', demo)
    } finally {
      await page?.close()
      await server?.close()
    }
  }
} finally {
  await browser.close()
}

#!/usr/bin/env node
/**
 * End-to-end check of the lockstep playground in a real Chrome. Not part of `pnpm test`: run
 * `CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/lockstep-demo e2e`.
 *
 * Starts a Vite dev server on a free port and checks what a visitor sees: a client that is cut off, covered by the
 * computer and brought back; a spoiled return refused and then recovered from a snapshot; a barred return; a new host;
 * a desync, a short freeze and latency; steering by tap and by keyboard; reset; right-to-left and phone layouts.
 * Everything it starts is stopped before it exits. Screenshots go to E2E_OUT (default: a temp directory).
 *
 * Environment: CHROME_PATH (required), E2E_OUT, HEADED=1 to watch.
 */
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = process.env.CHROME_PATH;
const outDir = process.env.E2E_OUT || join(tmpdir(), 'pocketrts-lockstep-e2e');
const TIMEOUT = 20_000;

if (!chromePath) {
  console.error('Set CHROME_PATH to a Chrome or Chromium executable.');
  process.exit(2);
}

let step = 0;
const ok = text => console.log(`  ok ${++step} - ${text}`);

const vite = await createViteServer({ root: appDir, configFile: resolve(appDir, 'vite.config.ts'), server: { hmr: false, watch: null, port: 0, strictPort: false }, logLevel: 'error' });
await vite.listen();
const url = vite.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: chromePath, headless: !process.env.HEADED });
mkdirSync(outDir, { recursive: true });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  page.setDefaultTimeout(TIMEOUT);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(url);

  const client = i => page.locator('.client').nth(i);
  const fact = (i, term) => client(i).locator('dl div', { hasText: term }).locator('dd').innerText();
  const summary = () => page.locator('#summary').innerText();
  const pick = i => client(i).locator('input').check();
  const main = label => page.getByRole('button', { name: label, exact: true }).click();
  const log = text => page.locator('#log li', { hasText: text }).first().waitFor();
  /** Poll until `cond` holds, or fail with `what`. */
  async function until(cond, what) {
    const deadline = Date.now() + TIMEOUT;
    while (Date.now() < deadline) {
      if (await cond()) return;
      await page.waitForTimeout(50);
    }
    throw new Error(`timed out: ${what}; ${await summary()}`);
  }
  const seat = (i, who) => until(async () => (await fact(i, 'Seat')) === who, `seat ${i} belongs to ${who}`);
  const stage = (i, text) => until(async () => (await fact(i, 'Client')) === text, `client ${i} is ${text}`);
  async function reset() {
    await page.click('#reset');
    await until(async () => (await fact(1, 'Checksum')).includes('matches'), 'a fresh match compares checksums');
  }
  async function cutOff(i) {
    await pick(i);
    await main('Cut the network');
    await stage(i, 'Offline');
    await seat(i, 'Computer');
  }

  await until(async () => (await fact(1, 'Checksum')).includes('matches') && (await fact(2, 'Checksum')).includes('matches'), 'checksums match');
  ok('three clients play and their checksums match the host');

  // Slow motion leaves time to see each state
  await cutOff(2);
  ok('a client cut off goes offline and the computer takes its seat');
  await page.screenshot({ path: join(outDir, 'covered.png') });
  await page.check('#slow');
  await main('Reconnect');
  await until(async () => (await summary()).includes('is connected, but the computer still controls the seat'), 'connected without control');
  if ((await fact(2, 'Seat')) !== 'Computer') throw new Error('the seat was returned before verification');
  await page.screenshot({ path: join(outDir, 'connected.png') });
  ok('reconnected, it is shown as connected while the computer still has the seat');
  await page.uncheck('#slow');
  await seat(2, 'Player');
  await log('the checksum of Client C matches');
  await log('Client C is verified');
  if ((await page.locator('#steps .done').count()) !== 6) throw new Error('not every step is done');
  ok('after its checksum matched the player is in control again');

  await cutOff(2);
  await page.click('#corrupt');
  await main('Reconnect');
  await until(async () => (await summary()).startsWith('Not returned: its checksum differs'), 'the spoiled return is refused');
  if ((await fact(2, 'Seat')) !== 'Computer') throw new Error('a diverged client got its seat');
  await page.screenshot({ path: join(outDir, 'refused.png') });
  await main('Reconnect');
  await log('a full snapshot');
  await seat(2, 'Player');
  ok('a diverged world is refused, and the next attempt recovers from a snapshot');

  await cutOff(1);
  await page.uncheck('#allowed');
  await main('Reconnect');
  await until(async () => (await summary()).includes('the host does not admit it'), 'the barred return is refused');
  if ((await fact(1, 'Seat')) !== 'Computer') throw new Error('a barred client got its seat');
  await page.check('#allowed');
  await main('Reconnect');
  await seat(1, 'Player');
  ok('a barred client stays out until it is allowed back');

  await cutOff(0);
  await client(1).locator('.host').waitFor({ state: 'visible' });
  await main('Reconnect');
  await seat(0, 'Player');
  if (!(await client(1).locator('.host').isVisible())) throw new Error('Client B should still host');
  ok('a lost host is replaced and comes back as a guest');

  await reset();
  await pick(2);
  await page.click('#corrupt');
  await stage(2, 'Offline');
  await log('does not match');
  ok('a client that diverges during play is dropped');

  await reset();
  await pick(1);
  await page.selectOption('#latency', '300');
  await main('Freeze');
  await page.waitForTimeout(1500);
  await main('Unfreeze');
  await page.waitForTimeout(3000);
  await stage(1, 'Playing');
  ok('a slow client that freezes briefly catches up');

  await reset();
  await page.uncheck('#autopilot');
  const pixels = i => client(i).locator('canvas').evaluate(c => c.toDataURL());
  await page.waitForTimeout(3500);
  const before = await pixels(0);
  await client(0).locator('.field').click({ position: { x: 20, y: 20 } });
  await until(async () => (await pixels(0)) !== before, 'a tap steers the ship');
  await page.waitForTimeout(3500);
  const tapped = await pixels(0);
  await client(0).locator('.field').focus();
  await page.keyboard.press('ArrowRight');
  await until(async () => (await pixels(0)) !== tapped, 'an arrow key steers the ship');
  await page.locator('.client input').nth(0).focus();
  await page.keyboard.press('ArrowRight');
  if ((await page.locator('#target').innerText()) !== 'Client B') throw new Error('arrow keys should choose the next client');
  ok('ships and the client choice work by tap and by keyboard');

  for (const [dir, width] of [['rtl', 1280], ['ltr', 390], ['rtl', 320]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(d => { document.documentElement.dir = d; }, dir);
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error(`the page scrolls sideways at ${width} ${dir}`);
    await page.screenshot({ path: join(outDir, `${dir}-${width}.png`), fullPage: true });
  }
  ok('no sideways scrolling on phones or right to left');

  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
  console.log(`all ${step} checks passed; screenshots in ${outDir}`);
} catch (e) {
  console.error(`not ok - ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await vite.close();
}

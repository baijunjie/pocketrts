#!/usr/bin/env node
/**
 * End-to-end check of the lockstep playground in a real Chrome. Not part of `pnpm test`: run
 * `CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/lockstep-demo e2e`.
 *
 * Starts a Vite dev server on a free port and checks, each from a fresh match: the three players report the same
 * checksums while the ships move; latency keeps them identical; a desynced player is dropped by the host; a frozen
 * player is waited for and then dropped for stalling; a frozen host is replaced by the next player and leaves once
 * thawed; a player cut off leaves while the others carry on. Everything it starts is stopped before it exits.
 * Screenshots go to E2E_OUT (default: a temp directory).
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

const vite = await createViteServer({ root: appDir, configFile: resolve(appDir, 'vite.config.ts'), server: { port: 0, strictPort: false }, logLevel: 'error' });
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

  const player = i => page.locator('.player').nth(i);
  const textOf = (i, sel) => player(i).locator(sel).innerText();
  /** Poll until `cond` holds, or fail with `what`. */
  async function until(cond, what) {
    const deadline = Date.now() + TIMEOUT;
    while (Date.now() < deadline) {
      if (await cond()) return;
      await page.waitForTimeout(100);
    }
    throw new Error(`timed out: ${what}`);
  }
  const isOut = async i => (await player(i).getAttribute('class')).includes('out');
  const isHost = async i => (await player(i).locator('.badge.host').count()) > 0;
  /** Every listed player shows the same last reported checksum (at the same turn). */
  async function sameChecks(ids) {
    await until(async () => {
      const seen = await Promise.all(ids.map(i => textOf(i, '.last-check')));
      return seen[0] !== '—' && seen.every(t => t === seen[0]);
    }, `players ${ids.join(', ')} report the same checksum`);
    return textOf(ids[0], '.last-check');
  }
  async function restart() {
    await page.click('#restart');
    await until(async () => (await textOf(0, '.status')).startsWith('Phase: running'), 'the match runs');
  }

  await until(async () => (await textOf(0, '.status')).startsWith('Phase: running'), 'the match runs');
  await page.waitForTimeout(3000);
  ok(`three players report the same checksum while ships move (${await sameChecks([0, 1, 2])})`);
  await page.screenshot({ path: join(outDir, 'running.png') });

  await player(1).locator('select').selectOption('300');
  await player(0).locator('canvas').click({ position: { x: 40, y: 40 } });
  await page.waitForTimeout(3000);
  ok(`with +300 ms on P1 the checksums still agree (${await sameChecks([0, 1, 2])})`);
  await player(1).locator('select').selectOption('800');
  await page.waitForTimeout(3000);
  await player(1).locator('select').selectOption('0');
  await page.waitForTimeout(8000);
  if (await isOut(1)) throw new Error(`P1 dropped after lowering its latency: ${await textOf(1, '.status')}`);
  ok(`lowering the latency again keeps every message in order (${await sameChecks([0, 1, 2])})`);

  await restart();
  // With latency: the verdict must still arrive although the host closes the link right after sending it
  await player(2).locator('select').selectOption('300');
  await page.waitForTimeout(1000);
  await player(2).getByRole('button', { name: 'Desync' }).click();
  await until(() => isOut(2), 'P2 is dropped for desync');
  if (!(await textOf(2, '.status')).includes('out of sync')) throw new Error(`P2 status: ${await textOf(2, '.status')}`);
  await page.waitForTimeout(1500);
  ok(`a desynced player is dropped by the host; the others still agree (${await sameChecks([0, 1])})`);

  await restart();
  await player(2).getByRole('button', { name: 'Freeze' }).click();
  await until(async () => (await textOf(0, '.status')).includes('waiting for P2'), 'the host waits for P2');
  ok('the host halts and shows it is waiting for the frozen player');
  await page.screenshot({ path: join(outDir, 'waiting.png') });
  await until(async () => {
    const s = await textOf(0, '.status');
    return s.startsWith('Phase: running') && s.includes('sees P0, P1');
  }, 'the host drops P2 and resumes');
  ok('the frozen player is dropped for stalling and the match resumes without it');
  // Thawed, it handles what arrived meanwhile, the host's verdict included
  await player(2).getByRole('button', { name: 'Unfreeze' }).click();
  await until(() => isOut(2), 'P2 learns it was dropped');
  if (!(await textOf(2, '.status')).includes('held everyone up')) throw new Error(`P2 status: ${await textOf(2, '.status')}`);
  ok('once thawed, the dropped player learns why');

  await restart();
  await player(1).getByRole('button', { name: 'Freeze' }).click();
  await page.waitForTimeout(1500);
  await player(1).getByRole('button', { name: 'Unfreeze' }).click();
  await page.waitForTimeout(2000);
  if (await isOut(1)) throw new Error('P1 was dropped after a short freeze');
  ok(`a short freeze is caught up without a drop (${await sameChecks([0, 1, 2])})`);

  await restart();
  await player(0).getByRole('button', { name: 'Freeze' }).click();
  await until(async () => (await isHost(1)) && (await textOf(2, '.status')).includes('sees P1, P2'), 'P1 takes over');
  await page.waitForTimeout(1500);
  ok(`a frozen host is replaced by the next player (${await sameChecks([1, 2])})`);
  // Thawed, the old host leaves instead of playing on alone next to the new one
  await player(0).getByRole('button', { name: 'Unfreeze' }).click();
  await until(() => isOut(0), 'P0 leaves after thawing');
  if (!(await textOf(0, '.status')).includes('froze for so long')) throw new Error(`P0 status: ${await textOf(0, '.status')}`);
  await page.waitForTimeout(1500);
  if (!(await isHost(1)) || (await isOut(1)) || (await isOut(2))) throw new Error('P1 and P2 should carry on with P1 as host');
  ok(`once thawed, the replaced host leaves as frozen; the others carry on (${await sameChecks([1, 2])})`);

  await restart();
  await player(2).getByRole('button', { name: 'Cut off' }).click();
  await until(() => isOut(2), 'P2 leaves');
  await until(async () => (await textOf(0, '.status')).includes('sees P0, P1'), 'P0 carries on with P1');
  await page.waitForTimeout(1500);
  ok(`a player cut off leaves; the others carry on (${await sameChecks([0, 1])})`);
  await page.screenshot({ path: join(outDir, 'cut-off.png') });

  await page.setViewportSize({ width: 390, height: 900 });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflow) throw new Error('the page scrolls sideways at phone width');
  await page.screenshot({ path: join(outDir, 'phone.png'), fullPage: true });
  ok('no sideways scrolling at phone width');

  if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
  console.log(`all ${step} checks passed; screenshots in ${outDir}`);
} catch (e) {
  console.error(`not ok - ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await vite.close();
}

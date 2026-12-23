#!/usr/bin/env node
/**
 * End-to-end check of the demo in a real Chrome, over a real local signaling service and real WebRTC links.
 * Not part of `pnpm test`: run `CHROME_PATH=/path/to/chrome pnpm --filter @pocketrts/netplay-demo e2e`.
 *
 * Starts the Node signaling service and a Vite dev server on free ports. First the simulated network, which must not
 * open any connection: ready and start, chat, a cut client covered and returned, a refused return and its retry, a new
 * host, back to the room, a host leaving the room, reset, and narrow and right-to-left layouts. Then on `#webrtc`: the two panels join,
 * chat, share a ready flag and hand the host over when Player A leaves, on desktop and mobile layouts. Then, in three
 * isolated browser contexts: hosting with a password, the room list, joining by code and from the list (wrong
 * password first), chat both ways, HostState changes seen alike, host migration after the host's page closes, room
 * sizes following the service limits, the name field locked in a room, leaving shown as a notice, a long default room
 * name cut to fit. A match over WebRTC follows: returning with the kept copy, a damaged copy replaced, a refusal by
 * the host, a page refresh, a lost host, back to the room and another match, giving up, and a match that is gone.
 * Last, (from a second dev server built with VITE_GAME) a page whose game the service does not serve.
 * Everything it starts is stopped before it exits. Screenshots go to E2E_OUT (default: a temp directory).
 *
 * Environment: CHROME_PATH (required), E2E_OUT, HEADED=1 to watch.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer as createViteServer } from 'vite';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appDir, '../..');
const chromePath = process.env.CHROME_PATH;
const outDir = process.env.E2E_OUT || join(tmpdir(), 'pocketrts-netplay-e2e');
const TIMEOUT = 30_000;

if (!chromePath) {
  console.error('Set CHROME_PATH to a Chrome or Chromium executable.');
  process.exit(2);
}

function freePort() {
  return new Promise((ok, fail) => {
    const s = createNetServer();
    s.once('error', fail);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });
}

function startSignal(port) {
  const child = spawn('pnpm', ['--filter', '@pocketrts/signal', 'dev'], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // own process group, so pnpm and its children stop together
  });
  const ready = new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error('signaling service did not start')), TIMEOUT);
    let out = '';
    const onData = d => {
      out += d;
      if (out.includes('listening')) {
        clearTimeout(timer);
        ok();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', d => process.stderr.write(`[signal] ${d}`));
    child.once('exit', code => {
      clearTimeout(timer);
      fail(new Error(`signaling service exited (${code}): ${out}`));
    });
  });
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  };
  return { ready, stop };
}

let step = 0;
function ok(text) {
  console.log(`  ok ${++step} - ${text}`);
}

function assertEqual(actual, expected, text) {
  if (actual !== expected) throw new Error(`${text}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const text = (page, sel) => page.locator(sel).innerText();

async function openPage(browser, name) {
  const context = await browser.newContext({ viewport: { width: 640, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT);
  page.on('pageerror', e => console.error(`[${name}] page error: ${e.message}`));
  page.on('console', m => {
    if (m.type() === 'error' || m.type() === 'warning') console.error(`[${name}] ${m.type()}: ${m.text()}`);
  });
  await page.goto(new URL('client.html', baseUrl).href);
  await page.fill('#name', name);
  return { context, page };
}

/** Wait until every page shows the same text in `sel`, and return it. */
async function sameText(pages, sel, accept = () => true) {
  const deadline = Date.now() + TIMEOUT;
  let seen = [];
  while (Date.now() < deadline) {
    seen = await Promise.all(pages.map(p => text(p, sel)));
    if (seen.every(t => t === seen[0]) && accept(seen[0])) return seen[0];
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`${sel} differs: ${JSON.stringify(seen)}`);
}

/** The default view: three clients on the network inside the page. */
async function simulated() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(TIMEOUT);
  const problems = [];
  page.on('pageerror', e => problems.push(e.message));
  page.on('websocket', s => {
    if (new URL(s.url()).host !== new URL(baseUrl).host) problems.push(`opened ${s.url()}`);
  });
  page.on('request', r => {
    if (/client\.html/.test(r.url()) || !r.url().startsWith(baseUrl)) problems.push(`requested ${r.url()}`);
  });
  await page.goto(baseUrl);
  const client = i => page.locator('.client').nth(i);
  const fact = (i, term, value) => client(i).locator('dl div', { hasText: term }).locator('dd').filter({ hasText: value }).waitFor();
  const summary = value => page.locator('#summary').filter({ hasText: value }).waitFor();
  const pick = i => client(i).locator('input').check();
  const main = label => page.locator('#main:not([aria-disabled=true])').filter({ hasText: label }).click();
  const log = value => page.locator('#log li', { hasText: value }).first().waitFor();

  await summary('Client C is in room');
  await client(1).getByRole('button', { name: 'Ready', exact: true }).click();
  await fact(1, 'Seat', /^Ready$/);
  await page.fill('#text', 'hello from C');
  await page.keyboard.press('Enter');
  for (const i of [0, 1, 2]) await client(i).locator('.chat li', { hasText: 'hello from C' }).waitFor();
  await main('Get ready and start');
  for (const i of [0, 1, 2]) await fact(i, 'Client', 'Playing');
  ok('simulated: three clients share a room, chat, get ready and start');

  await main('Cut the network');
  await fact(2, 'Client', 'Offline');
  await fact(2, 'Seat', 'Computer');
  await client(0).locator('.lane.computer').waitFor();
  assertEqual(await page.locator('#say button').isDisabled(), true, 'no chat while offline');
  await page.check('#spoil');
  await main('Reconnect');
  await summary('was refused. The computer keeps the seat');
  await fact(2, 'Client', 'Verifying');
  await fact(2, 'Seat', 'Computer');
  assertEqual(await client(2).getByRole('button', { name: 'Advance' }).getAttribute('aria-disabled'), 'true', 'no control before the check');
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, 'simulated-refused.png') });
  await page.uncheck('#spoil');
  await page.uncheck('#allowed');
  await main('Verify again');
  await log('the host does not admit it');
  await page.check('#allowed');
  await main('Verify again');
  await summary('is verified and its player is in control again');
  assertEqual(await page.locator('#say button').isEnabled(), true, 'chat restored');
  assertEqual(await page.locator('#steps .done').count(), 6, 'every step done');
  await client(2).getByRole('button', { name: 'Advance' }).click();
  ok('simulated: a cut client is covered, refused while it differs or is barred, and then gets its seat back');

  await pick(0);
  await main('Cut the network');
  await summary('The match has no host right now');
  await log('is the new host');
  await main('Reconnect');
  await summary('Client A is verified');
  assertEqual(await client(0).locator('.host').isVisible(), false, 'the old host is a guest');
  ok('simulated: a lost host is replaced through the signaling lease and returns as a guest');

  await main('Cut the network');
  await page.locator('#attempts', { hasText: /^Attempt [3-9] starts in/ }).waitFor();
  await page.click('#give-up');
  await summary('Client A is in no room');
  await client(1).locator('.lane.computer').waitFor();
  ok('simulated: a client retries with growing waits until it gives up, and the computer keeps its seat');

  await page.click('#finish');
  await pick(1);
  await main('Back to the room');
  await summary('Client B is in room');
  await pick(0);
  await main('Join the room');
  await summary('Client A is in room');
  const hosting = (await client(1).locator('.host').isVisible()) ? 1 : 2;
  await pick(hosting);
  await page.click('#leave');
  await summary('It can join the others');
  await main('Join the room');
  await summary('is in room');
  await main('Get ready and start');
  for (const i of [0, 1, 2]) await fact(i, 'Client', 'Playing');
  for (const i of [0, 1, 2]) {
    await pick(i);
    await main('Cut the network');
  }
  await main('Reconnect');
  await log('Client C cannot return: the match no longer exists');
  await page.click('#reset');
  await fact(2, 'Client', 'In the room');
  await main('Get ready and start');
  for (const i of [0, 1, 2]) await fact(i, 'Client', 'Playing');
  ok('simulated: back in the room, the host leaves and rejoins, and a match that everybody left cannot be resumed');

  for (const [dir, width] of [['rtl', 1280], ['ltr', 390], ['rtl', 320]]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(d => { document.documentElement.dir = d; }, dir);
    assertEqual(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `page fits ${width} ${dir}`);
    await page.screenshot({ path: join(outDir, `simulated-${dir}-${width}.png`), fullPage: true });
  }
  const advance = client(0).getByRole('button', { name: 'Advance' });
  for (let i = 0; i < 24; i++) await advance.click();
  await summary('won the race');
  await page.locator('.client > button[aria-disabled="false"]').first().waitFor({ state: 'detached' });
  await page.click('#reset');
  await fact(2, 'Client', 'In the room');
  assertEqual(problems.join('; '), '', 'no errors and no connection outside the page');
  await context.close();
  ok('simulated: narrow and right-to-left layouts fit, reset opens a fresh room, and nothing left the page');
}

/** A match between three isolated browsers, and every way back into it. */
async function recovery() {
  const pages = await Promise.all(['Ann', 'Ben', 'Cyd'].map(name => openPage(browser, name)));
  const [ann, ben, cyd] = pages.map(p => p.page);
  const all = [ann, ben, cyd];
  const status = (p, value) => p.locator('#match-status', { hasText: value }).waitFor();
  const inControl = p => status(p, 'You control your seat.');
  const log = (p, value) => p.locator('#chat li', { hasText: value }).last().waitFor();
  const count = (p, value) => p.locator('#chat li', { hasText: value }).count();
  const covered = (p, member) => p.locator(`#lanes li.computer[data-member="${member}"]`).waitFor();
  const away = async (p, onlooker, member) => {
    await p.click('#cut');
    await covered(onlooker, member);
  };
  const shot = (p, name) => p.screenshot({ path: join(outDir, `match-${name}.png`), fullPage: true });
  mkdirSync(outDir, { recursive: true });

  await ann.click('#create');
  await ann.locator('#room-code').filter({ hasText: /^[A-Z0-9]{6}$/ }).waitFor();
  const code = await text(ann, '#room-code');
  for (const [i, p] of [ben, cyd].entries()) {
    await p.fill('#code', code);
    await p.click('#join-code');
    await p.locator('#members li').nth(i + 1).waitFor();
    await p.locator('#ready:enabled').click();
  }
  await ann.locator('#start:enabled').click();
  for (const p of all) await inControl(p);
  await cyd.click('#advance');
  await ann.waitForFunction(() => document.querySelector('#lanes li[data-member="2"] progress').value === 1);
  ok('match: three browsers start a match over WebRTC');

  await cyd.fill('#chat-input', 'before the cut');
  await cyd.click('#send');
  await log(ann, 'Cyd: before the cut');
  await cyd.locator('#cut:enabled').click();
  await covered(ann, 2);
  await cyd.locator('#match-attempt', { hasText: /^Attempt [2-9] in/ }).waitFor();
  await status(cyd, 'Your network is cut');
  await shot(cyd, 'waiting');
  await cyd.click('#retry');
  await inControl(cyd);
  await log(cyd, 'with the copy kept here');
  assertEqual(await count(cyd, 'You control your seat again'), 1, 'one return');
  assertEqual(await count(cyd, 'rebuilt from the match'), 0, 'no rebuild');
  await cyd.fill('#chat-input', 'back online');
  await cyd.click('#send');
  await log(ann, 'Cyd: back online');
  await log(ben, 'Cyd: back online');
  ok('match: a cut client retries, returns once with the copy it kept and can chat immediately');

  await away(cyd, ann, 2);
  await cyd.click('#damage');
  await cyd.click('#retry');
  await log(cyd, 'does not match the host. It is discarded');
  await log(cyd, 'rebuilt from the match');
  await inControl(cyd);
  await log(ann, 'Checksum of Cyd: does not match');
  assertEqual(await count(cyd, 'You control your seat again'), 2, 'one more return');
  await sameSum(all);
  ok('match: a damaged copy is refused, rebuilt on the next connection and then accepted');

  await ann.locator('#returns input[value="2"]').uncheck();
  await away(cyd, ann, 2);
  await cyd.click('#retry');
  await status(cyd, 'the host does not let you back');
  await covered(ann, 2);
  assertEqual(await cyd.locator('#advance').isDisabled(), true, 'no control while refused');
  await shot(cyd, 'refused');
  await ann.locator('#returns input[value="2"]').check();
  await cyd.click('#retry');
  await inControl(cyd);
  ok('match: the host refuses a return until it changes its mind');

  await ben.reload();
  await inControl(ben);
  await log(ben, 'rebuilt from the match');
  await sameSum(all);
  ok('match: a refreshed page returns to its seat with a rebuilt copy');

  await ann.click('#cut');
  await status(ben, 'The host is gone');
  await Promise.race([ben, cyd].map(p => p.locator('#role', { hasText: 'You are the host.' }).waitFor()));
  await ann.click('#retry');
  await inControl(ann);
  const [host, guest] = (await text(ben, '#role')) === 'You are the host.' ? [ben, cyd] : [cyd, ben];
  assertEqual(await ann.locator('#role').innerText() === 'You are the host.', false, 'the old host is a guest');
  await sameSum(all);
  await shot(ann, 'new-host');
  ok('match: the service names a new host, and the old one returns as a guest');

  await host.locator('#finish:enabled').click();
  for (const p of all) await p.locator('#match').waitFor({ state: 'hidden' });
  for (const p of all) await p.locator('#members li').nth(2).waitFor();
  await guest.locator('#ready:enabled').click();
  await ann.locator('#ready:enabled').click();
  await host.locator('#start:enabled').click();
  for (const p of all) await inControl(p);
  ok('match: everybody returns to the room, and another match starts there');

  // Reuse the metadata only. A partial record must never reach the race renderer.
  const metadata = await guest.evaluate(() => {
    const { url, version, game } = JSON.parse(sessionStorage.getItem('netplay-demo.match.'));
    return { url, version, game };
  });
  await guest.locator('#cut:enabled').click();
  await covered(host, guest === ben ? 1 : 2);
  await guest.click('#give-up');
  await guest.locator('#notice', { hasText: 'You gave up your seat.' }).waitFor();
  assertEqual(await guest.evaluate(() => sessionStorage.length), 0, 'the ticket is gone');
  await inControl(host);
  ok('match: giving up leads to the lobby, and the match goes on');

  await ann.locator('#cut:enabled').click();
  await covered(host, 0);
  await host.click('#leave');
  await host.locator('#lobby').waitFor();
  await ann.click('#retry');
  await ann.locator('#error', { hasText: 'The match no longer exists.' }).waitFor();
  assertEqual(await ann.evaluate(() => sessionStorage.length), 0, 'the ticket is gone');
  await shot(ann, 'expired');
  ok('match: nobody is left, so the last client stops trying and says why');
  await guest.evaluate(meta => sessionStorage.setItem('netplay-demo.match.', JSON.stringify({
    ...meta, ticket: { self: 1, match: 'absent', token: 'absent' }, setup: { phase: 'playing' },
  })), metadata);
  await guest.reload();
  await guest.locator('#create:enabled').waitFor();
  assertEqual(await guest.evaluate(() => sessionStorage.length), 0, 'malformed setup discarded');
  ok('match: a partial saved setup is cleared and the lobby remains usable');
  for (const p of pages) await p.context.close();
}

/** Every client shows the same checksum for the same frame. */
async function sameSum(pages) {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    const seen = await Promise.all(pages.map(p => p.evaluate(() =>
      ['frame', 'sum'].map(id => document.getElementById(id).textContent).join())));
    const frames = new Set(seen.map(s => s.split(',')[0]));
    if (frames.size === 1 && !frames.has('—')) return assertEqual(new Set(seen).size, 1, `checksums ${seen}`);
  }
  throw new Error('the clients never showed the same frame');
}

let baseUrl = '';
const signalPort = await freePort();
const webPort = await freePort();
const signal = startSignal(signalPort);
let vite;
let unregisteredVite;
let browser;
let failed = false;
const stopAll = async () => {
  await browser?.close().catch(() => {});
  await vite?.close().catch(() => {});
  await unregisteredVite?.close().catch(() => {});
  signal.stop();
};
process.once('SIGINT', () => void stopAll().then(() => process.exit(130)));

try {
  await signal.ready;
  process.env.VITE_SIGNAL_URL = `ws://127.0.0.1:${signalPort}`;
  vite = await createViteServer({
    root: appDir,
    configFile: join(appDir, 'vite.config.ts'),
    logLevel: 'warn',
    server: { hmr: false, watch: null, host: '127.0.0.1', port: webPort, strictPort: true },
  });
  await vite.listen();
  baseUrl = `http://127.0.0.1:${webPort}/`;
  console.log(`signal ws://127.0.0.1:${signalPort}/demo, page ${baseUrl}`);

  browser = await chromium.launch({
    executablePath: chromePath,
    headless: process.env.HEADED !== '1',
    // Plain host candidates, so two contexts of one browser link without mDNS resolution
    args: ['--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  await simulated();

  const playground = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await playground.newPage();
  page.setDefaultTimeout(TIMEOUT);
  await page.goto(baseUrl);
  await page.getByRole('link', { name: 'Real WebRTC' }).click();
  const players = ['#player-a', '#player-b'].map(id => page.frameLocator(id + ' iframe'));
  const [host, guest] = players;
  // Until its script runs, the form would submit natively and reload the frame
  for (const p of players) await p.locator('#status[data-connected="true"]').waitFor();
  await host.locator('#create').click();
  await host.locator('#room-code').filter({ hasText: /^[A-Z0-9]{6}$/ }).waitFor();
  await guest.locator('#code').fill(await text(host, '#room-code'));
  await guest.locator('#join-code').click();
  await host.locator('#members li').nth(1).waitFor();
  await guest.locator('#chat-input').fill('Hello from the second panel');
  await guest.locator('#send').click();
  await host.locator('#chat li', { hasText: 'Hello from the second panel' }).waitFor();
  await guest.locator('#ready').click();
  for (const p of players) await p.locator('#members li[data-member="1"] .badge.ready').waitFor();
  mkdirSync(outDir, { recursive: true });
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    const [a, b] = await page.locator('.players section').evaluateAll(nodes =>
      nodes.map(node => ({ x: node.offsetLeft, y: node.offsetTop })));
    assertEqual(a.x === b.x && b.y > a.y, width === 375, 'panels stack on mobile');
    assertEqual(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true, 'page fits viewport');
    await page.screenshot({ path: join(outDir, 'playground-' + width + '.png'), fullPage: true });
  }
  // Player A leaves: Player B becomes the host
  await host.locator('#leave').click();
  await host.locator('#lobby').waitFor();
  await guest.locator('#members li[data-member="1"] .badge.host').waitFor();
  await guest.locator('#role', { hasText: 'You are the host.' }).waitFor();
  await playground.close();
  ok('two panels in a single tab join, chat, share the ready flag and hand the host over, on desktop and mobile');

  const a = await openPage(browser, 'Alice');
  const b = await openPage(browser, 'Bob');

  // Host a room with a password
  await a.page.fill('#room-name', 'E2E room');
  await a.page.fill('#room-password', 'secret');
  await a.page.click('#create');
  await a.page.locator('#room').waitFor();
  const code = await a.page.locator('#room-code').innerText();
  if (!/^[A-Z0-9]{6}$/.test(code)) throw new Error(`unexpected room code ${code}`);
  ok(`Alice created a room, code ${code}`);

  // The room shows up in the other page's list
  const listed = b.page.locator('#rooms li', { hasText: 'E2E room' });
  await listed.waitFor();
  if (!(await listed.innerText()).includes('locked')) throw new Error('room not shown as locked');
  ok('Bob sees the room in the list (locked)');

  // Join by code
  await b.page.fill('#code', code);
  await b.page.fill('#join-password', 'secret');
  await b.page.click('#join-code');
  await b.page.locator('#room').waitFor();
  for (const p of [a.page, b.page]) await p.locator('#members li').nth(1).waitFor();
  assertEqual(await text(b.page, '#members li[data-member="0"] .badge.host'), 'host', 'Bob sees Alice as host');
  assertEqual(await b.page.locator('#name').isDisabled(), true, 'name field disabled in the room');
  ok('Bob joined by code; both see two members, Alice marked host; the name field is disabled in the room');

  // Chat both ways
  await a.page.fill('#chat-input', 'hello from Alice');
  await a.page.click('#send');
  await b.page.locator('#chat li', { hasText: 'Alice: hello from Alice' }).waitFor();
  await b.page.fill('#chat-input', 'hi from Bob');
  await b.page.click('#send');
  await a.page.locator('#chat li', { hasText: 'Bob: hi from Bob' }).waitFor();
  ok('chat messages arrive both ways');

  // Host-authoritative state: host renames the room, a member toggles ready
  await a.page.fill('#title-input', 'Renamed by host');
  await a.page.click('#set-title');
  await sameText([a.page, b.page], '#title', t => t === 'Renamed by host');
  await b.page.click('#ready');
  for (const p of [a.page, b.page]) await p.locator('#members li[data-member="1"] .badge.ready').waitFor();
  ok('HostState: title and ready flag identical on both pages');

  // A third page: wrong password first, then join from the list
  const c = await openPage(browser, 'Carol');
  await c.page.waitForFunction(() => [...document.querySelectorAll('#room-max option')].map(o => o.textContent).join() === '2,3,4,5,6,7,8');
  ok('room sizes offered follow the service limits (2–8)');
  await c.page.locator('#rooms li', { hasText: 'E2E room' }).waitFor();
  await c.page.fill('#join-password', 'wrong');
  await c.page.locator('#rooms li', { hasText: 'E2E room' }).locator('button').click();
  await c.page.locator('#error', { hasText: 'Wrong password.' }).waitFor();
  ok('Carol is refused with the demo\'s text for "password"');
  await c.page.fill('#join-password', 'secret');
  await c.page.locator('#rooms li', { hasText: 'E2E room' }).locator('button').click();
  await c.page.locator('#room').waitFor();
  for (const p of [a.page, b.page, c.page]) await p.locator('#members li').nth(2).waitFor();
  await sameText([b.page, c.page], '#title', t => t === 'Renamed by host');
  ok('Carol joined from the list and received the room state');

  // Host migration in the room phase: close the host's page
  await a.context.close();
  for (const p of [b.page, c.page]) {
    await p.locator('#members li').nth(1).waitFor();
    await p.locator('#members li[data-member="1"] .badge.host').waitFor();
    await p.waitForFunction(() => document.querySelectorAll('#members li').length === 2);
  }
  assertEqual(await text(b.page, '#role'), 'You are the host.', 'Bob is host');
  await b.page.waitForFunction(() => /^[A-Z0-9]{6}$/.test(document.querySelector('#room-code')?.textContent ?? ''));
  const newCode = await b.page.locator('#room-code').innerText();
  await sameText([b.page, c.page], '#title', t => t === 'Renamed by host');
  ok(`after Alice closed her page Bob is host on both pages, state kept, room registered again (${newCode})`);
  await b.page.fill('#title-input', 'New host title');
  await b.page.click('#set-title');
  await sameText([b.page, c.page], '#title', t => t === 'New host title');
  ok('HostState keeps working under the new host');

  mkdirSync(outDir, { recursive: true });
  const shots = [];
  for (const [name, p] of [['bob', b.page], ['carol', c.page]]) {
    const file = join(outDir, `netplay-e2e-${name}.png`);
    await p.screenshot({ path: file, fullPage: true });
    shots.push(file);
  }
  // Side by side, in a scratch page of the same browser
  const imgs = await Promise.all([b.page, c.page].map(p => p.screenshot({ fullPage: true })));
  const sheet = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
  await sheet.setContent(
    `<body style="margin:0;display:flex;gap:20px;background:#888">${imgs.map(i => `<img style="width:640px" src="data:image/png;base64,${i.toString('base64')}">`).join('')}</body>`,
  );
  const both = join(outDir, 'netplay-e2e.png');
  await sheet.screenshot({ path: both, fullPage: true });
  console.log(`screenshots: ${[both, ...shots].join(', ')}`);

  // Leaving on purpose is a plain notice, not an error; the name can be changed again in the lobby
  await c.page.click('#leave');
  await c.page.locator('#lobby').waitFor();
  assertEqual(await text(c.page, '#notice'), 'You left the room.', 'notice after leaving');
  assertEqual(await text(c.page, '#error'), '', 'no error after leaving');
  assertEqual(await c.page.locator('#name').isDisabled(), false, 'name field enabled in the lobby');
  ok('Carol left: "You left the room." shown as a notice, no error, name editable again');

  // The default room name is cut to the service's text limit
  await c.page.fill('#name', 'C'.repeat(32));
  await c.page.fill('#room-name', '');
  await c.page.click('#create');
  await c.page.locator('#room').waitFor();
  assertEqual(await text(c.page, '#title'), `${'C'.repeat(32)}'s room`.slice(0, 32), 'default room name');
  ok('a default room name from a 32-character player name is cut to 32 characters and accepted');

  await recovery();

  // A game id the service does not serve: a second dev server built with VITE_GAME, same signaling service
  const unregisteredPort = await freePort();
  process.env.VITE_GAME = 'e2e-unregistered';
  try {
    unregisteredVite = await createViteServer({
      root: appDir,
      configFile: join(appDir, 'vite.config.ts'),
      logLevel: 'warn',
      server: { hmr: false, watch: null, host: '127.0.0.1', port: unregisteredPort, strictPort: true },
    });
    await unregisteredVite.listen();
  } finally {
    delete process.env.VITE_GAME;
  }
  const d = await (await browser.newContext()).newPage();
  d.setDefaultTimeout(TIMEOUT);
  await d.goto(`http://127.0.0.1:${unregisteredPort}/client.html`);
  await d.locator('#status', { hasText: 'does not serve the game "e2e-unregistered"' }).waitFor();
  // Still shown after the client would have retried: it does not reconnect, so "Connecting" never comes back
  await new Promise(r => setTimeout(r, 1500));
  const status = await text(d, '#status');
  if (status.includes('Connecting')) throw new Error(`status went back to connecting: ${status}`);
  for (const id of ['room-name', 'room-password', 'room-max', 'create', 'code', 'join-password', 'join-code']) {
    assertEqual(await d.locator(`#${id}`).isDisabled(), true, `#${id} disabled`);
  }
  // Set at startup from LIMITS.textLen (32), not written in the page
  for (const id of ['name', 'room-name', 'room-password', 'join-password']) {
    assertEqual(await d.locator(`#${id}`).getAttribute('maxlength'), '32', `#${id} maxlength`);
  }
  ok('a page with an unregistered game id shows the demo\'s "game" text instead of "Connecting", with every create and join control disabled');
  console.log(`all ${step} checks passed`);
} catch (e) {
  failed = true;
  console.error(`not ok - ${e instanceof Error ? e.stack : e}`);
} finally {
  await stopAll();
}
process.exit(failed ? 1 : 0);

/** Lockstep playground: one card per simulated player (field, state, controls), an event log and the render loop. */
import { Match, name, type Peer } from './sim.js';
import { FIELD_H, FIELD_W } from './world.js';
import './style.css';

const PLAYERS = 3;
const COLORS = ['#3f7d4f', '#2f6f8f', '#a2572f'];
const LATENCIES = [0, 100, 300, 800];
/** How often (ms) each running player's autopilot picks a new target. */
const AUTOPILOT_MS = 2500;

const $ = <T extends HTMLElement>(sel: string, root: ParentNode = document): T => root.querySelector<T>(sel)!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

interface Card {
  root: HTMLElement;
  badges: HTMLElement;
  status: HTMLElement;
  canvas: HTMLCanvasElement;
  slot: HTMLElement;
  check: HTMLElement;
  lastCheck: HTMLElement;
  latency: HTMLSelectElement;
  freeze: HTMLButtonElement;
  cut: HTMLButtonElement;
  desync: HTMLButtonElement;
}

let match: Match;
let cards: Card[] = [];
const log = $<HTMLOListElement>('#log');
const autopilot = $<HTMLInputElement>('#autopilot');

function addLog(text: string): void {
  const li = el('li', { textContent: text });
  log.prepend(li);
  while (log.children.length > 40) log.lastElementChild!.remove();
}

function buildCard(p: Peer): Card {
  const id = p.id;
  const label = name(id);
  const canvas = el('canvas', { width: FIELD_W * 2, height: FIELD_H * 2 });
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', `${label}'s world; click to move its ship`);
  canvas.onclick = e => {
    const r = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - r.left) / r.width) * FIELD_W);
    const y = Math.floor(((e.clientY - r.top) / r.height) * FIELD_H);
    match.move(match.peers[id], Math.min(Math.max(x, 0), FIELD_W - 1), Math.min(Math.max(y, 0), FIELD_H - 1));
  };
  const latency = el('select', {}, ...LATENCIES.map(ms => el('option', { value: String(ms), textContent: ms ? `+${ms} ms` : 'none' })));
  latency.onchange = () => {
    match.peers[id].latency = Number(latency.value);
    addLog(`${name(id)}'s latency: ${latency.value === '0' ? 'none' : `+${latency.value} ms each way`}.`);
  };
  const freeze = el('button', { type: 'button', textContent: 'Freeze' });
  freeze.onclick = () => match.setFrozen(match.peers[id], !match.peers[id].frozen);
  const cut = el('button', { type: 'button', textContent: 'Cut off' });
  cut.onclick = () => match.disconnect(match.peers[id]);
  const desync = el('button', { type: 'button', textContent: 'Desync' });
  desync.onclick = () => match.corrupt(match.peers[id]);
  const badges = el('span', { className: 'badges' });
  const status = el('p', { className: 'status' });
  status.setAttribute('aria-live', 'polite');
  const slot = el('dd'), check = el('dd'), lastCheck = el('dd', { className: 'last-check' });
  const root = el('section', { className: 'player' },
    el('h2', {}, el('span', { className: 'swatch', textContent: String(id) }), label, badges),
    status,
    canvas,
    el('dl', { className: 'stats' }, el('div', {}, el('dt', { textContent: 'Slot' }), slot), el('div', {}, el('dt', { textContent: 'Checksum' }), check),
      el('div', {}, el('dt', { textContent: 'Last reported to the host' }), lastCheck)),
    el('div', { className: 'controls' }, el('label', {}, 'Latency ', latency), el('div', { className: 'buttons' }, freeze, cut, desync)),
  );
  root.style.setProperty('--player', COLORS[id]);
  return { root, badges, status, canvas, slot, check, lastCheck, latency, freeze, cut, desync };
}

function start(): void {
  match?.end();
  log.replaceChildren();
  // The schedulers report status while the match is being built: render once the cards exist
  cards = [];
  match = new Match(PLAYERS, { changed: () => cards.length && render(), log: addLog });
  cards = match.peers.map(buildCard);
  $('#players').replaceChildren(...cards.map(c => c.root));
  addLog('Match started: P0 is the host.');
  render();
}

function render(): void {
  match.peers.forEach((p, i) => {
    const c = cards[i];
    if (!c) return;
    const ls = p.ls;
    const out = p.out !== null;
    c.root.classList.toggle('out', out);
    c.root.classList.toggle('frozen', p.frozen);
    c.badges.replaceChildren(
      ...(!out && ls.isHost ? [el('span', { className: 'badge host', textContent: 'host' })] : []),
      ...(p.frozen ? [el('span', { className: 'badge', textContent: 'frozen' })] : []),
      ...(p.cut && !out ? [el('span', { className: 'badge', textContent: 'cut off' })] : []),
      ...(out ? [el('span', { className: 'badge gone', textContent: 'out' })] : []),
    );
    const waiting = ls.waiting.filter(id => id !== p.id);
    const status = out ? `Out: it ${p.out}.`
      : p.frozen ? 'Frozen: not running, messages pile up.'
      : `${waiting.length ? `Halted, waiting for ${waiting.map(name).join(', ')}` : `Phase: ${ls.phase}`}`
        + `${ls.migrating ? ' · host changing' : ''} · sees ${[...p.members].map(name).join(', ')}`;
    // Assign only on change: the status is a live region, and render runs several times a second
    if (c.status.textContent !== status) c.status.textContent = status;
    c.slot.textContent = String(p.world.slot);
    const hex = (v: number): string => (v >>> 0).toString(16).padStart(8, '0');
    c.check.textContent = hex(p.world.checksum());
    c.lastCheck.textContent = p.lastCheck ? `turn ${p.lastCheck.turn}: ${hex(p.lastCheck.value)}` : '—';
    c.freeze.textContent = p.frozen ? 'Unfreeze' : 'Freeze';
    c.latency.disabled = c.freeze.disabled = out;
    c.cut.disabled = out || p.cut;
    c.desync.disabled = out || ls.isHost;
    c.desync.title = ls.isHost ? 'The host\'s checksum is the reference: desync another player' : '';
  });
}

function draw(): void {
  match.peers.forEach((p, i) => {
    const c = cards[i];
    if (!c) return;
    const g = c.canvas.getContext('2d')!;
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.fillStyle = '#f6f8f1';
    g.fillRect(0, 0, FIELD_W, FIELD_H);
    g.strokeStyle = '#e1e7dc';
    g.lineWidth = 1;
    for (let x = 25; x < FIELD_W; x += 25) g.strokeRect(x, -1, 0, FIELD_H + 2);
    for (let y = 25; y < FIELD_H; y += 25) g.strokeRect(-1, y, FIELD_W + 2, 0);
    p.world.ships.forEach((s, id) => {
      const color = s.alive ? COLORS[id] : '#b8c0b6';
      if (s.alive && (s.tx !== s.x || s.ty !== s.y)) {
        g.strokeStyle = color;
        g.setLineDash([3, 3]);
        g.beginPath();
        g.moveTo(s.x, s.y);
        g.lineTo(s.tx, s.ty);
        g.stroke();
        g.setLineDash([]);
      }
      g.fillStyle = color;
      g.beginPath();
      g.arc(s.x, s.y, id === p.id ? 9 : 7, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'white';
      g.font = 'bold 9px ui-monospace, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(id), s.x, s.y + 0.5);
    });
  });
}

let last = performance.now();
let lastRender = 0;
function loop(t: number): void {
  const dt = Math.min(Math.max((t - last) / 1000, 0), 1);
  last = t;
  match.frame(dt);
  draw();
  if (t - lastRender > 150) {
    lastRender = t;
    render();
  }
  requestAnimationFrame(loop);
}

// Render frames stop while the page is hidden; keep the schedulers' clocks and heartbeats going meanwhile. The page's
// visibility is not passed to the schedulers: every player lives in this page, so all of them would leave together
// after silentMs in another tab (Freeze shows a busy or background player instead)
setInterval(() => {
  if (document.hidden) match.frame(0);
}, 100);

setInterval(() => {
  if (!autopilot.checked) return;
  for (const p of match.peers) {
    if (Math.random() < 0.6) match.move(p, 15 + Math.floor(Math.random() * (FIELD_W - 30)), 15 + Math.floor(Math.random() * (FIELD_H - 30)));
  }
}, AUTOPILOT_MS);

$('#restart').onclick = start;
start();
requestAnimationFrame(loop);

/** Lockstep playground: draws the clients of a `Lab`, and lets the visitor break and restore the selected one. */
import type { MatchStage } from '@pocketrts/lockstep/kit';
import { Lab, name, type Client } from './lab.js';
import { FIELD_H, FIELD_W } from './world.js';
import './style.css';

const COLORS = ['#b5ef83', '#9edee0', '#f5c16a'];
const LATENCIES = [0, 100, 300, 800];
/** How far one arrow key press steers. */
const KEY_STEP = 40;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

/** Assign only on change: some of these are live regions, and render runs several times a second. */
function setText(e: Element, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

const STAGE: Record<MatchStage, string> = {
  loading: 'Loading', playing: 'Playing', offline: 'Offline', connecting: 'Connecting', restoring: 'Restoring',
  'catching-up': 'Catching up', verifying: 'Verifying', over: 'Finished', closed: 'Closed',
};

const STEPS = ['Connection lost', 'Computer holds the seat', 'Connected again', 'Missed frames replayed', 'Checksum matches', 'Player in control'];

let lab = new Lab(3, [1, 2]);
let selected = 2;

// ---- One panel per client ----------------------------------------------------------------------------------

interface Panel {
  root: HTMLElement;
  radio: HTMLInputElement;
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  link: HTMLElement;
  seat: HTMLElement;
  frame: HTMLElement;
  check: HTMLElement;
}

function buildPanel(id: number): Panel {
  const radio = el('input', { type: 'radio', name: 'client', value: String(id), checked: id === selected });
  radio.onchange = () => {
    selected = id;
    render();
  };
  const host = el('span', { className: 'host', textContent: 'host' });
  const canvas = el('canvas', { width: FIELD_W * 2, height: FIELD_H * 2 });
  const field = el('button', { type: 'button', className: 'field' }, canvas);
  field.setAttribute('aria-label', `Steer the ship of ${name(id)}. Click a point or use the arrow keys.`);
  const steer = (x: number, y: number) =>
    lab.move(id, Math.min(Math.max(Math.floor(x), 0), FIELD_W - 1), Math.min(Math.max(Math.floor(y), 0), FIELD_H - 1));
  field.onclick = e => {
    // Enter and Space also click a button, without a position
    if (!e.detail) return;
    const r = canvas.getBoundingClientRect();
    steer(((e.clientX - r.left) / r.width) * FIELD_W, ((e.clientY - r.top) / r.height) * FIELD_H);
  };
  field.onkeydown = e => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!by) return;
    e.preventDefault();
    const ship = lab.clients[id].world.ships[id];
    steer(ship.tx + by[0] * KEY_STEP, ship.ty + by[1] * KEY_STEP);
  };
  const link = el('dd'), seat = el('dd'), frame = el('dd'), check = el('dd');
  const fact = (term: string, value: HTMLElement) => el('div', {}, el('dt', { textContent: term }), value);
  const root = el('article', { className: 'client' },
    el('label', {}, radio, el('span', { className: 'name', textContent: name(id) }), host),
    field,
    el('dl', {}, fact('Client', link), fact('Seat', seat), fact('Frame', frame), fact('Checksum', check)));
  root.style.setProperty('--player', COLORS[id]);
  return { root, radio, host, canvas, link, seat, frame, check };
}

const panels = lab.clients.map(c => buildPanel(c.id));
$('#clients').append(...panels.map(p => p.root));
const steps = STEPS.map(text => el('li', { textContent: text }));
$('#steps').append(...steps);
$('#latency').append(...LATENCIES.map(ms => el('option', { value: String(ms), textContent: ms ? `+${ms} ms` : 'none' })));

// ---- What the selected client goes through -------------------------------------------------------------------

/** How many of STEPS the client has passed. Zero until it is first cut off. */
function progress(c: Client): number {
  const { stage, connected } = c.match;
  if (stage === 'playing') {
    if (!lab.net.connected(c.id)) return 0;
    return c.wasAway ? (lab.controller(c.id) === 'player' ? 6 : 5) : 0;
  }
  if (!connected) return lab.controller(c.id) === 'computer' ? 2 : 1;
  if (stage !== 'verifying') return 3;
  return c.check?.matches ? 5 : 4;
}

function summary(c: Client): string {
  const who = name(c.id);
  if (lab.net.host === null) return 'No verified client is left to continue the match. Reset to start again.';
  if (c.frozen) return `${who} is frozen. Its messages wait until it runs again.`;
  const computer = lab.controller(c.id) === 'computer';
  switch (c.match.stage) {
    case 'playing':
      if (!lab.net.connected(c.id)) return `The network of ${who} is down. Nobody has noticed yet.`;
      if (computer) return `${who} is verified. Control passes back in a moment.`;
      return c.wasAway ? `${who} is verified and its player is in control again.` : `${who} is connected and its player is in control.`;
    case 'offline':
      if (c.failure) return `Not returned: ${c.failure}. The computer keeps the seat.`;
      return computer ? `${who} is offline. The computer steers its ship.` : `${who} is offline. The host is about to hand its seat to the computer.`;
    case 'connecting': return `${who} is opening a new connection.`;
    default: return `${who} is connected, but the computer still controls the seat.`;
  }
}

// ---- Rendering -----------------------------------------------------------------------------------------------

function render(): void {
  lab.clients.forEach((c, i) => {
    const p = panels[i], { stage } = c.match;
    const computer = lab.controller(i) === 'computer';
    const linked = c.match.connected && lab.net.connected(i);
    p.root.classList.toggle('selected', i === selected);
    p.root.classList.toggle('away', !linked || c.frozen);
    p.host.hidden = lab.net.host !== i;
    setText(p.link, c.frozen ? 'Frozen' : c.match.connected && !linked ? 'Network down' : STAGE[stage]);
    p.link.dataset.tone = c.frozen || !linked ? 'bad' : stage === 'playing' ? 'good' : 'wait';
    setText(p.seat, computer ? 'Computer' : 'Player');
    p.seat.dataset.tone = computer ? 'wait' : 'good';
    const behind = lab.behind(i);
    // A few frames of difference are the normal network delay
    setText(p.frame, behind > 15 ? `${c.match.slot} (−${behind})` : String(c.match.slot));
    const isHost = lab.net.host === i;
    setText(p.check, isHost ? 'Reference' : !c.check ? '—' : c.check.matches ? '✓ matches' : '✕ differs');
    p.check.dataset.tone = isHost || !c.check ? '' : c.check.matches ? 'good' : 'bad';
  });

  const c = lab.clients[selected], { stage } = c.match;
  setText($('#target'), name(selected));
  setText($('#summary'), summary(c));
  const done = progress(c);
  steps.forEach((li, i) => {
    li.classList.toggle('done', i < done);
    if (i === done && done > 0) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  const main = $<HTMLButtonElement>('#main');
  const playing = c.match.connected && lab.net.connected(selected);
  setText(main, stage === 'offline' ? 'Reconnect' : playing ? 'Cut the network' : stage === 'connecting' ? 'Connecting…' : 'Waiting for the timeout…');
  // Not `disabled`: that would drop the keyboard focus halfway through the exercise
  main.setAttribute('aria-disabled', String(stage !== 'offline' && !playing));
  const freeze = $<HTMLButtonElement>('#freeze');
  setText(freeze, c.frozen ? 'Unfreeze' : 'Freeze');
  freeze.setAttribute('aria-disabled', String(!c.frozen && !c.match.connected));
  $<HTMLSelectElement>('#latency').value = String(lab.net.latency[selected]);
  $<HTMLInputElement>('#allowed').checked = !lab.barred.has(selected);
  renderLog();
}

let shown: Lab['log'][number] | undefined;
function renderLog(): void {
  if (lab.log[0] === shown) return;
  const fresh = lab.log.slice(0, shown ? Math.max(0, lab.log.indexOf(shown)) : undefined);
  shown = lab.log[0];
  const list = $('#log');
  list.prepend(...fresh.map(e => {
    const li = el('li', {}, el('time', { textContent: `${(e.at / 1000).toFixed(1)} s` }), el('span', { textContent: e.text }));
    li.dataset.kind = e.kind;
    return li;
  }));
  while (list.children.length > 60) list.lastElementChild!.remove();
}

function draw(): void {
  lab.clients.forEach((c, i) => {
    const g = panels[i].canvas.getContext('2d')!;
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.fillStyle = '#14261f';
    g.fillRect(0, 0, FIELD_W, FIELD_H);
    g.strokeStyle = '#294439';
    g.lineWidth = 1;
    g.beginPath();
    for (let x = 50; x < FIELD_W; x += 50) g.rect(x, -1, 0, FIELD_H + 2);
    for (let y = 50; y < FIELD_H; y += 50) g.rect(-1, y, FIELD_W + 2, 0);
    g.stroke();
    c.world.ships.forEach((s, id) => {
      g.strokeStyle = g.fillStyle = COLORS[id];
      g.lineWidth = 2;
      if (s.tx !== s.x || s.ty !== s.y) {
        g.setLineDash([4, 5]);
        g.beginPath();
        g.moveTo(s.x, s.y);
        g.lineTo(s.tx, s.ty);
        g.stroke();
        g.setLineDash([]);
      }
      const r = id === i ? 15 : 12;
      g.beginPath();
      // The computer's ships are square
      if (s.ai) g.rect(s.x - r, s.y - r, 2 * r, 2 * r);
      else g.arc(s.x, s.y, r, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#14261f';
      g.font = 'bold 16px ui-monospace, monospace';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(s.ai ? 'AI' : 'ABC'[id], s.x, s.y + 1);
    });
  });
}

// ---- Controls ------------------------------------------------------------------------------------------------

/** Act on the selected client unless the button is marked unavailable, then show the result at once. */
function on(id: string, act: () => void): void {
  const button = $<HTMLButtonElement>(id);
  button.onclick = () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    act();
    render();
  };
}

on('#main', () => {
  if (lab.clients[selected].match.stage === 'offline') void lab.reconnect(selected);
  else lab.cut(selected);
});
on('#freeze', () => lab.setFrozen(selected, !lab.clients[selected].frozen));
on('#corrupt', () => lab.corrupt(selected));
on('#reset', () => {
  lab.dispose();
  lab = new Lab(3, [1, 2]);
  lab.autopilot = $<HTMLInputElement>('#autopilot').checked;
  shown = undefined;
  $('#log').replaceChildren();
});
$<HTMLSelectElement>('#latency').onchange = e => lab.setLatency(selected, Number((e.target as HTMLSelectElement).value));
$<HTMLInputElement>('#allowed').onchange = e => lab.setBarred(selected, !(e.target as HTMLInputElement).checked);
$<HTMLInputElement>('#autopilot').onchange = e => { lab.autopilot = (e.target as HTMLInputElement).checked; };

let last = performance.now(), rendered = 0;
function loop(t: number): void {
  // The lab has its own clock: a hidden or stalled page pauses the whole experiment instead of timing it out
  lab.advance(Math.min(Math.max(t - last, 0), 100) * ($<HTMLInputElement>('#slow').checked ? 0.2 : 1));
  last = t;
  draw();
  if (t - rendered > 100) {
    rendered = t;
    render();
  }
  requestAnimationFrame(loop);
}
render();
requestAnimationFrame(loop);

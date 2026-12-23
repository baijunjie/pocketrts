/** The "Who can get there?" section: its controls, pointer input and canvas. The map and the orders are in `passages.ts`. */
import { drawPalette } from './draw.js';
import { CLASSES, cellOf, type ClassId, GROUND, type Order, PASSAGES, Passages, PH, PW } from './passages.js';

const CELL = 16;
/** Cells a unit walks per second. */
const PACE = 9;
const START = cellOf(20, 12);
const PLACES: Record<string, number> = { town: cellOf(31, 9), west: cellOf(5, 13), quarry: cellOf(36, 21), camp: START };
const light = { water: '#8fb8cc', timber: '#a9743c', quarry: '#d8cdb6', open: '#dfc68d', shut: '#b4402a', area: 'rgba(194,65,12,0.28)', path: '#1d4ed8', unit: '#1d4ed8', stop: '#15803d' };
const dark: typeof light = { water: '#2f5568', timber: '#8a5a2b', quarry: '#3d392f', open: '#7a6433', shut: '#e0694f', area: 'rgba(251,146,60,0.3)', path: '#93c5fd', unit: '#93c5fd', stop: '#86efac' };

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#passages-map'), ctx = canvas.getContext('2d')!;
const unitClass = $<HTMLSelectElement>('#unit-class'), place = $<HTMLSelectElement>('#place'), status = $('#passages-status');
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const palette = (): ReturnType<typeof drawPalette> & typeof light => ({ ...drawPalette(darkMode.matches), ...(darkMode.matches ? dark : light) });

for (const c of CLASSES) unitClass.add(new Option(`${c.name} (${c.note})`, c.id));

const world = new Passages();
let order: Order;
/** Steps walked along `order.path`, with the part of the next one. */
let walked = 0;
const here = (): number => order.path[Math.min(order.path.length - 1, Math.round(walked))];
const name = (): string => CLASSES.find(c => c.id === unitClass.value)!.name;

const toggles = PASSAGES.map(p => {
  const label = document.createElement('label'), box = document.createElement('input');
  box.type = 'checkbox';
  box.addEventListener('change', () => {
    world.setOpen(p.id, box.checked);
    send(order.goal);
  });
  label.append(box, ` ${p.name} open`);
  $('#passage-toggles').append(label);
  return { id: p.id, box };
});

function describe(o: Order): string {
  const who = name();
  if (o.to === o.goal) return `${who}: there is a way. The unit goes where you sent it.`;
  const why = o.result === 'cut-off' ? `the destination is closed off (${o.area!.cells.length} ${o.area!.cells.length === 1 ? 'cell leads' : 'cells lead'} to it)`
    : o.result === 'blocked' ? 'nobody of this class can stand there' : 'there is no way from this side';
  return `${who}: ${why}. ${o.path.length > 1 ? 'The unit goes to the nearest cell it can reach.' : 'The unit is already as near as it can get.'}`;
}

function send(goal: number, from = here()): void {
  order = world.order(unitClass.value as ClassId, from, goal);
  walked = 0;
  status.textContent = describe(order);
  status.dataset.tone = order.to === order.goal ? 'good' : 'shut';
  request();
}

/** Start in front of the closed town gate, so that opening it changes something at once. */
function reset(): void {
  for (const { id, box } of toggles) {
    box.checked = id !== 'gate';
    world.setOpen(id, box.checked);
  }
  unitClass.value = 'infantry';
  place.value = 'town';
  send(PLACES.town, START);
}

unitClass.addEventListener('change', () => send(order.goal));
place.addEventListener('change', () => send(PLACES[place.value]));
$('#passages-reset').addEventListener('click', reset);
canvas.addEventListener('click', e => {
  const r = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left - canvas.clientLeft) * PW / canvas.clientWidth);
  const y = Math.floor((e.clientY - r.top - canvas.clientTop) * PH / canvas.clientHeight);
  if (x < 0 || y < 0 || x >= PW || y >= PH) return;
  const c = cellOf(x, y), toggle = toggles.find(t => t.id === GROUND[c]);
  if (toggle) {
    toggle.box.click();
    return;
  }
  place.value = 'custom';
  send(c);
});

// ---- Drawing ----
let scale = 1;
function resize(): void {
  const cssW = canvas.clientWidth;
  if (!cssW) return;
  const dpr = window.devicePixelRatio || 1;
  canvas.style.height = `${cssW * PH / PW + canvas.offsetHeight - canvas.clientHeight}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssW * PH / PW * dpr);
  scale = canvas.width / (PW * CELL);
  request();
}

function fill(c: number, color: string): void {
  const x = c % PW, y = Math.floor(c / PW);
  const x0 = Math.round(x * CELL * scale), y0 = Math.round(y * CELL * scale);
  ctx.fillStyle = color;
  ctx.fillRect(x0, y0, Math.round((x + 1) * CELL * scale) - x0, Math.round((y + 1) * CELL * scale) - y0);
}

function draw(): void {
  const p = palette();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  GROUND.forEach((g, c) => {
    if (g === 'plain') return;
    const color = g === 'stone' ? p.wall : g === 'water' ? p.water : g === 'timber' ? p.timber : g === 'quarry' ? p.quarry : p.open;
    fill(c, color);
  });
  if (order.area) for (const c of order.area.cells) fill(c, p.area);

  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  const css = (window.devicePixelRatio || 1) / scale;
  const mid = (c: number): [number, number] => [(c % PW + 0.5) * CELL, (Math.floor(c / PW) + 0.5) * CELL];
  // A closed passage is barred, not only recoloured
  for (const { id, rect: [x0, y0, x1, y1] } of PASSAGES) {
    if (world.open[id]) continue;
    const l = x0 * CELL, t = y0 * CELL, w = (x1 - x0 + 1) * CELL, h = (y1 - y0 + 1) * CELL;
    ctx.fillStyle = p.bg;
    ctx.fillRect(l, t, w, h);
    ctx.strokeStyle = p.shut;
    ctx.lineWidth = Math.max(2.5 * css, 2);
    ctx.strokeRect(l + 1, t + 1, w - 2, h - 2);
    ctx.beginPath();
    ctx.moveTo(l, t);
    ctx.lineTo(l + w, t + h);
    ctx.moveTo(l + w, t);
    ctx.lineTo(l, t + h);
    ctx.stroke();
  }
  // The quarry's edge: a drop, drawn as a dashed rim
  ctx.strokeStyle = p.wall;
  ctx.lineWidth = 2 * css;
  ctx.setLineDash([5 * css, 4 * css]);
  ctx.strokeRect(33 * CELL, 19 * CELL, 6 * CELL, 4 * CELL);

  if (order.path.length > 1) {
    ctx.strokeStyle = p.path;
    ctx.beginPath();
    order.path.forEach((c, i) => ctx[i ? 'lineTo' : 'moveTo'](...mid(c)));
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Where it was sent: a cross when it cannot get there, a ring otherwise. Where it stops instead: a square
  const [gx, gy] = mid(order.goal), r = Math.max(6, 5 * css);
  ctx.lineWidth = Math.max(3 * css, 2);
  ctx.strokeStyle = order.to === order.goal ? p.stop : p.shut;
  ctx.beginPath();
  if (order.to === order.goal) ctx.arc(gx, gy, r, 0, Math.PI * 2);
  else {
    ctx.moveTo(gx - r, gy - r);
    ctx.lineTo(gx + r, gy + r);
    ctx.moveTo(gx + r, gy - r);
    ctx.lineTo(gx - r, gy + r);
  }
  ctx.stroke();
  if (order.to !== order.goal) {
    const [sx, sy] = mid(order.to);
    ctx.strokeStyle = p.stop;
    ctx.strokeRect(sx - r - 1, sy - r - 1, 2 * r + 2, 2 * r + 2);
  }

  const i = Math.min(order.path.length - 1, Math.floor(walked)), t = Math.min(1, walked - i);
  const [ax, ay] = mid(order.path[i]), [bx, by] = mid(order.path[Math.min(i + 1, order.path.length - 1)]);
  ctx.fillStyle = p.unit;
  ctx.strokeStyle = p.outline;
  ctx.lineWidth = 1.5 * css;
  ctx.beginPath();
  ctx.arc(ax + (bx - ax) * t, ay + (by - ay) * t, Math.max(5.5, 4 * css), 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** Frames are drawn only while the unit walks or after something changed. */
let pending = 0, last = 0;
function request(): void {
  if (!pending) pending = requestAnimationFrame(frame);
}
function frame(now: number): void {
  pending = 0;
  const end = order.path.length - 1;
  if (walked < end) {
    walked = Math.min(end, walked + Math.min(now - (last || now), 100) / 1000 * PACE);
    request();
  }
  last = walked < end ? now : 0;
  draw();
}

function legend(): void {
  const p = palette();
  const keys: [string, string][] = [['Water', p.water], ['Stone wall', p.wall], ['Timber wall', p.timber], ['Passage', p.open], ['Quarry, one way in', p.quarry], ['Closed-off area', p.area]];
  $('#passages-legend').replaceChildren(...keys.map(([text, color]) => {
    const li = document.createElement('li'), dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = color;
    li.append(dot, text);
    return li;
  }));
}

darkMode.addEventListener('change', () => {
  legend();
  request();
});
legend();
reset();
new ResizeObserver(resize).observe(canvas);
// A browser restoring the form (after Back, or on reload) changes the controls without an event: start from the beginning
addEventListener('pageshow', e => {
  if (!e.persisted) reset();
});

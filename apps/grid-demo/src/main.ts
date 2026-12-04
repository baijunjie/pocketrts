/**
 * The grid demo page: controls, pointer input, canvas drawing and the loop (a fixed 30 Hz simulation step, drawing on
 * requestAnimationFrame). The map is in `map.ts`, the army in `sim.ts`.
 */
import { DIR_HERE, DIR_NONE, DIRX, DIRY, MARCH_POINT as TP, marchTrailAt, type FormationShape } from '@pocketrts/grid';
import { block, CELL, cellAt, center, dist, H, MAPS, mud, setCell, W } from './map.js';
import { cx, cy, dx, dy, halfLength, halfWidth, type CrossingMode } from './crossing.js';
import * as sim from './sim.js';
import { CLASSES } from './sim.js';
import './style.css';

const STEP_MS = sim.DT * 1000;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#map');
const ctx = canvas.getContext('2d')!;
const stats = $('#stats');
const message = $('#message');
const show = {
  flow: $<HTMLInputElement>('#show-flow'),
  fov: $<HTMLInputElement>('#show-fov'),
  dist: $<HTMLInputElement>('#show-dist'),
  slots: $<HTMLInputElement>('#show-slots'),
  route: $<HTMLInputElement>('#show-route'),
};
const preset = $<HTMLSelectElement>('#preset');
for (const m of MAPS) preset.add(new Option(m.name, m.id));
const initialPreset = new URLSearchParams(location.search).get('map');
if (initialPreset && MAPS.some(m => m.id === initialPreset)) preset.value = initialPreset;
const crossingControls = $('#crossing-controls');
const crossingMode = $<HTMLSelectElement>('#crossing-mode');
const crossingAngle = $<HTMLSelectElement>('#crossing-angle');
let reverse = false;
const formation = $<HTMLSelectElement>('#formation');
const budget = $<HTMLSelectElement>('#budget');
const limit = $<HTMLInputElement>('#limit');
const limitOut = $<HTMLOutputElement>('#limit-out');
const tool = (): string => document.querySelector<HTMLInputElement>('input[name="tool"]:checked')!.value;

// Legend: one entry per unit class, in rank order
const legend = $('#legend');
for (const c of CLASSES) {
  const li = document.createElement('li');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = c.color;
  li.append(dot, c.name);
  legend.append(li);
}

/** Show a message in the live region (only when it changes, so screen readers announce it once). */
function say(text: string): void {
  if (message.textContent !== text) message.textContent = text;
}

// ---- Local A* tool ----
let pathStart = -1, pathGoal = -1;
let path: number[] | null = null;

function runPath(): void {
  if (pathStart < 0 || pathGoal < 0) return;
  path = sim.localPath(pathStart, pathGoal, Number(limit.value));
  say(path ? `Local A*: ${path.length - 1} steps.` : `Local A*: no path within ${limit.value} cells.`);
}

function pathClick(c: number): void {
  if (block[c]) {
    say('Local A*: pick an open cell, not a wall.');
    return;
  }
  if (pathStart < 0 || pathGoal >= 0) {
    pathStart = c;
    pathGoal = -1;
    path = null;
    say('Local A*: now tap or click the goal.');
  } else {
    pathGoal = c;
    runPath();
  }
}

limit.addEventListener('input', () => {
  limitOut.value = limit.value;
  runPath();
});
budget.addEventListener('change', () => sim.setBudget(Number(budget.value)));
formation.addEventListener('change', () => sim.setFormation(formation.value as FormationShape));
// The A* hint belongs to the A* tool; the last path stays drawn
for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="tool"]')) {
  radio.addEventListener('change', () => {
    if (tool() !== 'path') say('');
  });
}
/** The map and budget the simulation was last started with, as the controls gave them. */
let loaded = '';
/** Start over on the chosen preset map. */
function loadMap(): void {
  const crossing = preset.value === 'crossing';
  crossingControls.hidden = !crossing;
  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="tool"]')) {
    radio.disabled = crossing && ['wall', 'mud', 'erase'].includes(radio.value);
    if (radio.disabled && radio.checked) $<HTMLInputElement>('input[value="move"]').checked = true;
  }
  loaded = `${preset.value}/${budget.value}/${crossingMode.value}/${crossingAngle.value}`;
  sim.loadMap(preset.value, Number(budget.value), crossingMode.value as CrossingMode, reverse, Number(crossingAngle.value));
  pathStart = pathGoal = -1;
  path = null;
  const models: Record<CrossingMode, string> = {
    cells: 'Movement and rank width follow the cells.',
    movement: 'Units move on the deck. Ranks still use the cell widths.',
    section: 'Units move on the deck. Ranks use its measured width and direction.',
  };
  say(crossing ? `${reverse ? 'Right to left' : 'Left to right'} at ${Math.abs(Number(crossingAngle.value))}°. The outline marks the 3.1-cell deck. ${models[crossingMode.value as CrossingMode]}` : '');
}
preset.addEventListener('change', () => {
  reverse = false;
  loadMap();
});
crossingMode.addEventListener('change', loadMap);
crossingAngle.addEventListener('change', loadMap);
$('#reverse').addEventListener('click', () => {
  reverse = !reverse;
  loadMap();
});
$('#reset').addEventListener('click', loadMap);

// ---- Drawing ----
const dark = matchMedia('(prefers-color-scheme: dark)');
const palette = (): Record<string, string> => dark.matches
  ? { bg: '#1d2024', wall: '#6b7280', mud: '#4a3b24', arrow: 'rgba(191,219,254,0.6)', fog: 'rgba(0,0,0,0.55)', slot: 'rgba(255,255,255,0.4)', path: '#f472b6', goal: '#fbbf24', route: '#fdba74', outline: '#111' }
  : { bg: '#f4f1ea', wall: '#57534e', mud: '#c9b48a', arrow: 'rgba(30,64,175,0.55)', fog: 'rgba(0,0,0,0.28)', slot: 'rgba(0,0,0,0.35)', path: '#db2777', goal: '#d97706', route: '#9a3412', outline: '#fff' };

/** Device pixels per world unit. */
let scale = 1;
function resize(): void {
  const cssW = canvas.clientWidth;
  if (!cssW) return;
  const dpr = window.devicePixelRatio || 1;
  // The canvas is border-box sized: its CSS height includes the top and bottom borders
  canvas.style.height = `${(cssW * H) / W + canvas.offsetHeight - canvas.clientHeight}px`;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(((cssW * H) / W) * dpr);
  scale = canvas.width / (W * CELL);
}
// Follows the canvas's own width, which changes without a window resize when the page is embedded
new ResizeObserver(resize).observe(canvas);

/** Fill cell c snapped to whole device pixels, so neighbouring cells meet without seams. */
function fillCell(c: number): void {
  const x = c % W, y = (c / W) | 0;
  const x0 = Math.round(x * CELL * scale), y0 = Math.round(y * CELL * scale);
  ctx.fillRect(x0, y0, Math.round((x + 1) * CELL * scale) - x0, Math.round((y + 1) * CELL * scale) - y0);
}

function draw(): void {
  const p = palette();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  let maxD = 1;
  if (show.dist.checked) for (let c = 0; c < W * H; c++) if (!block[c] && dist[c] < 1e8) maxD = Math.max(maxD, dist[c]);
  for (let c = 0; c < W * H; c++) {
    if (block[c]) ctx.fillStyle = p.wall;
    else if (show.dist.checked) ctx.fillStyle = `hsl(${200 - (dist[c] / maxD) * 200} 70% ${dark.matches ? 30 : 75}%)`;
    else if (mud[c]) ctx.fillStyle = p.mud;
    else continue;
    fillCell(c);
  }
  // Everything else in world units
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  if (preset.value === 'crossing') {
    ctx.save();
    ctx.translate(cx * CELL, cy * CELL);
    ctx.transform(dx, dy, -dy, dx, 0, 0);
    ctx.fillStyle = dark.matches ? 'rgba(103,232,249,0.18)' : 'rgba(14,116,144,0.15)';
    ctx.beginPath();
    ctx.rect(-halfLength * CELL, -halfWidth * CELL, 2 * halfLength * CELL, 2 * halfWidth * CELL);
    ctx.fill();
    const css = (window.devicePixelRatio || 1) / scale;
    ctx.strokeStyle = dark.matches ? '#111' : '#fff';
    ctx.lineWidth = Math.max(3, 3 * css);
    ctx.stroke();
    ctx.strokeStyle = dark.matches ? '#67e8f9' : '#0e586d';
    ctx.lineWidth = Math.max(1.5, 1.5 * css);
    ctx.stroke();
    ctx.restore();
  }
  const field = sim.field;
  if (show.flow.checked && field) {
    ctx.strokeStyle = p.arrow;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let c = 0; c < W * H; c++) {
      const d = field.dirs[c];
      if (d === DIR_NONE || d === DIR_HERE) continue;
      const [cx, cy] = center(c);
      const l = Math.hypot(DIRX[d], DIRY[d]);
      const ex = cx + (DIRX[d] / l) * 6, ey = cy + (DIRY[d] / l) * 6;
      ctx.moveTo(cx - (DIRX[d] / l) * 4, cy - (DIRY[d] / l) * 4);
      ctx.lineTo(ex, ey);
      ctx.moveTo(ex + 0.8, ey);
      ctx.arc(ex, ey, 0.8, 0, Math.PI * 2);
    }
    ctx.stroke();
  }
  // The column's route while it is on the march, from the probe back to the last rank: the trail, and dashed about
  // the band a rank as wide as the column fills (narrower where it closes up, to one side where it moves over),
  // worked out from the usable widths much as the march system places a rank. Each line is drawn over a wider one in
  // the background colour, so it stays legible on any overlay. Widths and dashes are set in CSS pixels, with the
  // world-unit size as the least, so they neither vanish on a small or dense screen nor thin out on a large one
  const g = sim.march;
  if (show.route.checked && g && sim.marching()) {
    const css = (window.devicePixelRatio || 1) / scale;
    const last = g.rows - 1, rear = g.rowB[last] + g.rowLen[last] / 2;
    for (const side of [-1, 1, 0]) {
      const dash = Math.max(4, 4 * css);
      ctx.setLineDash(side ? [dash, dash] : []);
      ctx.beginPath();
      for (let b = 0; b <= rear; b += sim.RULES.trailStep) {
        marchTrailAt(g, sim.RULES, b);
        const half = (g.width * Math.min(1, (TP.L + TP.R) / g.width)) / 2;
        const lo = half - TP.L, hi = TP.R - half;
        // The cross-section points to the right of travel, each side of the trail along its own direction
        const d = side ? (lo > hi ? (TP.R - TP.L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0) + side * half : 0;
        ctx.lineTo(TP.x + (d < 0 ? TP.llx : TP.lx) * d, TP.y + (d < 0 ? TP.lly : TP.ly) * d);
      }
      const width = side ? Math.max(1, 1.25 * css) : Math.max(2, 2 * css);
      ctx.strokeStyle = p.bg;
      ctx.lineWidth = width + 2 * css;
      ctx.stroke();
      ctx.strokeStyle = p.route;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }
  if (sim.goalCell >= 0) {
    const [gx, gy] = center(sim.goalCell);
    ctx.strokeStyle = p.goal;
    ctx.lineWidth = 2;
    ctx.strokeRect(gx - CELL / 2, gy - CELL / 2, CELL, CELL);
    if (show.slots.checked && sim.planned) {
      ctx.strokeStyle = p.slot;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < sim.N; i++) {
        const r = CLASSES[sim.ucls[i]].radius;
        ctx.moveTo(sim.spotX[i] + r, sim.spotY[i]);
        ctx.arc(sim.spotX[i], sim.spotY[i], r, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
  }
  ctx.strokeStyle = p.outline;
  ctx.lineWidth = 1;
  for (let i = 0; i < sim.N; i++) {
    const c = CLASSES[sim.ucls[i]];
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.arc(sim.ux[i], sim.uy[i], c.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (show.fov.checked) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = p.fog;
    for (let c = 0; c < W * H; c++) if (!sim.vis[c]) fillCell(c);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }
  if (pathStart >= 0) {
    ctx.strokeStyle = p.path;
    ctx.fillStyle = p.path;
    ctx.lineWidth = 3;
    const [sx, sy] = center(pathStart);
    ctx.beginPath();
    ctx.arc(sx, sy, 5, 0, Math.PI * 2);
    ctx.fill();
    if (path) {
      ctx.beginPath();
      path.forEach((c, k) => {
        const [x, y] = center(c);
        if (k) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      ctx.stroke();
    }
  }
  const pending = [...sim.ff.fields.values()].filter(f => f.pending).length;
  const text = `${sim.N} units · flow fields cached ${sim.ff.fields.size}, searches run ${sim.ff.computed}${pending ? `, ${pending} still spreading` : ''}`;
  if (stats.textContent !== text) stats.textContent = text;
}

// ---- Pointer input, in world units ----
const toWorld = (e: PointerEvent): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * W * CELL, ((e.clientY - r.top) / r.height) * H * CELL];
};
const painting = (): boolean => ['wall', 'mud', 'erase'].includes(tool());
let drag: { x: number; y: number } | null = null;

function paint(x: number, y: number): void {
  const cx = (x / CELL) | 0, cy = (y / CELL) | 0;
  if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) return;
  const t = tool();
  setCell(cx, cy, t === 'wall' ? 'wall' : t === 'mud' ? 'mud' : 'plain');
  sim.mapChanged();
  runPath();
}

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  const [x, y] = toWorld(e);
  drag = { x, y };
  if (painting()) paint(x, y);
  else if (tool() === 'path') pathClick(cellAt(x, y));
});
canvas.addEventListener('pointermove', e => {
  if (drag && painting()) paint(...toWorld(e));
});
canvas.addEventListener('pointerup', e => {
  if (!drag) return;
  const [x, y] = toWorld(e);
  if (tool() === 'move') {
    const fx = x - drag.x, fy = y - drag.y;
    const long = Math.hypot(fx, fy) > CELL;
    sim.order(drag.x, drag.y, long ? fx : 0, long ? fy : 0);
  }
  drag = null;
});
canvas.addEventListener('pointercancel', () => {
  drag = null;
});

loadMap();
resize();
// Take the controls' values once the page is shown: a browser restoring the form (after Back, or on reload) puts the
// saved values in place by then, some only after `load`, and fires no change event for them
addEventListener('pageshow', () => {
  limitOut.value = limit.value;
  sim.setFormation(formation.value as FormationShape);
  if (loaded !== `${preset.value}/${budget.value}/${crossingMode.value}/${crossingAngle.value}`) loadMap();
});
let last = performance.now(), acc = 0;
function frame(now: number): void {
  acc += Math.min(now - last, 250);
  last = now;
  while (acc >= STEP_MS) {
    sim.step();
    acc -= STEP_MS;
  }
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

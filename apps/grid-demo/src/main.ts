/**
 * The grid demo page: controls, pointer input, canvas drawing and the loop (a fixed 30 Hz simulation step, drawing on
 * requestAnimationFrame with the units between their last two steps). The map is in `map.ts`, the army in
 * `armies.ts`, its orders and the fitting of its spots in `sim.ts`; the package walks the units.
 */
import { DIR_HERE, DIR_NONE, DIRX, DIRY, MARCH_POINT as TP, marchTrailAt, type FormationShape, type March } from '@pocketrts/grid';
import { block, CELL, center, H, MAPS, mud, presetOf, setCell, W } from './map.js';
import { DT, RULES, sim } from './sim.js';
import './style.css';

const STEP_MS = DT * 1000;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#map');
const ctx = canvas.getContext('2d')!;
const show = {
  flow: $<HTMLInputElement>('#show-flow'),
  slots: $<HTMLInputElement>('#show-slots'),
  route: $<HTMLInputElement>('#show-route'),
};
const preset = $<HTMLSelectElement>('#preset');
for (const m of MAPS) preset.add(new Option(m.name, m.id));
const initialPreset = new URLSearchParams(location.search).get('map');
if (initialPreset && MAPS.some(m => m.id === initialPreset)) preset.value = initialPreset;
const formation = $<HTMLSelectElement>('#formation');
const tool = (): string => document.querySelector<HTMLInputElement>('input[name="tool"]:checked')!.value;

/** Legend: one entry per unit class, in rank order. */
const legend = $('#legend');
legend.replaceChildren(...sim.army.classes.map(c => {
  const li = document.createElement('li');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = c.color;
  li.append(dot, c.name);
  return li;
}));

/** Each unit's position before the last step: the units are drawn on their way from there to where they are now. */
const fromX = new Float32Array(sim.N), fromY = new Float32Array(sim.N);
/** Draw the units where they are, not on their way: after they were put somewhere rather than walked there. */
function settle(): void {
  fromX.set(sim.ux);
  fromY.set(sim.uy);
}

formation.addEventListener('change', () => {
  sim.setFormation(formation.value as FormationShape);
  settle();
});
/** The map the simulation was last started with, as the control gave it. */
let loaded = '';
/** Start over on the chosen preset map. */
function loadMap(): void {
  loaded = preset.value;
  sim.loadMap(presetOf(preset.value));
  settle();
}
preset.addEventListener('change', loadMap);
$('#reset').addEventListener('click', loadMap);

// ---- Drawing ----
const dark = matchMedia('(prefers-color-scheme: dark)');
const palette = (): Record<string, string> => dark.matches
  ? { bg: '#1d2024', wall: '#6b7280', mud: '#4a3b24', arrow: 'rgba(191,219,254,0.6)', slot: 'rgba(255,255,255,0.4)', goal: '#fbbf24', route: '#fdba74', outline: '#111' }
  : { bg: '#f4f1ea', wall: '#57534e', mud: '#c9b48a', arrow: 'rgba(30,64,175,0.55)', slot: 'rgba(0,0,0,0.35)', goal: '#d97706', route: '#9a3412', outline: '#fff' };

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

/**
 * Draw a march's trail from its probe back `to` along it and, dashed, the band a rank as wide as the column fills:
 * narrower where the column closes up, to one side where it moves over (the march system places a rank there the same
 * way). Each line is drawn over a wider one in the background colour, so it stays legible on any overlay. Widths and
 * dashes are set in CSS pixels, with the world-unit size as the least, so they neither vanish on a small or dense
 * screen nor thin out on a large one.
 */
function drawRoute(g: March, to: number, p: Record<string, string>): void {
  const column = g.width;
  const css = (window.devicePixelRatio || 1) / scale;
  for (const side of [-1, 1, 0]) {
    const dash = Math.max(4, 4 * css);
    ctx.setLineDash(side ? [dash, dash] : []);
    ctx.beginPath();
    for (let b = 0; b <= to; b += RULES.trailStep) {
      marchTrailAt(g, RULES, b);
      const L = TP.L, R = TP.R;
      const half = Math.min(column, L + R) / 2;
      const lo = half - L, hi = R - half;
      // The cross-section points to the right of travel, each side of the trail along its own direction
      const d = side ? (lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0) + side * half : 0;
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

/** Draw the map and the army, each unit `t` (0 to 1) of the way from where it was before the last step to where it is. */
function draw(t: number): void {
  const p = palette();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let c = 0; c < W * H; c++) {
    if (block[c]) ctx.fillStyle = p.wall;
    else if (mud[c]) ctx.fillStyle = p.mud;
    else continue;
    fillCell(c);
  }
  // Everything else in world units
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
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
  // Each column's route while it is on the march, from the probe back to the last rank: the trail, and dashed about
  // the band a rank as wide as the column fills, worked out from the usable widths much as the march system places a
  // rank
  if (show.route.checked) for (const g of sim.columns()) drawRoute(g, g.rear, p);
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
        const r = sim.army.classes[sim.ucls[i]].radius;
        ctx.moveTo(sim.spotX[i] + r, sim.spotY[i]);
        ctx.arc(sim.spotX[i], sim.spotY[i], r, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
  }
  ctx.strokeStyle = p.outline;
  ctx.lineWidth = 1;
  for (let i = 0; i < sim.N; i++) {
    const c = sim.army.classes[sim.ucls[i]];
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.arc(fromX[i] + (sim.ux[i] - fromX[i]) * t, fromY[i] + (sim.uy[i] - fromY[i]) * t, c.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

// ---- Pointer input, in world units ----
const toWorld = (e: PointerEvent): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * W * CELL, ((e.clientY - r.top) / r.height) * H * CELL];
};
const painting = (): boolean => ['wall', 'erase'].includes(tool());
let drag: { x: number; y: number } | null = null;

function paint(x: number, y: number): void {
  const cx = (x / CELL) | 0, cy = (y / CELL) | 0;
  if (cx < 1 || cy < 1 || cx >= W - 1 || cy >= H - 1) return;
  setCell(cx, cy, tool() === 'wall' ? 'wall' : 'plain');
  sim.mapChanged();
}

canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId);
  const [x, y] = toWorld(e);
  drag = { x, y };
  if (painting()) paint(x, y);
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
  sim.setFormation(formation.value as FormationShape);
  settle();
  if (loaded !== preset.value) loadMap();
});
let last = performance.now(), acc = 0;
function frame(now: number): void {
  acc += Math.min(now - last, 250);
  last = now;
  while (acc >= STEP_MS) {
    settle();
    sim.step();
    acc -= STEP_MS;
  }
  // The units are drawn up to one step behind the simulation, between its last two steps as far as the time left
  // over has come, so they move evenly on a screen of any refresh rate rather than in the simulation's 30 Hz steps
  draw(acc / STEP_MS);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

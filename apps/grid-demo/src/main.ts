/**
 * The grid demo page: controls, pointer input, canvas drawing and the loop (a fixed 30 Hz simulation step, drawing on
 * requestAnimationFrame with the units between their last two steps). The map is in `map.ts`, the army in
 * `armies.ts`, its orders and the fitting of its spots in `sim.ts`; the package walks the units.
 */
import { DIR_HERE, DIR_NONE, DIRX, DIRY, type FormationShape } from '@pocketrts/grid';
import { drawGoal, drawGoalSpots, drawPalette, drawTrailBand, drawUnits, routeBand } from './draw.js';
import { block, CELL, center, H, MAPS, mud, presetOf, W } from './map.js';
import { DT, RULES, sim } from './sim.js';
import './style.css';

const STEP_MS = DT * 1000;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#map');
const ctx = canvas.getContext('2d')!;
const show = {
  flow: $<HTMLInputElement>('#show-flow'),
  spots: $<HTMLInputElement>('#show-spots'),
  route: $<HTMLInputElement>('#show-route'),
};
const preset = $<HTMLSelectElement>('#preset');
for (const m of MAPS) preset.add(new Option(m.name, m.id));
const initialPreset = new URLSearchParams(location.search).get('map');
if (initialPreset && MAPS.some(m => m.id === initialPreset)) preset.value = initialPreset;
const formation = $<HTMLSelectElement>('#formation');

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
let loaded = presetOf(preset.value);
/** Start over on the chosen preset map. */
function loadMap(): void {
  drag = null;
  loaded = presetOf(preset.value);
  sim.loadMap(loaded);
  settle();
}
preset.addEventListener('change', loadMap);
$('#reset').addEventListener('click', loadMap);
$('#start').addEventListener('click', () => {
  const { cell: [column, row], facing: [fx, fy] } = loaded.demoGoal;
  sim.order((column + 0.5) * CELL, (row + 0.5) * CELL, fx, fy);
});

// ---- Drawing ----
const dark = matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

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

/** Draw the map and the army, each unit `t` (0 to 1) of the way from where it was before the last step to where it is. */
function draw(t: number, now: number): void {
  const p = drawPalette(dark.matches);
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
    ctx.strokeStyle = p.flow;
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
  const css = (window.devicePixelRatio || 1) / scale;
  if (show.route.checked) {
    const overlays = { trail: true, band: true };
    for (const g of sim.columns()) drawTrailBand(ctx, routeBand(g, RULES), g.px, g.py, css, p, overlays);
  }
  if (sim.goalCell >= 0) {
    drawGoal(ctx, sim.goalCell % W, Math.floor(sim.goalCell / W), css, p);
    if (show.spots.checked && sim.planned) {
      drawGoalSpots(ctx, css, p, sim.N, sim.army.classes, sim.ucls, i => [sim.spotX[i], sim.spotY[i]]);
    }
  } else {
    const [column, row] = loaded.demoGoal.cell;
    if (!reducedMotion.matches) {
      const pulse = (1 - Math.cos(now / 250)) / 2;
      const inset = (3 + 4 * pulse) * css;
      ctx.globalAlpha = 0.65 * (1 - pulse);
      ctx.strokeStyle = p.goal;
      ctx.lineWidth = css;
      ctx.strokeRect(column * CELL - inset, row * CELL - inset, CELL + 2 * inset, CELL + 2 * inset);
      ctx.globalAlpha = 1;
    }
    drawGoal(ctx, column, row, css, p);
  }
  drawUnits(ctx, css, p, sim.N, sim.army.classes, sim.ucls, i => [
    fromX[i] + (sim.ux[i] - fromX[i]) * t,
    fromY[i] + (sim.uy[i] - fromY[i]) * t,
  ]);
}

// ---- Pointer input, in world units ----
const toWorld = (e: PointerEvent): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [
    (e.clientX - r.left - canvas.clientLeft) * W * CELL / canvas.clientWidth,
    (e.clientY - r.top - canvas.clientTop) * H * CELL / canvas.clientHeight,
  ];
};
let drag: { id: number; x: number; y: number } | null = null;

canvas.addEventListener('pointerdown', e => {
  if (drag || e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  const [x, y] = toWorld(e);
  drag = { id: e.pointerId, x, y };
});
canvas.addEventListener('pointerup', e => {
  if (drag?.id !== e.pointerId) return;
  const [x, y] = toWorld(e);
  const fx = x - drag.x, fy = y - drag.y;
  const long = Math.hypot(fx, fy) > CELL;
  sim.order(drag.x, drag.y, long ? fx : 0, long ? fy : 0);
  drag = null;
});
canvas.addEventListener('lostpointercapture', e => {
  if (drag?.id === e.pointerId) drag = null;
});

loadMap();
resize();
// Take the controls' values once the page is shown: a browser restoring the form (after Back, or on reload) puts the
// saved values in place by then, some only after `load`, and fires no change event for them
addEventListener('pageshow', () => {
  sim.setFormation(formation.value as FormationShape);
  settle();
  if (loaded.id !== preset.value) loadMap();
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
  draw(acc / STEP_MS, now);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/** The "Room to turn" section: its controls, pointer and key input and canvas. The yard is in `driving.ts`. */
import { type Body, chainLinks, DIRX, DIRY } from '@pocketrts/grid';
import { fillCell, fitCanvas, worldPoint } from './canvas.js';
import { drawPalette } from './draw.js';
import { BLOCKED, BODIES, type BodyId, DCELL, DH, Driver, DW, STEP, WALLS } from './driving.js';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#yard'), ctx = canvas.getContext('2d')!;
const choice = $<HTMLSelectElement>('#body'), status = $('#yard-status'), reach = $('#reach');
const darkMode = matchMedia('(prefers-color-scheme: dark)');

for (const b of BODIES) choice.add(new Option(b.name, b.id));
const driver = new Driver();
let target: { x: number; y: number } | null = null;
const keys = new Set<string>();
const IDLE = 0, PUSHED = 1, REFUSED = 2;
/** The message on show and how long a milder one has to wait, as a push lasts one step. */
let shown = { text: '', level: IDLE, until: 0 };

function describe(now: number): void {
  const { turning, driving } = driver, refused = turning === 'stuck' || driving === 'stuck';
  const level = refused ? REFUSED : turning === 'moved' || driving === 'moved' ? PUSHED : IDLE;
  if (now < shown.until && level <= shown.level) return;
  const text = turning === 'stuck' ? 'No room to turn here. Back out first.'
    : driving === 'stuck' ? 'No room to go on.'
    : level === PUSHED ? 'Kept off an obstacle, on its own side.'
    : target || keys.size ? 'On the move.' : 'Standing clear.';
  if (text !== shown.text) {
    status.textContent = text;
    status.dataset.tone = refused ? 'shut' : 'good';
  }
  shown = { text, level, until: level === IDLE ? 0 : now + 900 };
}

function reset(): void {
  target = null;
  keys.clear();
  shown.until = 0;
  driver.reset(choice.value as BodyId);
  request();
}
choice.addEventListener('change', reset);
$('#yard-reset').addEventListener('click', reset);

const at = (e: PointerEvent): { x: number; y: number } => worldPoint(canvas, e, DW * DCELL, DH * DCELL);
canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0 || !e.isPrimary) return;
  canvas.setPointerCapture(e.pointerId);
  target = at(e);
  request();
});
canvas.addEventListener('pointermove', e => {
  if (!e.isPrimary || !canvas.hasPointerCapture(e.pointerId)) return;
  target = at(e);
  request();
});
for (const type of ['pointerup', 'pointercancel'] as const) {
  canvas.addEventListener(type, e => { if (e.isPrimary) target = null; });
}
canvas.addEventListener('keydown', e => {
  if (!e.key.startsWith('Arrow') || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  target = null;
  keys.add(e.key);
  request();
});
canvas.addEventListener('keyup', e => keys.delete(e.key));
canvas.addEventListener('blur', () => keys.clear());

// ---- Drawing ----
let scale = 1;
function resize(): void {
  const next = fitCanvas(canvas, DW * DCELL, DH * DCELL);
  if (!next) return;
  scale = next;
  request();
}

/** Walls of one thickness in one stroke, so the ends of neighbouring pieces blend into each other. */
const WALL_PATHS = new Map<number, Path2D>();
WALLS.forEach((half, c) => {
  if (!half) return;
  const path = WALL_PATHS.get(half) ?? new Path2D(), x = c % DW, y = Math.floor(c / DW);
  const cx = (x + 0.5) * DCELL, cy = (y + 0.5) * DCELL;
  const links = chainLinks((lx, ly) => WALLS[ly * DW + lx] > 0, x, y);
  if (!links) {
    path.moveTo(cx, cy);
    path.lineTo(cx, cy);
  }
  for (let d = 0; d < 8; d++) {
    if (!(links & (1 << d))) continue;
    path.moveTo(cx, cy);
    path.lineTo(cx + DIRX[d] * DCELL / 2, cy + DIRY[d] * DCELL / 2);
  }
  WALL_PATHS.set(half, path);
});

function outline(b: Body, x: number, y: number): void {
  const l = b.lengthRadius + b.rounding, w = b.widthRadius + b.rounding;
  ctx.save();
  ctx.translate(x + b.offsetX, y + b.offsetY);
  ctx.rotate(Math.atan2(b.fy, b.fx));
  ctx.beginPath();
  ctx.roundRect(-l, -w, 2 * l, 2 * w, b.rounding);
  ctx.restore();
}

function draw(): void {
  const p = drawPalette(darkMode.matches), css = (window.devicePixelRatio || 1) / scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let c = 0; c < BLOCKED.length; c++) {
    if (!BLOCKED[c]) continue;
    const x = c % DW, y = Math.floor(c / DW);
    ctx.fillStyle = !x || !y || x === DW - 1 || y === DH - 1 ? p.wall : p.timber;
    fillCell(ctx, c, DW, DCELL, scale);
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.lineCap = 'round';
  ctx.strokeStyle = p.wall;
  for (const [half, path] of WALL_PATHS) {
    ctx.lineWidth = 2 * half;
    ctx.stroke(path);
  }
  if (target) {
    ctx.strokeStyle = p.goal;
    ctx.lineWidth = 2.5 * css;
    ctx.beginPath();
    ctx.arc(target.x, target.y, Math.max(4, 5 * css), 0, Math.PI * 2);
    ctx.stroke();
  }
  const { body, x, y, wanted } = driver;
  ctx.fillStyle = p.unit;
  ctx.strokeStyle = p.outline;
  ctx.lineWidth = 1.5 * css;
  outline(body, x, y);
  ctx.fill();
  ctx.stroke();
  // The heading and the pivot the body turns about
  ctx.fillStyle = p.outline;
  const front = body.lengthRadius + body.rounding;
  ctx.beginPath();
  ctx.moveTo(x + body.offsetX + body.fx * front * 0.85, y + body.offsetY + body.fy * front * 0.85);
  for (const side of [-1, 1]) {
    ctx.lineTo(x + body.offsetX + body.fx * front * 0.5 - body.fy * side * 4, y + body.offsetY + body.fy * front * 0.5 + body.fx * side * 4);
  }
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, 1.8, 0, Math.PI * 2);
  ctx.fill();
  if (wanted.x !== x || wanted.y !== y || wanted.body !== body) {
    ctx.strokeStyle = p.band;
    ctx.setLineDash([5 * css, 4 * css]);
    ctx.lineWidth = 2 * css;
    outline(wanted.body, wanted.x, wanted.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  const gap = driver.reach / DCELL;
  reach.textContent = gap < 0.05 ? 'At the wall of the house' : `${gap.toFixed(1)} cells to the house`;
}

/** Runs only while there is something to move or a message to clear. */
let pending = 0, last = 0, behind = 0;
function request(): void {
  if (!pending) pending = requestAnimationFrame(frame);
}
function frame(now: number): void {
  pending = 0;
  behind += Math.min(now - (last || now), 100) / 1000;
  last = now;
  for (; behind >= STEP; behind -= STEP) {
    if (target) {
      if (driver.steer(target.x, target.y)) target = null;
    } else {
      const axis = (plus: string, minus: string): number => Number(keys.has(plus)) - Number(keys.has(minus));
      driver.step(axis('ArrowRight', 'ArrowLeft'), axis('ArrowUp', 'ArrowDown'));
    }
  }
  describe(now);
  draw();
  if (target || keys.size || now < shown.until || shown.text === 'On the move.') request();
  else last = 0;
}

darkMode.addEventListener('change', request);
new ResizeObserver(resize).observe(canvas);
reset();
addEventListener('pageshow', e => {
  if (!e.persisted) reset();
});

import { MARCH_POINT as TP, marchTrailAt, type March, type MarchRules } from '@pocketrts/grid';
import { CELL } from './map.js';

const light = {
  bg: '#f4f1ea', wall: '#57534e', mud: '#c9b48a', flow: 'rgba(30,64,175,0.28)', outline: '#fff',
  trail: '#9a3412', band: '#c2410c', probe: '#7c2d12', spot: 'rgba(0,0,0,0.3)', goal: '#d97706', goalOutline: '#292524',
  unit: '#1d4ed8', shut: '#b4402a', timber: '#a9743c',
};
const dark: typeof light = {
  bg: '#1d2024', wall: '#6b7280', mud: '#4a3b24', flow: 'rgba(191,219,254,0.35)', outline: '#111',
  trail: '#fdba74', band: '#fb923c', probe: '#fed7aa', spot: 'rgba(255,255,255,0.4)', goal: '#fbbf24', goalOutline: '#18181b',
  unit: '#93c5fd', shut: '#e0694f', timber: '#8a5a2b',
};

type Palette = typeof light;
export const drawPalette = (isDark: boolean): Palette => isDark ? dark : light;

/** The trail and both edges of the occupied band as three x, y pairs per sample, from probe to rear. */
export function routeBand(g: March, rules: MarchRules): Float32Array {
  const out: number[] = [];
  const launch = g.departure;
  const travel = launch ? Math.max(0, g.odo - g.lead - launch.start) : 0;
  const rear = launch ? g.rear + (g.lead - g.rowA[g.rows - 1] - g.rear) * Math.max(0, 1 - travel / launch.length) : g.rear;
  for (let b = 0; b <= rear; b += rules.trailStep) {
    marchTrailAt(g, rules, b);
    const L = TP.L, R = TP.R;
    const half = Math.min(g.width, L + R) / 2;
    const lo = half - L, hi = R - half;
    const mid = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
    // Show the same open frontage as the departing ranks. Taper the
    // unoccupied stretch ahead of them into the measured trail.
    const ahead = g.lead - b;
    const blend = launch ? Math.max(0, 1 - (travel + Math.max(0, ahead)) / launch.length) : 0;
    const cx = launch ? launch.x + launch.hx * (travel + ahead) : TP.x;
    const cy = launch ? launch.y + launch.hy * (travel + ahead) : TP.y;
    out.push(TP.x + blend * (cx - TP.x), TP.y + blend * (cy - TP.y));
    for (const side of [-1, 1]) {
      const d = mid + side * half;
      const x = TP.x + (d < 0 ? TP.llx : TP.lx) * d, y = TP.y + (d < 0 ? TP.lly : TP.ly) * d;
      if (launch && blend) {
        const off = side * launch.scale * g.width / 2;
        out.push(x + blend * (cx - launch.hy * off - x), y + blend * (cy + launch.hx * off - y));
      } else out.push(x, y);
    }
  }
  return Float32Array.from(out);
}

/** All positions are in world units; css is the number of world units per CSS pixel. */
export function drawTrailBand(ctx: CanvasRenderingContext2D, points: ArrayLike<number>, px: number, py: number,
  css: number, palette: Palette, show: { trail: boolean; band: boolean }): void {
  if (points.length === 0) return;
  const stroke = (offset: number): void => {
    ctx.beginPath();
    ctx.moveTo(points[offset], points[offset + 1]);
    for (let j = 6; j < points.length; j += 6) ctx.lineTo(points[j + offset], points[j + offset + 1]);
    ctx.stroke();
  };
  if (show.band) {
    ctx.strokeStyle = palette.band;
    ctx.lineWidth = 1.25 * css;
    ctx.setLineDash([4 * css, 4 * css]);
    stroke(2);
    stroke(4);
    ctx.setLineDash([]);
  }
  if (show.trail) {
    ctx.strokeStyle = palette.trail;
    ctx.lineWidth = 2 * css;
    stroke(0);

    const d = 5 * css + 3;
    ctx.fillStyle = palette.probe;
    ctx.beginPath();
    ctx.moveTo(px, py - d);
    ctx.lineTo(px + d, py);
    ctx.lineTo(px, py + d);
    ctx.lineTo(px - d, py);
    ctx.fill();
  }
}

export function drawGoal(ctx: CanvasRenderingContext2D, column: number, row: number, css: number, palette: Palette): void {
  const x = column * CELL, y = row * CELL;
  ctx.strokeStyle = palette.goalOutline;
  ctx.lineWidth = 4 * css;
  ctx.strokeRect(x, y, CELL, CELL);
  ctx.strokeStyle = palette.goal;
  ctx.lineWidth = 2 * css;
  ctx.strokeRect(x, y, CELL, CELL);
}

type UnitClass = { radius: number; color: string };
type Position = (i: number) => readonly [number, number];

export function drawGoalSpots(ctx: CanvasRenderingContext2D, css: number, palette: Palette, count: number,
  classes: readonly UnitClass[], indices: ArrayLike<number>, position: Position): void {
  ctx.strokeStyle = palette.spot;
  ctx.lineWidth = css;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const [x, y] = position(i);
    const r = classes[indices[i]].radius;
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }
  ctx.stroke();
}

export function drawUnits(ctx: CanvasRenderingContext2D, css: number, palette: Palette, count: number,
  classes: readonly UnitClass[], indices: ArrayLike<number>, position: Position): void {
  ctx.strokeStyle = palette.outline;
  ctx.lineWidth = Math.max(0.5, 0.75 * css);
  for (let i = 0; i < count; i++) {
    const [x, y] = position(i);
    const { color, radius } = classes[indices[i]];
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

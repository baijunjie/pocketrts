import { expect, it } from 'vitest';
import { MARCH_POINT, marchTrailAt } from '@pocketrts/grid';
import * as sim from '../src/sim.js';
import { across, along, dx, dy, halfWidth, type CrossingMode } from '../src/crossing.js';
import { CELL } from '../src/map.js';

const range = (samples: number[]): number => Math.max(...samples) - Math.min(...samples);

function traverse(mode: CrossingMode, reverse: boolean, angle: number, offAxis = false) {
  sim.loadMap('crossing', 22000, mode, reverse, angle);
  if (offAxis) sim.order((reverse ? 13.5 : 60.5) * CELL, (reverse ? 12.5 : 32.5) * CELL, 0, 0);
  const sign = reverse ? -1 : 1;
  const lanes = new Map<number, number>();
  const angles: number[] = [], headings: number[] = [];
  for (let tick = 0; tick < 1800 && lanes.size < sim.N; tick++) {
    const xs = sim.ux.slice(), ys = sim.uy.slice();
    sim.step();
    for (let i = 0; i < sim.N; i++) {
      if (lanes.has(i)) continue;
      const a = along(xs[i] / CELL, ys[i] / CELL) * sign, b = along(sim.ux[i] / CELL, sim.uy[i] / CELL) * sign;
      if (a >= 0 || b < 0) continue;
      const t = a / (a - b);
      lanes.set(i, across((xs[i] + t * (sim.ux[i] - xs[i])) / CELL, (ys[i] + t * (sim.uy[i] - ys[i])) / CELL));
    }
    const g = sim.march;
    if (g?.alive && Math.abs(along(g.x / CELL, g.y / CELL)) <= 3) {
      marchTrailAt(g, sim.RULES, g.lead);
      angles.push(Math.atan2(sign * (dx * MARCH_POINT.lx + dy * MARCH_POINT.ly), sign * (-dy * MARCH_POINT.lx + dx * MARCH_POINT.ly)) * 180 / Math.PI);
      headings.push(Math.atan2(sign * (-dy * g.hx + dx * g.hy), sign * (dx * g.hx + dy * g.hy)) * 180 / Math.PI);
    }
  }
  expect(angles.length).toBeGreaterThan(5);
  const sorted = [...lanes.values()].sort((a, b) => a - b);
  const span = sorted[Math.floor((sorted.length - 1) * 0.95)] - sorted[Math.floor((sorted.length - 1) * 0.05)];
  return { count: lanes.size, span, axis: range(angles), yaw: range(headings), error: Math.max(...angles.map(Math.abs)), max: Math.max(...sorted.map(Math.abs)) };
}

it.each([0, -20, -44.12].flatMap(angle => [false, true].map(reverse => ({ angle, reverse }))))('crosses at $angle degrees (reverse=$reverse)', ({ angle, reverse }) => {
  const cells = traverse('cells', reverse, angle), movement = traverse('movement', reverse, angle), exact = traverse('section', reverse, angle);
  expect([cells.count, movement.count, exact.count]).toEqual([sim.N, sim.N, sim.N]);
  expect(exact.span).toBeGreaterThan(cells.span + 0.3);
  if (angle === -20) expect(movement.axis).toBeGreaterThan(30);
  expect(exact.error).toBeLessThan(1);
  expect(traverse('section', reverse, angle)).toEqual(exact);
  expect(exact.max).toBeLessThan(halfWidth);
  expect(exact.span).toBeGreaterThan(1.6);
  expect(exact.span).toBeGreaterThan(movement.span + 0.3);
  expect(exact.axis).toBeLessThan(1);
  expect(exact.yaw).toBeLessThan(1);
});

it.each([false, true])('keeps the head straight while following a field to an off-axis goal (reverse=%s)', reverse => {
  const cells = traverse('cells', reverse, -20, true), exact = traverse('section', reverse, -20, true);
  expect(exact.count).toBe(sim.N);
  expect(cells.yaw).toBeGreaterThan(5);
  expect(exact.yaw).toBeLessThan(1);
});

it.each([[-20, 60.5, 32.5], [-20, 47.5, 20.5], [-44.12, 43.5, 7.5], [-44.12, 52.5, 29.5]])('reaches an off-axis goal at %s degrees (%s, %s)', (angle, x, y) => {
  sim.loadMap('crossing', 22000, 'section', false, angle);
  sim.order(x * CELL, y * CELL, 0, 0);
  const gx = sim.spotX.slice(), gy = sim.spotY.slice();
  for (let tick = 0; tick < 1800; tick++) sim.step();
  expect(sim.marching()).toBe(false);
  const remaining = sim.ux.filter((px, i) => Math.hypot(px - gx[i], sim.uy[i] - gy[i]) > 1);
  expect(remaining.length).toBe(0);
  expect(sim.march!.arrived).toBe(true);
});

it.each([false, true])('stages a loose formation inside the rim and brings it across (reverse=%s)', reverse => {
  sim.setFormation('loose');
  try {
    sim.loadMap('crossing', 22000, 'section', reverse, -44.12);
    const gx = sim.spotX.slice(), gy = sim.spotY.slice();
    for (let tick = 0; tick < 1800; tick++) sim.step();
    expect(sim.ux.every((x, i) => Math.hypot(x - gx[i], sim.uy[i] - gy[i]) < 1)).toBe(true);
  } finally {
    sim.setFormation('line');
  }
});

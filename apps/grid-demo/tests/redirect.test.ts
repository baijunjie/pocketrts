import { afterEach, expect, it } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W } from '../src/map.js';
import { createSim, DT, HOME, MARCH } from '../src/sim.js';

afterEach(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

function army(map: string) {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf(map));
  return s;
}

it('keeps the lower wing with the wedge when redirected beyond the gates', () => {
  const s = army('gates');
  s.setFormation('wedge');
  s.order(62 * CELL, 17 * CELL, 0, 0);
  while (s.tick < 1121) s.step();
  s.order(59.6 * CELL, 31.9 * CELL, 0, 0);
  const m = s.inside.motion;
  let apart = 0;
  while (s.tick < 55 / DT) {
    s.step();
    apart = Math.max(apart, m.state.reduce((n, state) => n + Number(state !== MARCH), 0));
  }
  expect(apart).toBe(0);
  while (s.tick < 110 / DT && !m.state.every(state => state === HOME)) s.step();
  expect(m.state.every(state => state === HOME)).toBe(true);
}, 90_000);

it.each([
  ['reform', 59.5, 35.5],
  ['near', 42.5, 9.5],
  ['adjust', 42.5, 9.5],
  ['tail', 42.5, 9.5],
  ['extend', 42.5, 9.5],
] as const)('continues out of the upper street on a new order (%s)', (change, tx, ty) => {
  const s = army('streets');
  s.setFormation('line');
  s.order(60.5 * CELL, 8.5 * CELL, 0, 0);
  while (s.tick < 39 / DT) s.step();
  const inStreet = () => Array.from(s.ux.keys()).filter(i => s.ux[i] >= 32 * CELL && s.ux[i] < 39 * CELL
    && s.uy[i] >= 7 * CELL && s.uy[i] < 10 * CELL);
  const inside = inStreet();
  expect(inside.length).toBeGreaterThan(40);
  s.order(tx * CELL, ty * CELL, 0, 0);
  const duringWindUp = change === 'tail' || change === 'extend';
  let redirected = false;
  while (s.tick < 90 / DT && inside.length) {
    if (change === 'reform' && s.tick === 43 / DT) s.setFormation('loose');
    if (change === 'adjust') {
      if (s.tick === 1185) s.order(43.5 * CELL, 8.5 * CELL, 0, 0);
      if (s.tick === 1200) s.order(tx * CELL, ty * CELL, 0, 0);
    }
    // Order on the first wind-up step. The approach time depends on the
    // spacing at the entrance, but the street must still be occupied.
    if (duringWindUp && !redirected && s.march?.tail) {
      redirected = true;
      expect(s.tick).toBeLessThan(43 / DT);
      inside.splice(0, inside.length, ...inStreet());
      expect(inside.length).toBeGreaterThan(40);
      s.order((change === 'tail' ? 43 : 47.5) * CELL, ty * CELL, 0, 0);
    }
    s.step();
    for (let j = inside.length - 1; j >= 0; j--) {
      const x = s.ux[inside[j]] / CELL;
      if (x < 32) throw new Error(`Member ${inside[j]} returned through the entrance at tick ${s.tick}`);
      if (x >= 39) inside.splice(j, 1);
    }
  }
  expect(redirected).toBe(duringWindUp);
  expect(inside).toHaveLength(0);
  if (change === 'adjust' || duringWindUp) {
    const m = s.inside.motion;
    while (s.tick < 130 / DT && !m.state.every(v => v === HOME)) s.step();
    expect(m.state.every(v => v === HOME)).toBe(true);
  }
}, 90_000);

it.each([
  ['gates', 62, 22, 830, 13, 22, 35, 37, 'once'],
  ['gates', 62, 22, 830, 13, 22, 35, 37, 'repeat'],
  ['gates', 62, 22, 830, 13, 22, 35, 37, 'line'],
  ['streets', 59.5, 20.5, 750, 12.5, 35.5, 28, 43, 'once'],
  ['rocks', 61.5, 35.5, 1050, 12.5, 37.5, 28, 43, 'once'],
] as const)('keeps the rear west of %s on a counterorder (case %#)',
  (map, x, y, tick, tx, ty, west, east, change) => {
    const s = army(map);
    s.setFormation('column');
    s.order(x * CELL, y * CELL, 0, 0);
    while (s.tick < tick) s.step();
    if (change !== 'once') {
      if (change === 'line') s.setFormation('line');
      else s.order(tx * CELL, ty * CELL, 0, 0);
      while (s.tick < tick + 15) s.step();
    }
    const start = s.ux.slice();
    const rear = Array.from(s.ux.keys()).filter(i => s.ux[i] < west * CELL);
    expect(rear.length).toBeGreaterThan(100);
    s.order((change === 'once' ? tx : tx + 0.5) * CELL, ty * CELL, 0, 0);
    let furthest = 0, backtrack = 0;
    while (s.tick < 145 / DT && !s.inside.motion.state.every(v => v === HOME)) {
      s.step();
      for (const i of rear) {
        furthest = Math.max(furthest, s.ux[i]);
        backtrack = Math.max(backtrack, s.ux[i] - start[i]);
      }
    }
    expect(furthest).toBeLessThan(east * CELL);
    if (map === 'rocks') expect(backtrack).toBeLessThan(5 * CELL);
    expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
  }, 120_000);

it('keeps the current bearing on a short shift despite a reversed arrival facing', () => {
  const s = army('gates');
  s.setFormation('line');
  s.order(62 * CELL, 22 * CELL, -1, 0);
  while (s.tick < 210) s.step();
  const x = s.ux.slice(), y = s.uy.slice();
  s.order(19 * CELL, 22 * CELL, 0, 0);
  let far = 0;
  while (s.tick < 20 / DT && !s.inside.motion.state.every(v => v === HOME)) {
    s.step();
    for (let i = 0; i < s.N; i++) far = Math.max(far, Math.hypot(s.ux[i] - x[i], s.uy[i] - y[i]));
  }
  expect(far).toBeLessThan(2 * CELL);
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
}, 30_000);

it.each([
  ['river', 'wedge', 60.5, 20.5, 'loose', 37, 58.5, 12.5],
  ['rocks', 'column', 59.5, 8.5, 'line', 37.5, 67.5, 36.5],
] as const)('does not strand a file against the bank or a rock on %s',
  (map, initial, x, y, shape, time, tx, ty) => {
    const s = army(map);
    s.setFormation(initial);
    const { motion: m, ground } = s.inside;
    s.order(x * CELL, y * CELL, 0, 0);
    while (s.tick < 34 / DT) s.step();
    s.setFormation(shape);
    while (s.tick < time / DT) s.step();
    s.order(tx * CELL, ty * CELL, 0, 0);
    const blocked = new Int32Array(s.N);
    let longest = 0;
    while (s.tick < 280 / DT && !m.state.every(v => v === HOME)) {
      s.step();
      const g = s.march;
      if (!g || g.gather || g.tail) continue;
      for (let i = 0; i < s.N; i++) {
        const j = g.rowStart[m.row[i]] + m.col[i];
        if (m.state[i] === MARCH && ground.lineBlocked(s.ux[i], s.uy[i], g.mX[j], g.mY[j])) {
          longest = Math.max(longest, ++blocked[i]);
        } else blocked[i] = 0;
      }
    }
    expect(longest * DT).toBeLessThan(20);
    expect(m.state.every(v => v === HOME)).toBe(true);
  }, 180_000);

it('rounds the third wall before opening the line towards the nearby goal across the fourth', () => {
  const s = army('corridor');
  s.setFormation('column');
  s.order(59.5 * CELL, 27.5 * CELL, 0, 0);
  while (s.tick < 48 / DT) s.step();
  s.setFormation('line');
  while (s.tick < 54 / DT) s.step();
  s.order(68.5 * CELL, 29.5 * CELL, 0, 0);
  // The return aisle is ten cells wide. At the wall tip the outer files
  // should still be turning, not fanning across to the opposite wall.
  let outer = 0;
  while (s.tick < 290 / DT) {
    s.step();
    for (let i = 0; i < s.N; i++) {
      if (s.uy[i] > 37 * CELL && s.ux[i] < 64 * CELL) outer = Math.max(outer, s.ux[i]);
    }
  }
  expect(outer / CELL).toBeGreaterThan(54);
  expect(outer / CELL).toBeLessThan(60);
}, 180_000);

it('regroups near the slow rear when a turn between hairpins is cancelled', async () => {
  const s = army('corridor');
  s.setFormation('loose');
  // Preserve the canvas coordinates from the demo. Rounding to cell centres
  // changes which side of the bend the last ranks occupy on the counterorder.
  for (const [tick, x, y] of [
    [0, 1095.9999842806842, 647.9999678233114],
    [5040, 151.99999214034204, 168.0000257413509],
    [6720, 1095.9999842806842, 647.9999678233114],
    [6810, 183.99999607017102, 344.0000257413509],
  ]) {
    while (s.tick < tick) {
      s.step();
      if (s.tick % 300 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    s.order(x, y, 0, 0);
  }
  const g = s.march!;
  expect(g.gather).toBe(true);
  const rear = Array.from(s.ucls.keys()).filter(i => s.ucls[i] === 7);
  expect(rear.length).toBeGreaterThan(0);
  const walked = new Float64Array(s.N);
  const x = s.ux.slice(), y = s.uy.slice(), start = s.tick, odo = g.odo;
  while (g.gather && s.tick - start < 25 / DT) {
    s.step();
    if (g.gather && g.odo !== odo) throw new Error('The column advanced before assembly');
    for (const i of rear) {
      walked[i] += Math.hypot(s.ux[i] - x[i], s.uy[i] - y[i]);
      x[i] = s.ux[i];
      y[i] = s.uy[i];
    }
  }
  expect(g.gather).toBe(false);
  expect(Math.max(...walked)).toBeLessThan(20 * CELL);
}, 180_000);

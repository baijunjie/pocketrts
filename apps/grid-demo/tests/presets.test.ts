import { expect, it } from 'vitest';
import * as sim from '../src/sim.js';
import { block, CELL, cellAt, MAPS } from '../src/map.js';

it.each(MAPS.map(m => m.id))('loads %s with the army standing still until it is ordered', id => {
  sim.loadMap(id);
  const x0 = sim.ux.slice(0, sim.N), y0 = sim.uy.slice(0, sim.N);
  for (let tick = 0; tick < 90; tick++) sim.step();
  expect(sim.marching()).toBe(false);
  expect(sim.goalCell).toBe(-1);
  expect(sim.planned).toBe(false);
  let moved = 0;
  for (let i = 0; i < sim.N; i++) {
    expect(block[cellAt(sim.ux[i], sim.uy[i])]).toBe(0);
    moved = Math.max(moved, Math.hypot(sim.ux[i] - x0[i], sim.uy[i] - y0[i]));
  }
  // Units placed on the same open cell (their spots fell in a wall) push apart a little, but nobody walks off
  expect(moved).toBeLessThan(CELL);
});

it('marches across a preset once it is ordered', () => {
  sim.loadMap('gates');
  sim.order(56.5 * CELL, 22.5 * CELL, 1, 0);
  sim.step();
  expect(sim.marching()).toBe(true);
});

it('takes up a new formation where it stands while it has no order', () => {
  sim.loadMap('open');
  const x0 = sim.ux.slice(0, sim.N);
  sim.setFormation('column');
  expect(sim.ux.slice(0, sim.N)).not.toEqual(x0);
  sim.setFormation('line');
  expect(sim.ux.slice(0, sim.N)).toEqual(x0);
});

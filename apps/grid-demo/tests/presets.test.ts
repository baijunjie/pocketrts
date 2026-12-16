import { bodyClear, formationShape, lineFormation } from '@pocketrts/grid';
import { expect, it } from 'vitest';
import { createSim, sim } from '../src/sim.js';
import { block, CELL, cellAt, GridMap, H, MAPS, presetOf, W } from '../src/map.js';

it.each(MAPS)('fits the entire starting column on $id without moving anyone around a wall', preset => {
  const s = createSim(new GridMap(W, H), sim.army);
  s.loadMap(preset);
  s.setFormation('column');
  const { units, ground } = s.inside;
  const row = lineFormation(units, 0, 0, 1, 0, null, formationShape('column', s.army.scale));
  // The entire column can shift to clear the map border. Its members keep their relative positions.
  const dx = s.ux[0] - row.sx[0], dy = s.uy[0] - row.sy[0];
  for (let i = 0; i < s.N; i++) {
    expect(s.ux[i] - row.sx[i]).toBeCloseTo(dx, 3);
    expect(s.uy[i] - row.sy[i]).toBeCloseTo(dy, 3);
    expect(bodyClear(ground, s.ux[i], s.uy[i], units[i].radius)).toBe(true);
  }
});

it.each(MAPS.map(m => m.id))('loads %s with the army standing still until it is ordered', id => {
  sim.loadMap(presetOf(id));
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

it.each(MAPS)('starts marching toward the suggested goal on $id', preset => {
  sim.loadMap(preset);
  const { cell: [x, y], facing: [fx, fy] } = preset.demoGoal;
  const goal = y * sim.map.w + x;
  expect(block[goal]).toBe(0);
  sim.order((x + 0.5) * CELL, (y + 0.5) * CELL, fx, fy);
  sim.step();
  expect(sim.goalCell).toBe(goal);
  expect(sim.marching()).toBe(true);
});

it('lays the formation exactly at the ordered point among rocks: only the units whose spots are taken step aside', () => {
  sim.loadMap(presetOf('rocks'));
  // A point among the rocks where fewer than a quarter of the spots are taken (about a sixth), so the formation is
  // kept rather than given up for a gathering (see the next test)
  const gx = 58.5 * CELL, gy = 14.5 * CELL;
  sim.order(gx, gy, 1, 0);
  // The march ends at the ordered point
  expect([sim.march!.destX, sim.march!.destY]).toEqual([gx, gy]);
  // The formation as laid out about that point, facing as ordered: the units whose bodies are clear on their spots
  // stand exactly there, the others (spots in a rock, beside one, or behind the rocks) each on a place of their own
  const shape = lineFormation(sim.inside.units, gx, gy, 1, 0, null, formationShape('line', sim.army.scale));
  const clear = (i: number, x: number, y: number): boolean => bodyClear(sim.inside.ground, x, y, sim.inside.units[i].radius);
  let kept = 0, aside = 0;
  for (let i = 0; i < sim.N; i++) {
    // Every unit stands with its whole body clear of the rocks
    expect(clear(i, sim.spotX[i], sim.spotY[i]), `unit ${i} clear`).toBe(true);
    if (sim.spotX[i] === shape.sx[i] && sim.spotY[i] === shape.sy[i]) kept++;
    else aside++;
  }
  // Without a gathering at most a quarter of the units step aside, and the rest keep their formation spots
  expect(kept).toBeGreaterThanOrEqual(sim.N * 3 / 4);
  expect(aside).toBeGreaterThan(0);
});

it('gathers about the ordered point among rocks where more than a quarter of the formation spots are taken', () => {
  sim.loadMap(presetOf('rocks'));
  const gx = 60.5 * CELL, gy = 22.5 * CELL;
  sim.order(gx, gy, 1, 0);
  expect([sim.march!.destX, sim.march!.destY]).toEqual([gx, gy]);
  const shape = lineFormation(sim.inside.units, gx, gy, 1, 0, null, formationShape('line', sim.army.scale));
  const clear = (i: number, x: number, y: number): boolean => bodyClear(sim.inside.ground, x, y, sim.inside.units[i].radius);
  // The formation does not fit here: more than a quarter of its spots have a unit's body reach into a rock
  let blocked = 0, kept = 0, reach = 0, far = 0;
  // Per rank class, how far its units stand along the facing: [frontmost, rearmost]
  const ranks = new Map<number, [number, number]>();
  for (let i = 0; i < sim.N; i++) {
    if (!clear(i, shape.sx[i], shape.sy[i])) blocked++;
    // Every unit stands with its whole body clear of the rocks
    expect(clear(i, sim.spotX[i], sim.spotY[i]), `unit ${i} clear`).toBe(true);
    if (sim.spotX[i] === shape.sx[i] && sim.spotY[i] === shape.sy[i]) kept++;
    reach = Math.max(reach, Math.hypot(shape.sx[i] - gx, shape.sy[i] - gy));
    far = Math.max(far, Math.hypot(sim.spotX[i] - gx, sim.spotY[i] - gy));
    const fwd = sim.spotX[i] - gx, row = sim.inside.units[i].row, r = ranks.get(row);
    if (r) ranks.set(row, [Math.max(r[0], fwd), Math.min(r[1], fwd)]);
    else ranks.set(row, [fwd, fwd]);
  }
  expect(blocked).toBeGreaterThan(sim.N / 4);
  // The formation is given up: the army gathers about the point, no further from it than the formation reached
  expect(kept).toBeLessThan(sim.N / 4);
  expect(far).toBeLessThanOrEqual(reach);
  // The rank classes keep their order along the facing: each stands wholly behind the one ahead of it
  const rows = [...ranks.keys()].sort((a, b) => a - b);
  expect(rows.length).toBeGreaterThan(1);
  for (let k = 1; k < rows.length; k++) expect(ranks.get(rows[k])![0], `rank ${rows[k]}`).toBeLessThanOrEqual(ranks.get(rows[k - 1])![1]);
});

it('takes up a new formation where it stands while it has no order', () => {
  sim.loadMap(presetOf('gates'));
  const x0 = sim.ux.slice(0, sim.N);
  sim.setFormation('column');
  expect(sim.ux.slice(0, sim.N)).not.toEqual(x0);
  sim.setFormation('line');
  expect(sim.ux.slice(0, sim.N)).toEqual(x0);
});

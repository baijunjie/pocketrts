import { expect, it, vi } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W, type MapPreset } from '../src/map.js';

type Sims = typeof import('../src/sim.js');

/**
 * The boulder field, and the same boulders with a wall behind some of them: the same obstacles (by their lowest cell)
 * with another way, or none, on their far side. A march measures both alike, by its goal, its flow field's version
 * and the obstacle, which are the same on both maps.
 */
const rocks = presetOf('rocks');
const walled = (x: number, y0: number, y1: number): MapPreset => ({
  ...rocks,
  id: `rocks-wall-${x}`,
  paint(m) {
    rocks.paint(m);
    for (let y = y0; y <= y1; y++) m.setCell(x, y, 'wall');
  },
});
const MAPS = [rocks, walled(50, 1, 30), walled(45, 1, 20)];
const STEPS = 600;

/** The army ordered across `preset` in simulation module `sims`, and a checksum of every unit's position at every step. */
function run(sims: Sims, preset: MapPreset): { step(): void; hash(): number } {
  const s = sims.createSim(new GridMap(W, H), ARMY);
  s.loadMap(preset);
  s.order(56.5 * CELL, 22.5 * CELL, 1, 0);
  let h = 0x811c9dc5;
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  return {
    step() {
      s.step();
      for (let i = 0; i < s.N; i++) {
        f[0] = s.ux[i];
        h = Math.imul(h ^ u[0], 0x01000193) >>> 0;
        f[0] = s.uy[i];
        h = Math.imul(h ^ u[0], 0x01000193) >>> 0;
      }
    },
    hash: () => h,
  };
}

/** The simulation and the package it runs on loaded afresh: nothing an earlier run left in their modules. */
async function fresh(): Promise<Sims> {
  vi.resetModules();
  return import('../src/sim.js');
}

it('runs every army exactly as it runs alone, with other simulations on other maps before it or taking turns with it', async () => {
  const alone: number[] = [];
  for (const m of MAPS) {
    const r = run(await fresh(), m);
    for (let t = 0; t < STEPS; t++) r.step();
    alone.push(r.hash());
  }
  // One after another, as the demo loads one map after another
  const sims = await fresh();
  MAPS.forEach((m, k) => {
    const r = run(sims, m);
    for (let t = 0; t < STEPS; t++) r.step();
    expect(r.hash(), `${m.id} after the others`).toBe(alone[k]);
  });
  // Taking turns step by step
  const turns = await fresh(), rs = MAPS.map(m => run(turns, m));
  for (let t = 0; t < STEPS; t++) for (const r of rs) r.step();
  rs.forEach((r, k) => expect(r.hash(), `${MAPS[k].id} taking turns`).toBe(alone[k]));
}, 300_000);

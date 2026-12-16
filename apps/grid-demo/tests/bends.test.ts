import { expect, it } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W } from '../src/map.js';
import { createSim, DT, HOME } from '../src/sim.js';

// Yield during long simulations so the test worker can report progress.
const yieldToWorker = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function corridor(shape: 'wedge' | 'line' | 'loose') {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('corridor'));
  s.setFormation(shape);
  s.order(68.5 * CELL, 31.5 * CELL, 0, 0);
  return s;
}

// Follow the members through the first two hairpins and into the third.
// The head can slow to let the outside files catch up. Repeatedly backing
// up whole ranks, or stopping most of the army, is visible even at 1x.
it.each(['wedge', 'line', 'loose'] as const)('keeps the %s moving through successive hairpins', async shape => {
  const s = corridor(shape), g = s.march!, m = s.inside.motion;
  const x = s.ux.slice(), y = s.uy.slice();
  // The last corridor can hold everybody at ordinary spacing. No
  // destination should be across the wall, even for the loose army.
  expect(s.spotX.every(x => x > 64 * CELL)).toBe(true);
  const threshold = 0.12 * CELL * 3 * DT;
  let samples = 0, back = 0, still = 0;
  // Watch actual crossings over the tip of the second wall. A moving
  // army can still leave a full row gap between batches of cavalry.
  let broad = 0, occupied = 0;
  let crossed = 0, lastCrossing = 0, longestGap = 0;
  while (s.tick < 270 / DT && g.x < 55 * CELL) {
    if (s.tick % 300 === 0) await yieldToWorker();
    s.step();
    if (s.tick % 3) continue;
    if (!g.gather && g.x >= 21 * CELL) {
      let inner = 0, outer = 9 * CELL, count = 0;
      for (let i = 0; i < s.N; i++) {
        if (Math.abs(s.ux[i] - 41 * CELL) < 0.6 * CELL && s.uy[i] < 9 * CELL) {
          inner = Math.max(inner, s.uy[i]);
          outer = Math.min(outer, s.uy[i]);
          count++;
        }
        if (shape === 'line' && s.ucls[i] === 0 && x[i] < 41 * CELL && s.ux[i] >= 41 * CELL) {
          if (crossed) longestGap = Math.max(longestGap, s.tick - lastCrossing);
          crossed++;
          lastCrossing = s.tick;
        }
        const j = g.rowStart[m.row[i]] + m.col[i];
        const dx = s.ux[i] - x[i], dy = s.uy[i] - y[i];
        if (dx * g.mHx[j] + dy * g.mHy[j] < -threshold) back++;
        if (Math.hypot(dx, dy) < threshold) still++;
      }
      // Measure the moving bodies above the wall, excluding the first
      // and last few files. A symmetric curvature cap leaves only 2 cells.
      if (count >= 8) {
        occupied++;
        if (inner - outer > 3 * CELL) broad++;
      }
      samples++;
    }
    x.set(s.ux);
    y.set(s.uy);
  }
  expect(g.x).toBeGreaterThanOrEqual(55 * CELL);
  if (shape === 'loose') expect(broad).toBeGreaterThan(occupied / 2);
  if (shape === 'line') {
    expect(crossed).toBe(ARMY.counts[0]);
    // Allow one body length at marching speed, plus one sampling interval.
    expect(longestGap * DT).toBeLessThanOrEqual(2 * ARMY.classes[0].radius / g.speed + 3 * DT);
  }
  expect(samples).toBeGreaterThan(0);
  expect(back / samples).toBeLessThan(0.1);
  expect(still / samples / s.N).toBeLessThan(0.05);
}, 180_000);

it('keeps the occupied turn when the goal moves farther down the next leg', async () => {
  const s = corridor('wedge'), m = s.inside.motion;
  const cleared = new Uint8Array(s.N);
  let retreats = 0;
  while (s.tick < 350 / DT && !m.state.every(v => v === HOME)) {
    if (s.tick === Math.round(48 / DT)) s.order(47.5 * CELL, 25.5 * CELL, 0, 0);
    if (s.tick === Math.round(105 / DT)) {
      s.order(58.5 * CELL, 29.5 * CELL, 0, 0);
      expect(s.march?.gather).toBe(false);
    }
    if (s.tick % 300 === 0) await yieldToWorker();
    s.step();
    // Once past a wall nobody should cross back to its other side.
    for (let i = 0; i < s.N; i++) {
      const x = s.ux[i] / CELL;
      if (cleared[i] && x < 28 + (cleared[i] - 1) * 12) retreats++;
      if (x > 42) cleared[i] = 2;
      else if (x > 30 && !cleared[i]) cleared[i] = 1;
    }
  }
  expect(retreats).toBe(0);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('forms loose ranks on the approach and exchanges ends when ordered home across a hairpin', async () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('corridor'));
  s.setFormation('loose');
  s.order(68.5 * CELL, 40.5 * CELL, 0, 0);
  const g = s.march!, m = s.inside.motion;
  expect(g.gather).toBe(true);
  while (g.gather && s.tick < 40 / DT) s.step();
  expect(g.gather).toBe(false);
  // The first rank has room to stand abreast before it reaches the wall.
  // Measure people, not the planned width or the displayed band.
  const across: number[] = [], along: number[] = [];
  for (let i = 0; i < s.N; i++) {
    if (m.row[i] !== 0) continue;
    across.push(s.uy[i] * g.hx - s.ux[i] * g.hy);
    along.push(s.ux[i] * g.hx + s.uy[i] * g.hy);
  }
  expect(Math.max(...across) - Math.min(...across)).toBeGreaterThan(0.7 * g.rowW[0]);
  expect(Math.max(...along) - Math.min(...along)).toBeLessThan(g.rowSp[0]);

  // The front faces up the fourth aisle while the rear is still
  // heading down the third. The new order takes them back over that bend.
  while (s.tick < 270 / DT && (g.x < 55 * CELL || g.y > 21 * CELL)) {
    if (s.tick % 300 === 0) await yieldToWorker();
    s.step();
  }
  expect(s.ux.some(x => x > 54 * CELL)).toBe(true);
  expect(s.ux.some(x => x < 52 * CELL)).toBe(true);
  s.order(4.5 * CELL, 7.5 * CELL, 0, 0);
  const back = s.march!, turn = s.tick;
  expect(back.gather).toBe(true);
  while (back.gather && s.tick - turn < 45 / DT) s.step();
  expect(back.gather).toBe(false);
  let furthest = 0;
  while (s.tick - turn < 310 / DT && !m.state.every(v => v === HOME)) {
    if (s.tick % 300 === 0) await yieldToWorker();
    s.step();
    if (s.tick % 3 === 0) {
      if (!back.tail && !back.arrived) expect(m.marchOf.every(id => id === back.id)).toBe(true);
      for (const x of s.ux) furthest = Math.max(furthest, x);
    }
  }
  expect(furthest).toBeLessThan(64 * CELL);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

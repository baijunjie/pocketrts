import { expect, it } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W } from '../src/map.js';
import { createSim, DT } from '../src/sim.js';

// Leave room beyond both ends so the walls do not choose the rally point.
function marchingColumn() {
  const s = createSim(new GridMap(144, 100), ARMY);
  s.loadMap({ id: 'plain', name: 'Plain', start: [48, 50], paint() {} });
  s.setFormation('column');
  s.order(125 * CELL, 50 * CELL, 0, 0);
  while (s.tick < 10 / DT) s.step();
  return s;
}

// Simulated seconds and mean slow-class displacement in cells when
// holding the army centre fixed. Allow headroom for steering changes.
it.each([
  ['line', 11.4, 8.69],
  ['reverse', 27.2, 23.01],
  ['slow front', 26, 7.72],
] as const)('shares the walk according to speed on a change to %s', (change, seconds, cells) => {
  const s = marchingColumn(), m = s.inside.motion;
  // The pivot must follow effective speed even when the slowest class
  // is now at the front. No hard-coded preference for a rank or kind.
  if (change === 'slow front') {
    for (let i = 0; i < s.N; i++) if (m.rank[i] === 0) m.speedFactor[i] = 0.125;
  }
  const slow = Math.min(...Array.from(m.speed, (v, i) => v * m.speedFactor[i]));
  const x = s.ux.slice(), y = s.uy.slice(), start = s.tick;
  if (change === 'reverse') s.order(16 * CELL, 50 * CELL, 0, 0);
  else s.setFormation('line');
  const g = s.march!, front = [g.x, g.y];
  expect(g.gather).toBe(true);
  while (g.gather && s.tick - start < 35 / DT) {
    s.step();
    expect([g.x, g.y, g.v]).toEqual([...front, 0]);
  }
  expect(g.gather).toBe(false);
  let distance = 0, count = 0, shift = 0;
  for (let i = 0; i < s.N; i++) {
    const j = g.rowStart[m.row[i]] + m.col[i];
    expect(Math.hypot(s.ux[i] - g.mX[j], s.uy[i] - g.mY[j])).toBeLessThanOrEqual(m.radius[i]);
    shift += s.ux[i] - x[i];
    if (m.speed[i] * m.speedFactor[i] === slow) {
      distance += Math.hypot(s.ux[i] - x[i], s.uy[i] - y[i]);
      count++;
    }
  }
  expect(distance / count / CELL).toBeLessThan(cells * 0.7);
  expect((s.tick - start) * DT).toBeLessThan(seconds * 0.8);
  expect((change === 'slow front' ? shift : -shift) / s.N / CELL).toBeGreaterThan(3);
  for (let k = 0; k < 30; k++) s.step();
  expect(g.v).toBeGreaterThan(0);
}, 30_000);

function approachingGates(shape: 'column' | 'line', tick: number) {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('gates'));
  s.setFormation(shape);
  s.order(62 * CELL, 22 * CELL, 0, 0);
  while (s.tick < tick) s.step();
  return s;
}

it('keeps the chosen places when the goal moves slightly during a formation change', () => {
  const s = approachingGates('column', 270);
  s.setFormation('line');
  const centre = () => s.march!.mX.subarray(0, s.N).reduce((a, b) => a + b, 0) / s.N;
  const before = centre();
  while (s.tick < 345) s.step();
  expect(s.march?.gather).toBe(true);
  s.order(62.01 * CELL, 22 * CELL, 0, 0);
  expect(Math.abs(centre() - before)).toBeLessThan(0.1 * CELL);
  while (s.march?.gather && s.tick < 270 + 9 / DT) s.step();
  expect(s.march?.gather).toBe(false);
}, 30_000);

it('drops the adjustment when a turn is cancelled', () => {
  const s = approachingGates('line', 330);
  const centre = () => s.ux.reduce((a, b) => a + b, 0) / s.N;
  const before = centre();
  s.order(3 * CELL, 22 * CELL, 0, 0);
  while (s.tick < 342) s.step();
  expect(s.march?.gather).toBe(true);
  s.order(62 * CELL, 22 * CELL, 0, 0);
  while (s.march?.gather && s.tick < 330 + 4 / DT) s.step();
  expect(s.march?.gather).toBe(false);
  expect(Math.abs(centre() - before)).toBeLessThan(0.5 * CELL);
}, 30_000);

import { afterEach, expect, it } from 'vitest';
import { ARMY, type Army } from '../src/armies.js';
import { CELL, GridMap } from '../src/map.js';
import { createSim, DT, HOME, IDLE, type Sim } from '../src/sim.js';

// A march steps for seconds without yielding: let Vitest's messages through between tests.
afterEach(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

const K = CELL / 32;
const SMALL: Army = {
  scale: K,
  classes: [
    { name: 'cavalry', color: '', row: 0, kind: 0, radius: 8 * K, speed: 102 * K },
    { name: 'foot', color: '', row: 1, kind: 1, radius: 6 * K, speed: 58 * K },
    { name: 'bows', color: '', row: 2, kind: 2, radius: 6 * K, speed: 58 * K },
    { name: 'guns', color: '', row: 3, kind: 3, radius: 10 * K, speed: 30 * K },
  ],
  counts: [16, 52, 48, 4],
};

/** How long a unit on the march must hardly move to count as stopped, in seconds. */
const STOPPED_S = 5;

/** A wall across the map with one gate in it, and huts of 2 × 2 cells beyond: `set` paints one cell. */
function camp(set: (x: number, y: number) => void, wall: (at: number) => readonly [number, number], length: number, gate: readonly [number, number], huts: readonly (readonly [number, number])[]): void {
  for (let at = 0; at < length; at++) if (at < gate[0] || at >= gate[0] + gate[1]) set(...wall(at));
  for (const [x, y] of huts) for (let i = 0; i < 4; i++) set(x + (i & 1), y + (i >> 1));
}

/** Runs the order to its end, within `limitS`: the most units stopped at one time, and whether everybody came home. */
function march(s: Sim, limitS: number): { most: number; home: boolean } {
  const { state } = s.inside.motion, px = s.ux.slice(), py = s.uy.slice(), still = new Int32Array(s.N);
  const resting = (i: number) => state[i] === HOME || state[i] === IDLE;
  let most = 0, marching = true;
  while (marching && s.tick < limitS / DT) {
    s.step();
    marching = false;
    let stopped = 0;
    for (let i = 0; i < s.N; i++) {
      const moved = Math.hypot(s.ux[i] - px[i], s.uy[i] - py[i]);
      px[i] = s.ux[i];
      py[i] = s.uy[i];
      if (!resting(i)) marching = true;
      still[i] = !resting(i) && moved < 0.15 * s.inside.units[i].speed * DT ? still[i] + 1 : 0;
      if (still[i] >= STOPPED_S / DT) stopped++;
    }
    most = Math.max(most, stopped);
  }
  return { most, home: state.every(v => v === HOME) };
}

// Coming through the gate the column draws out between the huts, and places behind stand until the ranks ahead have
// moved on. Those places move nowhere, so they must not hold back the front rank and with it the whole column.
it.each([
  ['six huts', 27, 5, [[23, 12], [34, 16], [18, 8], [21, 16], [28, 19], [26, 19]]],
  ['seven huts', 26, 4, [[26, 23], [28, 23], [19, 14], [13, 17], [20, 8], [32, 18], [23, 20]]],
  // (here the places stand while the ranks behind come up to the goal)
  ['four huts', 24, 3, [[25, 20], [32, 19], [23, 8], [30, 21]]],
] as const)('keeps moving through a camp gate while places wait for the ranks ahead (%s)', (_, gate, width, huts) => {
  const s = createSim(new GridMap(48, 56), SMALL);
  s.loadMap({ id: 'camp', name: 'camp', start: [24, 42], paint: m => camp((x, y) => m.setCell(x, y, 'wall'), x => [x, 29], 48, [gate, width], huts) });
  s.order(24.5 * CELL, 5.5 * CELL, 0, -1);
  const { most, home } = march(s, 100);
  expect(home).toBe(true);
  // A few units queue at the gate or beside a hut. A sixth of the army at once means that the column itself stopped.
  expect(most).toBeLessThan(s.N / 6);
}, 60_000);

// The slowest units come through the gate last, and their places fall behind where the column has them. A place
// coming up again moves at its members' full speed however slowly the front rank goes, so slowing the front rank
// for a member behind such a place gains the member nothing: it must not bring the whole army to a stand.
it('keeps moving while the places of its slowest units come up behind a gate', () => {
  const s = createSim(new GridMap(72, 44), ARMY);
  s.loadMap({ id: 'camp', name: 'camp', start: [12, 22], paint: m => camp((x, y) => m.setCell(x, y, 'wall'), y => [36, y], 44, [14, 5], [[42, 13], [56, 4], [56, 8], [44, 13]]) });
  s.order(62.5 * CELL, 22.5 * CELL, 1, 0);
  const { most, home } = march(s, 160);
  expect(home).toBe(true);
  // The ranks already through the gate, about a quarter of the army, wait beyond it while the slowest units file
  // through. More than a third standing at once means that the column itself stopped.
  expect(most).toBeLessThan(s.N / 3);
}, 180_000);

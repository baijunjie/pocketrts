import { afterEach, expect, it } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W } from '../src/map.js';
import { createSim, DT, HOME, RULES, type Sim } from '../src/sim.js';

// A sequence of synchronous marches can starve the worker's progress messages.
// Give Vitest an event-loop turn between scenarios, as the march lab does.
afterEach(() => new Promise<void>(resolve => setTimeout(resolve, 0)));

const gates = presetOf('gates');
const { cell: [x, y], facing: [fx, fy] } = gates.demoGoal;
const mean = (a: Float32Array): number => a.reduce((sum, v) => sum + v, 0) / a.length;

/**
 * How far the members are from their places in the original formation, in cells (root mean square).
 * Fit translation and rotation to the moving units. Return the rotation in degrees separately so that
 * repeated turns of an intact formation are visible too.
 */
function pose(s: Sim, x0: Float32Array, y0: Float32Array): { drift: number; angle: number } {
  const cx = mean(s.ux), cy = mean(s.uy), cx0 = mean(x0), cy0 = mean(y0);
  let sum = 0, dot = 0, cross = 0;
  for (let i = 0; i < s.N; i++) {
    const a = s.ux[i] - cx, b = s.uy[i] - cy, u = x0[i] - cx0, v = y0[i] - cy0;
    sum += a * a + b * b + u * u + v * v;
    dot += a * u + b * v;
    cross += b * u - a * v;
  }
  return {
    drift: Math.sqrt(Math.max(0, sum - 2 * Math.hypot(dot, cross)) / s.N) / CELL,
    angle: Math.atan2(cross, dot) * 180 / Math.PI,
  };
}

/**
 * A turn back across the route within two seconds. Count it only if both legs cover more
 * than a fifth of a cell. A long diagonal to a different opening counts as no reversal.
 */
function doublesBack(path: number[]): boolean {
  const window = Math.round(2 / (3 * DT));
  for (let i = 0; i < path.length; i++) {
    let low = path[i], high = path[i];
    for (let j = i + 1; j <= i + window && j < path.length; j++) {
      if (high - Math.max(path[i], path[j]) > 0.2 || Math.min(path[i], path[j]) - low > 0.2) return true;
      low = Math.min(low, path[j]);
      high = Math.max(high, path[j]);
    }
  }
  return false;
}

it.each(['column', 'line', 'wedge', 'loose'] as const)('keeps the %s ranks steady on the approach and moving through Several gates', shape => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(gates);
  s.setFormation(shape);
  const x0 = s.ux.slice(), y0 = s.uy.slice();
  s.order((x + 0.5) * CELL, (y + 0.5) * CELL, fx, fy);
  expect(s.march!.width).toBe(s.march!.wide);
  expect(s.march!.gather).toBe(false);
  // On a line the initial x coordinate identifies a rank. Track each rank separately: two ranks
  // can sway in opposite directions without rotating or shifting the army as a whole.
  const rows = shape === 'line' ? Array.from(new Set(x0), x => {
    const members = Array.from(x0.keys()).filter(i => x0[i] === x);
    const y = (): number => members.reduce((sum, i) => sum + s.uy[i], 0) / members.length / CELL;
    return { y, start: y(), last: y(), travel: 0 };
  }) : [];
  let angle = 0, swing = 0, slow = 0, peak = 0;
  const approach = Array.from({ length: s.N }, (): number[] => []);
  const before = s.ux.slice();
  for (let second = 1; second <= 45; second++) {
    for (let k = 0; k < Math.round(1 / DT); k++) {
      before.set(s.ux);
      s.step();
      // Sample the actual walk in the last six cells before the wall, up to the gate lip.
      if (s.tick % 3 === 0) {
        for (let j = 0; j < s.N; j++) {
          if (s.ux[j] >= 29 * CELL && s.ux[j] < 34.8 * CELL) approach[j].push(s.uy[j] / CELL);
        }
      }
      if (second <= 15 && s.tick % 6 === 0) {
        for (const row of rows) {
          const y = row.y();
          row.travel += Math.abs(y - row.last);
          row.last = y;
        }
      }
      // Allow a queue at the wall (x = 35). Check for abrupt stops four cells short of it
      // on every step after starting up, even when the front is still moving.
      if (second <= 2) continue;
      let stopped = 0;
      for (let j = 0; j < s.N; j++) {
        if (s.ux[j] < 31 * CELL && s.ux[j] - before[j] < 0.1 * CELL * DT) stopped++;
      }
      peak = Math.max(peak, stopped);
      slow += stopped * DT;
    }
    if (second <= 15) {
      const p = pose(s, x0, y0);
      expect(p.drift).toBeLessThan(1);
      expect(Math.abs(p.angle)).toBeLessThan(3);
      swing += Math.abs(p.angle - angle);
      angle = p.angle;
    }
  }
  // A sidestep to line up with a gate is fine. Count only the extra distance spent reversing it.
  for (const row of rows) expect(row.travel - Math.abs(row.last - row.start)).toBeLessThan(0.75);
  expect(approach.every(path => path.length > 1)).toBe(true);
  expect(approach.filter(doublesBack).length / s.N).toBeLessThan(0.03);
  expect(swing).toBeLessThan(6);
  expect(peak / s.N).toBeLessThan(shape === 'loose' ? 0.6 : 0.1);
  expect(slow / s.N).toBeLessThan(shape === 'loose' ? 0.4 : 0.05);
  expect(mean(s.ux)).toBeGreaterThan(37 * CELL);
}, 120_000);

it('starts a fresh simulation clock on reset without restarting it on a change of formation in motion', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(gates);
  s.order((x + 0.5) * CELL, (y + 0.5) * CELL, fx, fy);
  for (let i = 0; i < 11; i++) s.step();
  s.setFormation('loose');
  expect(s.tick).toBe(11);
  s.loadMap(gates);
  expect(s.tick).toBe(0);
  expect(s.planned).toBe(false);
});

it('changes to a wedge while straddling the wall and keeps the order until everyone is home', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(gates);
  s.order((x + 0.5) * CELL, (y + 0.5) * CELL, fx, fy);
  while (!s.ux.some(x => x > 37 * CELL) && s.tick < 90 / DT) s.step();
  expect(s.ux.some(x => x > 37 * CELL)).toBe(true);
  expect(s.ux.some(x => x < 35 * CELL)).toBe(true);
  const beforeX = s.ux.slice(), beforeY = s.uy.slice(), goal = s.goalCell;
  s.setFormation('wedge');
  expect(s.ux).toEqual(beforeX);
  expect(s.uy).toEqual(beforeY);
  expect(s.goalCell).toBe(goal);
  expect(s.inside.shape).toBe('wedge');
  expect(s.march!.rowN[0]).toBe(1);
  expect(s.march!.width).toBe(s.march!.wide);
  const g = s.march!, m = s.inside.motion;
  const front = [g.x, g.y];
  expect(g.gather).toBe(true);
  for (let k = 0; k < 60 / DT && g.gather; k++) {
    s.step();
    expect([g.x, g.y, g.v]).toEqual([...front, 0]);
    expect(m.marchOf.every(id => id === g.id)).toBe(true);
  }
  expect(g.gather).toBe(false);
  for (let i = 0; i < s.N; i++) {
    const j = g.rowStart[m.row[i]] + m.col[i];
    expect(Math.hypot(s.ux[i] - g.mX[j], s.uy[i] - g.mY[j])).toBeLessThanOrEqual(m.radius[i]);
  }
  const home = (): boolean => s.inside.motion.state.every(state => state === HOME);
  for (let k = 0; k < 180 / DT && !home(); k++) s.step();
  expect(home()).toBe(true);
}, 180_000);

it('re-forms the wedge in open country beyond the wall while the goal is still far ahead', () => {
  const s = createSim(new GridMap(W + 50, H), ARMY);
  s.loadMap(gates);
  s.setFormation('wedge');
  const x0 = s.ux.slice(), y0 = s.uy.slice();
  s.order((x + 50.5) * CELL, (y + 0.5) * CELL, fx, fy);
  while (mean(s.ux) < 70 * CELL && s.tick < 180 / DT) s.step();
  expect(mean(s.ux)).toBeGreaterThanOrEqual(70 * CELL);
  expect(Math.min(...s.ux)).toBeGreaterThan(37 * CELL);
  expect(s.marching()).toBe(true);
  expect(pose(s, x0, y0).drift).toBeLessThan(1);
}, 180_000);

it('turns onto a goal just behind a wall even with no minimum look-ahead', () => {
  const army = { ...ARMY, counts: [220], classes: [{ ...ARMY.classes[0], row: 0, radius: 4, speed: 25 }] };
  const s = createSim(new GridMap(75, 64), army, { ...RULES, lookMin: 0 });
  s.loadMap({ id: 'turn', name: 'Turn', start: [15.5, 18.5], paint: m => m.rect(35, 1, 36, 21, 'wall') });
  s.order(38.5 * CELL, 16.5 * CELL, 1, 0);
  const g = s.march!;
  // The probe used to keep circling past the goal even after the last member arrived.
  while (!g.pDone && s.tick < 60 / DT) s.step();
  expect(g.pDone).toBe(true);
  expect([g.px, g.py]).toEqual([g.destX, g.destY]);
}, 60_000);

it('closes up in the upper street without leaving the following ranks standing at its mouth', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('column');
  s.order(58.5 * CELL, 8.5 * CELL, 0, 0);
  const m = s.inside.motion;
  let fullest = 0, waiting = 0;
  for (let k = 0; k < 150 / DT && !m.state.every(v => v === HOME); k++) {
    s.step();
    let riders = 0;
    for (let i = 0; i < s.N; i++) {
      const x = s.ux[i] / CELL, y = s.uy[i] / CELL;
      if (x >= 32 && x < 39 && y < 10 && s.ucls[i] === 0) riders++;
      if (x >= 26 && x < 32 && y < 13 && Math.abs(m.vx[i]) < 0.1 * CELL) waiting += DT;
    }
    fullest = Math.max(fullest, riders);
  }
  // The seven-cell street holds at least ten rows of four riders. Measure the queue
  // in member-seconds, so one brief wait does not count as a jam.
  expect(fullest).toBeGreaterThanOrEqual(40);
  expect(waiting / s.N).toBeLessThan(0.5);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 120_000);

it.each([
  { order: 'on the first order', goal: [60.5, 4.5], changes: [] },
  { order: 'when the goal changes beyond the fork', goal: [59, 9],
    changes: [[35, 63, 20], [38, 63, 22], [42, 62, 13], [47, 63, 22]] },
])('finishes the occupied streets $order', ({ goal, changes }) => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('line');
  s.order(goal[0] * CELL, goal[1] * CELL, 0, 0);
  const m = s.inside.motion;
  const inside = (i: number) => s.ux[i] >= 28 * CELL && s.ux[i] < 43 * CELL
    && s.uy[i] >= 18 * CELL && s.uy[i] < 22 * CELL;
  const entered = new Set<number>(), through = new Set<number>();
  const farthest = new Float32Array(s.N);
  let retreat = 0, lag = 0;
  let next = 0, atChange = 0;
  for (; s.tick < 165 / DT && !m.state.every(v => v === HOME); s.step()) {
    if (next < changes.length && s.tick === Math.round(changes[next][0] / DT)) {
      const [, x, y] = changes[next++];
      s.order(x * CELL, y * CELL, 0, 0);
      expect(s.march!.gather).toBe(false);
    }
    // Track actual people up to their first exit. Re-entering later must
    // not hide a return to the entrance on the way to a new slot.
    const g = s.march;
    for (let i = 0; i < s.N; i++) {
      if (inside(i)) entered.add(i);
      if (!entered.has(i) || through.has(i)) continue;
      if (s.ux[i] < 28 * CELL) throw new Error(`Member ${i} returned to the entrance at tick ${s.tick}`);
      if (g && !changes.length) {
        // The front slows to deploy while the rear is still filing through.
        // Measure only how much of the gap to each place lies inside the street.
        const slot = g.rowStart[m.row[i]] + m.col[i];
        lag = Math.max(lag, Math.min(g.mX[slot], 43 * CELL) - s.ux[i]);
      }
      farthest[i] = Math.max(farthest[i], s.ux[i]);
      retreat = Math.max(retreat, farthest[i] - s.ux[i]);
      if (s.ux[i] >= 43 * CELL) through.add(i);
    }
    if (changes.length && s.tick === Math.round(changes[0][0] / DT)) atChange = entered.size;
  }
  if (changes.length) expect(atChange).toBeGreaterThan(50);
  else expect(lag).toBeLessThan(4 * CELL);
  expect(entered.size).toBeGreaterThan(Math.max(100, atChange));
  expect(through.size).toBe(entered.size);
  expect(retreat).toBeLessThan(CELL);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 120_000);

it('keeps one column when ordered back and forth across the upper street', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('column');
  const m = s.inside.motion;
  s.order(58.5 * CELL, 8.5 * CELL, 0, 0);
  // Turn back with the riders inside the street, however long it took to form up.
  while (s.tick < 60 / DT && !s.ux.some(x => x > 36 * CELL)) s.step();
  expect(s.ux.some(x => x > 36 * CELL)).toBe(true);
  const entry = s.tick;
  for (const [second, x, y] of [[0, 14, 18], [9, 58, 8], [20, 13, 19], [30, 56, 9]]) {
    while (s.tick < entry + second / DT) s.step();
    s.order(x * CELL, y * CELL, 0, 0);
    expect(s.columns()).toHaveLength(1);
    expect(m.marchOf.every(id => id === s.march!.id)).toBe(true);
  }
  while (s.tick < 200 / DT && !m.state.every(v => v === HOME)) s.step();
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 150_000);

it('forms up before leaving even when scattered inside the original footprint', () => {
  const s = createSim(new GridMap(W, H), { ...ARMY, counts: [24, 24], classes: ARMY.classes.slice(0, 2) });
  s.loadMap(gates);
  // Exchange the front and rear without changing the centre, footprint or neighbours.
  s.ux.reverse();
  s.uy.reverse();
  s.order(56 * CELL, 22 * CELL, 0, 0);
  const g = s.march!;
  expect(g.gather).toBe(true);
  const start = [g.x, g.y];
  while (g.gather && s.tick < 30 / DT) {
    s.step();
    expect([g.x, g.y, g.v]).toEqual([...start, 0]);
  }
  expect(g.gather).toBe(false);
  for (let k = 0; k < 30; k++) s.step();
  expect(g.x).toBeGreaterThan(start[0]);
});

it('moves a gathering place covered by a new wall without releasing the waiting column', () => {
  const map = new GridMap(W, H);
  const s = createSim(map, { ...ARMY, counts: [24, 24], classes: ARMY.classes.slice(0, 2) });
  s.loadMap(gates);
  s.ux[0] -= 8 * CELL;
  s.order(56 * CELL, 22 * CELL, 0, 0);
  s.step();
  const g = s.march!, m = s.inside.motion;
  expect(g.gather).toBe(true);
  const j = g.rowStart[m.row[0]] + m.col[0];
  map.setCell(Math.floor(g.mX[j] / CELL), Math.floor(g.mY[j] / CELL), 'wall');
  s.mapChanged();
  for (let k = 0; k < 30; k++) s.step();
  expect(s.inside.ground.standable(g.mX[j], g.mY[j])).toBe(true);
  expect(g.gather).toBe(true);
  while (s.tick < 100 / DT && !m.state.every(v => v === HOME)) s.step();
  expect(m.state.every(v => v === HOME)).toBe(true);
});

it('keeps the ranks together for a short order inside the upper street when only the centre fits', () => {
  const s = createSim(new GridMap(W, H), { ...ARMY, classes: ARMY.classes.slice(0, 1), counts: [16] });
  s.loadMap(presetOf('streets'));
  for (let i = 0; i < s.N; i++) {
    s.ux[i] = (33 + Math.floor(i / 4) * 0.7) * CELL;
    s.uy[i] = (7.5 + i % 4 * 0.65) * CELL;
  }
  const m = s.inside.motion;
  m.spotX.set(s.ux);
  m.spotY.set(s.uy);
  s.order(35 * CELL, 8.5 * CELL, 1, 0);
  expect(s.columns()).toHaveLength(1);
  expect(m.marchOf.every(id => id === s.march!.id)).toBe(true);
  while (s.tick < 60 / DT && !m.state.every(v => v === HOME)) s.step();
  expect(m.state.every(v => v === HOME)).toBe(true);
});

it('keeps one rally point through rapid orders and waits for the last member before advancing', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('corridor'));
  s.setFormation('column');
  const x0 = s.ux.slice(), y0 = s.uy.slice(), m = s.inside.motion;
  s.order(35.5 * CELL, 25.5 * CELL, 0, 0);
  const rally = () => [m.work.rallyX[s.march!.id], m.work.rallyY[s.march!.id]];
  const start = rally();
  const orders = [[2, 4, 6], [3, 24, 39], [4, 12, 10], [4.5, 35, 19], [5, 51, 32], [6, 35, 14], [7, 22, 38], [8, 38, 37]];
  let next = 0, waiting = false;
  for (; s.tick < 45 / DT && s.march!.gather; s.step()) {
    if (next < orders.length && s.tick === Math.round(orders[next][0] / DT)) {
      const [, x, y] = orders[next++];
      s.order(x * CELL, y * CELL, 0, 0);
      expect(rally()).toEqual(start);
      const g = s.march!;
      const places = Array.from(m.row, (r, i) => g.rowStart[r] + m.col[i]);
      expect(new Set(places).size).toBe(s.N);
      expect(places.every((j, i) => g.mKind[j] === m.kind[i])).toBe(true);
    }
    const g = s.march!;
    expect(g.v).toBe(0);
    expect(m.marchOf.every(id => id === g.id)).toBe(true);
    if (next === orders.length) {
      const ready = m.inRank.reduce((count, v) => count + v, 0);
      if (ready > s.N / 2 && ready < s.N) waiting = true;
    }
  }
  expect(next).toBe(orders.length);
  expect(waiting).toBe(true);
  expect(s.tick * DT).toBeLessThan(16);
  expect(Math.hypot(mean(s.ux) - mean(x0), mean(s.uy) - mean(y0))).toBeLessThan(CELL / 2);
  const g = s.march!;
  expect(g.gather).toBe(false);
  expect(g.destX).toBe(38 * CELL);
  expect(g.destY).toBe(37 * CELL);
  for (let i = 0; i < s.N; i++) {
    const j = g.rowStart[m.row[i]] + m.col[i];
    expect(Math.hypot(s.ux[i] - g.mX[j], s.uy[i] - g.mY[j])).toBeLessThanOrEqual(m.radius[i]);
  }
  for (let k = 0; k < 30; k++) s.step();
  expect(g.v).toBeGreaterThan(0);
}, 60_000);

it('keeps the standing facing on a short shift and does not restart it when clicked again', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(gates);
  s.setFormation('column');
  const x0 = s.ux.slice(), y0 = s.uy.slice(), m = s.inside.motion;
  let drift = 0;
  for (let k = 0; k < 50 / DT && !m.state.every(v => v === HOME); k++) {
    if (k < 25 / DT && k % 6 === 0) s.order(14 * CELL, 20 * CELL, 0, 0);
    if (s.march?.gather) expect(m.marchOf.every(id => id === s.march!.id)).toBe(true);
    s.step();
    drift = Math.max(drift, pose(s, x0, y0).drift);
  }
  // The last file has to step clear of the west wall.
  expect(drift).toBeLessThan(0.25);
  expect(mean(s.uy) / CELL).toBeCloseTo(20, 1);
  expect(s.tick * DT).toBeLessThan(8);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 60_000);

it.each([
  [[0, 56, 0], [6, 8, 0], [10, 56, 0]],
  [[0, 56, 1], [5, 7, 0], [7, 56, 0]],
  [[0, 56, -1]],
].map(orders => ({ orders })))('keeps a single body and restores the files after $orders', ({ orders }) => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(gates);
  s.setFormation('column');
  const m = s.inside.motion;
  let next = 0, span = Infinity;
  while (s.tick < 30 / DT && (next < orders.length || s.march?.gather)) {
    if (next < orders.length && s.tick === Math.round(orders[next][0] / DT)) {
      const [, x, facing] = orders[next++];
      s.order(x * CELL, 22 * CELL, facing, 0);
      expect(m.marchOf.every(id => id === s.march!.id)).toBe(true);
    }
    s.step();
    span = Math.min(span, Math.max(...s.uy) - Math.min(...s.uy));
  }
  expect(next).toBe(orders.length);
  expect(span).toBeGreaterThan(3 * CELL);
  expect(s.march!.gather).toBe(false);
  expect(m.marchOf.every(id => id === s.march!.id)).toBe(true);
  if (orders.length > 1) {
    const g = s.march!;
    for (let i = 0; i < s.N; i++) {
      const j = g.rowStart[m.row[i]] + m.col[i];
      expect(Math.hypot(s.ux[i] - g.mX[j], s.uy[i] - g.mY[j])).toBeLessThanOrEqual(m.radius[i]);
    }
  }
  expect(s.march!.destX).toBe(56 * CELL);
}, 60_000);

it('exchanges ends along a long passage without piling the whole column against the walls', () => {
  const counts = ARMY.counts.map(n => Math.max(1, Math.round(n / 5)));
  const s = createSim(new GridMap(84, 56), { ...ARMY, counts });
  s.loadMap({
    id: 'passage', name: 'Passage', start: [15, 27],
    paint(map) {
      map.rect(31, 1, 47, 24, 'wall');
      map.rect(31, 29, 47, 54, 'wall');
    },
  });
  s.setFormation('column');
  s.order(72 * CELL, 27 * CELL, 0, 0);
  while (s.tick < 32 / DT) s.step();
  s.order(12 * CELL, 27 * CELL, 0, 0);
  const m = s.inside.motion;
  expect(s.march!.gather).toBe(true);
  const g = s.march!, start = s.tick;
  let crossed = false, clearance = Infinity;
  while (s.tick < 65 / DT && g.gather) {
    expect(g.v).toBe(0);
    for (let i = 0; i < s.N; i++) {
      if (s.ux[i] >= 31 * CELL && s.ux[i] <= 48 * CELL) {
        clearance = Math.min(clearance, Math.min(s.uy[i] - 25 * CELL, 29 * CELL - s.uy[i]) - m.radius[i]);
      }
      for (let j = 0; !crossed && j < i; j++) {
        const dx = s.ux[i] - s.ux[j], dy = s.uy[i] - s.uy[j];
        if (dx * dx + dy * dy < ((m.radius[i] + m.radius[j]) / 2) ** 2) crossed = true;
      }
    }
    s.step();
  }
  expect(crossed).toBe(true);
  expect(clearance).toBeGreaterThanOrEqual(-0.01);
  expect((s.tick - start) * DT).toBeLessThan(17);
  expect(g.gather).toBe(false);
  for (let i = 0; i < s.N; i++) {
    const j = g.rowStart[m.row[i]] + m.col[i];
    expect(Math.hypot(s.ux[i] - g.mX[j], s.uy[i] - g.mY[j])).toBeLessThanOrEqual(m.radius[i]);
  }
  while (s.tick < 120 / DT && !m.state.every(v => v === HOME)) s.step();
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 60_000);

it('closes the gaps between ranks on the hairpin without piling up inside it', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('corridor'));
  s.setFormation('column');
  // Start in the straight on the east side of the second wall, facing north.
  const m = s.inside.motion;
  for (let i = 0; i < s.N; i++) {
    const x = s.ux[i];
    s.ux[i] = 47 * CELL + (s.uy[i] - 15 * CELL);
    s.uy[i] = 26 * CELL - (x - 14 * CELL);
  }
  m.spotX.set(s.ux);
  m.spotY.set(s.uy);
  s.order(35 * CELL, 35 * CELL, 0, 0);
  let samples = 0, sparse = 0, crowded = 0;
  for (; s.tick <= 49 / DT; s.step()) {
    if (s.tick < 20 / DT || s.tick % 15) continue;
    for (let i = 0; i < s.N; i++) {
      if (s.uy[i] > 13 * CELL || s.ux[i] < 34 * CELL || s.ux[i] > 48 * CELL) continue;
      samples++;
      let neighbours = 0, overlap = false;
      for (let j = 0; j < s.N; j++) {
        if (i === j) continue;
        const d2 = (s.ux[i] - s.ux[j]) ** 2 + (s.uy[i] - s.uy[j]) ** 2;
        const span = m.radius[i] + m.radius[j];
        if (d2 < (1.6 * span) ** 2) neighbours++;
        if (d2 < (0.5 * span) ** 2) overlap = true;
      }
      if (neighbours < 3) sparse++;
      if (overlap) crowded++;
    }
  }
  expect(samples).toBeGreaterThan(5000);
  expect(sparse / samples).toBeLessThan(0.13);
  expect(crowded / samples).toBeLessThan(0.01);
}, 60_000);

it('reforms in occupied streets and lets both files leave through their forward exits', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('line');
  s.order(54.5 * CELL, 5.5 * CELL, 0, 0);
  while (s.tick < Math.round(32.1 / DT)) s.step();
  const m = s.inside.motion, exits = new Map<number, number>(), peak = s.ux.slice();
  for (let i = 0; i < s.N; i++) {
    const x = peak[i] / CELL, y = s.uy[i] / CELL;
    if (x >= 28 && x < 43 && y >= 18 && y < 22) exits.set(i, 43);
    if (x >= 33 && x < 40 && y >= 7 && y < 10) exits.set(i, 40);
  }
  expect(new Set(exits.values()).size).toBe(2);
  expect(exits.size).toBeGreaterThan(60);
  s.setFormation('column');
  const g = s.march!, x = g.x, y = g.y;
  expect(g.gather).toBe(true);
  for (let i = 0; i < s.N; i++) {
    const j = g.rowStart[m.row[i]] + m.col[i];
    expect(s.inside.ground.lineBlocked(s.ux[i], s.uy[i], g.mX[j], g.mY[j])).toBe(false);
  }
  let retreat = 0;
  while (s.tick < 180 / DT && !m.state.every(v => v === HOME)) {
    if (g.gather) expect([g.x, g.y]).toEqual([x, y]);
    s.step();
    for (const [i, exit] of exits) {
      peak[i] = Math.max(peak[i], s.ux[i]);
      retreat = Math.max(retreat, peak[i] - s.ux[i]);
      if (s.ux[i] >= exit * CELL) exits.delete(i);
    }
  }
  expect(retreat).toBeLessThan(CELL);
  expect(exits.size).toBe(0);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('keeps the vanguard beyond the exit across two changes of shape and an onward click', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('column');
  s.order(58.5 * CELL, 18.5 * CELL, 0, 0);
  while (s.tick < 29 / DT) s.step();
  const through = Array.from(s.ux.keys()).filter(i => s.ux[i] >= 43 * CELL);
  expect(through.length).toBeGreaterThan(100);
  const m = s.inside.motion;
  let least = Infinity;
  s.setFormation('wedge');
  while (s.tick < 180 / DT && !m.state.every(v => v === HOME)) {
    if (s.tick === Math.round(31 / DT)) s.setFormation('line');
    if (s.tick === Math.round(33 / DT)) s.order(59.5 * CELL, 19.5 * CELL, 0, 0);
    s.step();
    for (const i of through) least = Math.min(least, s.ux[i]);
  }
  expect(least).toBeGreaterThan(42.5 * CELL);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('keeps a steady stride as loose ranks come back through parallel streets', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('loose');
  const home = () => s.inside.motion.state.every(v => v === HOME);
  s.order(58.5 * CELL, 20.5 * CELL, 0, 0);
  for (let k = 0; k < 180 / DT && !home(); k++) s.step();
  expect(home()).toBe(true);
  s.order(7.5 * CELL, 19.5 * CELL, 0, 0);
  // Once the riders are clear, the other ranks still have to file through
  // four streets. Compare consecutive half-second strides of the bodies,
  // not the speed of the virtual front or the wall clock of the replay.
  const stride = Math.round(0.5 / DT);
  const positions: number[] = [];
  let least = Infinity, jump = 0;
  for (let k = 0; k < 180 / DT && !home(); k++) {
    s.step();
    const g = s.march;
    if (!g || g.x < 14 * CELL || g.x > 20 * CELL) continue;
    const i = positions.length;
    positions.push(mean(s.ux) / CELL);
    if (i < 2 * stride) continue;
    const now = positions[i - stride] - positions[i];
    const before = positions[i - 2 * stride] - positions[i - stride];
    least = Math.min(least, now);
    jump = Math.max(jump, Math.abs(now - before));
  }
  expect(positions.length * DT).toBeGreaterThan(5);
  expect(least).toBeGreaterThan(0.1);
  expect(jump).toBeLessThan(0.12);
  expect(home()).toBe(true);
}, 180_000);

it('keeps the loose wing moving around the elbow even when its rank is across the wall', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('loose');
  s.order(62.5 * CELL, 19.5 * CELL, 0, 0);
  const m = s.inside.motion;
  const entered = new Map<number, number>(), turned = new Set<number>(), through = new Set<number>();
  const furthest = new Float32Array(s.N), deepest = new Float32Array(s.N);
  let corrected = false;
  for (let k = 0; k < 180 / DT && !m.state.every(v => v === HOME); k++) {
    s.step();
    for (let i = 0; i < s.N; i++) {
      const x = s.ux[i] / CELL, y = s.uy[i] / CELL;
      if (!entered.has(i) && x >= 30 && x < 33 && y >= 33 && y < 36) entered.set(i, k);
      const start = entered.get(i);
      if (start === undefined || through.has(i)) continue;
      // Count the whole turn, including any excursion back into the
      // entrance. Checking only the eventual exit misses repeated loops.
      if (!turned.has(i)) {
        furthest[i] = Math.max(furthest[i], x);
        if (x < furthest[i] - 1 || (k - start) * DT > 12) {
          throw new Error(`Member ${i} doubled back or stalled in the elbow at tick ${s.tick}`);
        }
        if (y >= 36) turned.add(i);
      }
      if (turned.has(i) && x < 33) {
        deepest[i] = Math.max(deepest[i], y);
        if (y < deepest[i] - 1) throw new Error(`Member ${i} returned to the elbow at tick ${s.tick}`);
      }
      if (turned.has(i) && x >= 43) through.add(i);
    }
    // Nudge the goal while the first files are going south, at right
    // angles to the rest of the army. The order still leads east.
    if (!corrected && turned.size >= 6) {
      s.order(63.5 * CELL, 19.5 * CELL, 0, 0);
      corrected = true;
    }
  }
  expect(corrected).toBe(true);
  expect(entered.size).toBeGreaterThan(s.N / 10);
  expect(through.size).toBe(entered.size);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('lets the lower wing take the winding street while the other files go straight', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap({ ...presetOf('streets'), start: [56, 35] });
  s.setFormation('line');
  s.order(13.5 * CELL, 35.5 * CELL, 0, 0);
  const m = s.inside.motion;
  const entered = new Set<number>(), rounded = new Set<number>(), through = new Set<number>();
  const straight = new Set<number>();
  for (let k = 0; k < 180 / DT && !m.state.every(v => v === HOME); k++) {
    s.step();
    for (let i = 0; i < s.N; i++) {
      const x = s.ux[i] / CELL, y = s.uy[i] / CELL;
      if (x >= 35 && x < 36 && y >= 27 && y < 29) straight.add(i);
      // A body straddling the lip can be nudged across the grid line
      // by a neighbour. Count entry once the whole body is inside.
      if (x >= 38 && x + m.radius[i] / CELL <= 43 && y >= 33 && y < 36) entered.add(i);
      if (!entered.has(i) || through.has(i)) continue;
      if (x >= 43) throw new Error(`Member ${i} turned back out of the winding street at tick ${s.tick}`);
      if (x < 36 && y >= 39) rounded.add(i);
      if (rounded.has(i) && x < 28) through.add(i);
    }
  }
  // Count complete crossings by the same people. A few scouts dipping
  // into the entrance, or the entire line taking the detour, both fail.
  expect(entered.size).toBeGreaterThan(s.N / 10);
  expect(through.size).toBe(entered.size);
  expect(straight.size).toBeGreaterThan(s.N / 10);
  expect(m.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it.each([
  { street: 'winding', start: [48.5, 38.5], goal: [23.5, 40.5], low: 39, high: 42 },
  { street: 'straight', start: [57, 27.5], goal: [14.5, 28.5], low: 27, high: 29 },
] as const)('takes the $street street when it is shorter for a small wedge', ({ start, goal, low, high }) => {
  const counts = ARMY.counts.map(n => Math.max(1, Math.round(n / 10)));
  const s = createSim(new GridMap(W, H), { ...ARMY, counts });
  s.loadMap({ ...presetOf('streets'), start });
  s.setFormation('wedge');
  s.order(goal[0] * CELL, goal[1] * CELL, 0, 0);
  const crossed = new Set<number>();
  while (s.tick < 180 / DT && !s.inside.motion.state.every(v => v === HOME)) {
    s.step();
    for (let i = 0; i < s.N; i++) {
      if (s.ux[i] < 35 * CELL || s.ux[i] >= 36 * CELL) continue;
      if (s.uy[i] >= low * CELL && s.uy[i] < high * CELL) crossed.add(i);
    }
  }
  expect(crossed.size).toBe(s.N);
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('takes a nearby street on a westbound order from the south instead of detouring north', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap({ ...presetOf('streets'), start: [56, 35] });
  s.setFormation('column');
  s.order(15.5 * CELL, 39.5 * CELL, 0, 0);
  const crossed = new Set<number>();
  let north = Infinity;
  while (s.tick < 220 / DT && !s.inside.motion.state.every(v => v === HOME)) {
    s.step();
    for (let i = 0; i < s.N; i++) {
      if (s.ux[i] > 35 * CELL || crossed.has(i)) continue;
      crossed.add(i);
      north = Math.min(north, s.uy[i]);
    }
  }
  expect(north).toBeGreaterThan(15 * CELL);
  expect(crossed.size).toBe(s.N);
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('looks around the next corner when a new goal arrives during assembly', () => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation('column');
  s.order(58.5 * CELL, 18.5 * CELL, 0, 0);
  while (s.tick < 350) s.step();
  s.setFormation('line');
  while (s.tick < 375) s.step();
  expect(s.march!.gather).toBe(true);
  const inside = new Set(Array.from(s.ux.keys()).filter(i => s.ux[i] >= 28 * CELL && s.ux[i] < 43 * CELL
    && s.uy[i] >= 18 * CELL && s.uy[i] < 22 * CELL));
  expect(inside.size).toBeGreaterThan(50);
  s.order(56.5 * CELL, 35.5 * CELL, 0, 0);
  let west = Infinity;
  while (s.tick < 180 / DT && !s.inside.motion.state.every(v => v === HOME)) {
    s.step();
    for (const i of inside) {
      west = Math.min(west, s.ux[i]);
      if (s.ux[i] >= 43 * CELL) inside.delete(i);
    }
  }
  expect(west).toBeGreaterThan(27.5 * CELL);
  expect(inside.size).toBe(0);
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('chooses the same street for a wall click and its nearest open goal', () => {
  function route(y: number) {
    const s = createSim(new GridMap(W, H), ARMY);
    s.loadMap({ ...presetOf('streets'), start: [56, 35] });
    s.setFormation('column');
    s.order(15.5 * CELL, y * CELL, 0, 0);
    expect(s.goalCell).toBe(42 * W + 15);
    const field = s.field!;
    if (field.pending) s.inside.ground.finish(field);
    return field.dirs;
  }
  expect(route(43.5)).toEqual(route(42.5));
});

it.each([
  { shape: 'wedge', goal: [60.5, 28.5], changes: [
    [28, 'line'], [29, 64.5, 10.5], [29.4, 64.5, 10.5], [32, 'column'], [35, 'loose'], [36.3, 61.5, 18.5],
  ] },
  { shape: 'column', goal: [54.5, 5.5], changes: [
    [29, 'line'], [32, 'wedge'], [33, 'column'], [36, 'loose'],
  ] },
] as const)('makes room for longer files at the entrance after a $shape approach', ({ shape, goal, changes }) => {
  const s = createSim(new GridMap(W, H), ARMY);
  s.loadMap(presetOf('streets'));
  s.setFormation(shape);
  s.order(goal[0] * CELL, goal[1] * CELL, 0, 0);
  while (s.tick < Math.round(changes[0][0] / DT)) s.step();
  const waiting = Array.from(s.ux.keys()).filter(i => s.ux[i] < 28 * CELL);
  expect(waiting.length).toBeGreaterThan(300);
  const centre = () => waiting.reduce((sum, i) => sum + s.ux[i], 0) / waiting.length;
  const start = centre();
  let retreat = 0, next = 0;
  while (s.tick < 55 / DT) {
    if (next < changes.length && s.tick === Math.round(changes[next][0] / DT)) {
      const change = changes[next++];
      if (change.length === 2) s.setFormation(change[1]);
      else s.order(change[1] * CELL, change[2] * CELL, 0, 0);
    }
    s.step();
    retreat = Math.max(retreat, start - centre());
  }
  expect(next).toBe(changes.length);
  expect(retreat).toBeLessThan(2 * CELL);
  expect(s.march!.gather).toBe(false);
  while (s.tick < 240 / DT && !s.inside.motion.state.every(v => v === HOME)) s.step();
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
}, 180_000);

it('lets the rear stop on its spots along a one-cell dead end', () => {
  const s = createSim(new GridMap(39, 29), { ...ARMY, counts: [4, 7, 0, 0, 5, 0, 2, 0] });
  s.loadMap({
    id: 'dead-end', name: 'Dead end', start: [6.5, 14.5],
    paint(m) {
      m.rect(16, 1, 37, 27, 'wall');
      m.rect(16, 14, 25, 14, 'plain');
    },
  });
  s.setFormation('column');
  s.order(25.5 * CELL, 14.5 * CELL, 0, 0);
  const furthest = s.ux.slice();
  for (let k = 0; k < 60 / DT && !s.inside.motion.state.every(v => v === HOME); k++) {
    s.step();
    for (let i = 0; i < s.N; i++) furthest[i] = Math.max(furthest[i], s.ux[i]);
  }
  expect(s.inside.motion.state.every(v => v === HOME)).toBe(true);
  for (let i = 0; i < s.N; i++) expect(furthest[i] - s.ux[i]).toBeLessThan(0.25 * CELL);
});

it.each(['line', 'wedge'] as const)('makes room for the next file in a narrow passage (%s)', shape => {
  const s = createSim(new GridMap(39, 29), { ...ARMY, counts: [7, 11, 0, 0, 10, 0, 4, 0] });
  s.loadMap({
    id: 'passage', name: 'Passage', start: [6.5, 14.5],
    paint(m) {
      if (shape === 'line') {
        m.rect(17, 1, 19, 27, 'wall');
        m.rect(17, 14, 19, 14, 'plain');
      } else {
        m.rect(16, 1, 16, 27, 'wall');
        m.rect(24, 1, 24, 27, 'wall');
        m.rect(16, 11, 16, 11, 'plain');
        m.rect(24, 17, 24, 17, 'plain');
      }
    },
  });
  s.setFormation(shape);
  s.order(32.5 * CELL, 14.5 * CELL, 0, 0);
  // Soft contact is fine. Measure how long the same bodies stay
  // superimposed and how many pairs are squeezed at the same time.
  const { radius, state } = s.inside.motion;
  const streak = new Uint16Array(s.N * s.N);
  let longest = 0, peak = 0;
  for (let k = 0; k < 90 / DT && !s.inside.motion.state.every(v => v === HOME); k++) {
    s.step();
    let pairs = 0;
    for (let i = 0; i < s.N; i++) for (let j = 0; j < i; j++) {
      const pair = i * s.N + j;
      if (Math.hypot(s.ux[i] - s.ux[j], s.uy[i] - s.uy[j]) < 0.55 * (radius[i] + radius[j])) {
        longest = Math.max(longest, ++streak[pair]);
        pairs++;
      } else streak[pair] = 0;
    }
    peak = Math.max(peak, pairs);
  }
  expect(state.every(v => v === HOME)).toBe(true);
  expect(longest * DT).toBeLessThan(1.6);
  expect(peak).toBeLessThanOrEqual(3);
});

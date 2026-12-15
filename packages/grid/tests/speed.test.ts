import { describe, expect, it } from 'vitest';
import { addUnit, createMotion, DEFAULT_MARCH_RULES, FlowFields, GridGround, MARCH_SLOT, marchSlot, MOVE_HOME, orderMove, stepMotion, type Motion } from '../src/index.js';
import { plain } from './helpers.js';

const CELL = 32, N = 80, DT = 1 / 30;
const mid = (c: number): number => (c + 0.5) * CELL;

/** Unit classes front to back; the slowest is in the rear. */
const CLASSES = [{ row: 0, radius: 6, speed: 90 }, { row: 1, radius: 6, speed: 60 }, { row: 2, radius: 7, speed: 30 }];

interface World {
  mo: Motion;
  ground: GridGround;
  all: number[];
  /** The fastest any unit moved in a step, as a share of its full speed as it was at that step (the faster of the ground it left and stands on). */
  top: number;
  run(steps: number, each?: () => void): void;
}

/** 12, 12 and 8 units of the classes in a block round cell (10, 40); the cells of columns `mud[0]`..`mud[1]` are walked at 0.4. */
function world(mud?: [number, number]): World {
  const grid = plain(N), ff = new FlowFields(N, N, [grid]);
  const slow = (cell: number): number => (mud && cell % N >= mud[0] && cell % N <= mud[1] ? 0.4 : 1);
  const ground = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff, speed: slow });
  const counts = [12, 12, 8], total = 32, side = 6, all: number[] = [];
  const mo = createMotion({ capacity: total, grounds: () => ground, rules: DEFAULT_MARCH_RULES });
  let k = 0;
  counts.forEach((n, c) => {
    for (let j = 0; j < n; j++, k++) all.push(addUnit(mo, { ...CLASSES[c], x: mid(10) + ((k % side) - side / 2) * 18, y: mid(40) + (((k / side) | 0) - side / 2) * 18 }));
  });
  const at = (x: number, y: number): number => slow(Math.floor(x / CELL) + Math.floor(y / CELL) * N);
  let tick = 0;
  const w: World = {
    mo, ground, all, top: 0,
    run(steps, each) {
      const px = new Float32Array(total), py = new Float32Array(total);
      for (let s = 0; s < steps; s++) {
        px.set(mo.x);
        py.set(mo.y);
        ground.tick = ++tick;
        ff.maintain(tick);
        stepMotion(mo, DT, tick);
        for (const i of all) {
          const full = mo.speed[i] * mo.speedFactor[i] * Math.max(at(px[i], py[i]), at(mo.x[i], mo.y[i])) * ground.speedScale * DT;
          w.top = Math.max(w.top, Math.hypot(mo.x[i] - px[i], mo.y[i] - py[i]) / full);
        }
        each?.();
      }
    },
  };
  return w;
}

describe('a unit\'s speed factor', () => {
  it('starts at 1, and a unit slowed while it stands walks that much slower', () => {
    const w = world();
    for (const i of w.all) expect(w.mo.speedFactor[i]).toBe(1);
    for (const i of w.all) w.mo.speedFactor[i] = 0.5;
    const G = orderMove(w.mo, w.all, { x: mid(60), y: mid(40) })!;
    expect(G.pace).toBe(15);
    w.run(600);
    expect(G.march!.v).toBeGreaterThan(14);
    expect(G.march!.v).toBeLessThan(15.5);
    expect(w.top).toBeLessThanOrEqual(1.001);
  });

  it('changed on the march, the pace follows the slowest member\'s speed as it is, smoothly both ways', () => {
    const w = world();
    const G = orderMove(w.mo, w.all, { x: mid(70), y: mid(40) })!;
    w.run(450);
    const g = G.march!;
    expect(g.v).toBeGreaterThan(29);
    // The slowest class is slowed to a half: the pace comes down to it without the front rank ever standing
    for (const i of w.all) if (w.mo.rank[i] === 2) w.mo.speedFactor[i] = 0.5;
    let last = g.v, jump = 0, least = Infinity;
    const watch = (): void => {
      jump = Math.max(jump, Math.abs(g.v - last));
      least = Math.min(least, g.v);
      last = g.v;
    };
    w.run(300, watch);
    expect(g.speed).toBe(15);
    expect(g.v).toBeGreaterThan(14);
    expect(g.v).toBeLessThan(15.5);
    expect(least).toBeGreaterThan(14);
    // Restored, and a faster class slowed below it instead: the pace is that class's now
    for (const i of w.all) w.mo.speedFactor[i] = w.mo.rank[i] === 0 ? 0.25 : 1;
    w.run(300, watch);
    expect(g.speed).toBe(22.5);
    expect(g.v).toBeGreaterThan(21.5);
    expect(g.v).toBeLessThan(23);
    for (const i of w.all) w.mo.speedFactor[i] = 1;
    w.run(300, watch);
    expect(g.v).toBeGreaterThan(29);
    expect(g.v).toBeLessThan(31);
    // No step of the front rank's speed larger than a twentieth of the pace
    expect(jump).toBeLessThan(1.5);
    expect(w.top).toBeLessThanOrEqual(1.001);
    w.run(3000);
    expect(w.all.map(i => w.mo.state[i])).toEqual(w.all.map(() => MOVE_HOME));
  });
});

describe('weather', () => {
  it('slows the whole column and lets it go again, nobody faster than its full speed in it', () => {
    const w = world();
    const G = orderMove(w.mo, w.all, { x: mid(70), y: mid(40) })!;
    w.run(450);
    const g = G.march!;
    w.ground.speedScale = 0.5;
    w.run(300);
    expect(g.v).toBeGreaterThan(14);
    expect(g.v).toBeLessThan(15.5);
    w.ground.speedScale = 1;
    w.run(300);
    expect(g.v).toBeGreaterThan(29);
    expect(w.top).toBeLessThanOrEqual(1.001);
  });
});

describe('slow ground across the way', () => {
  it('holds up only the places on it: the column queues up a spacing apart, draws out behind it and closes up again', () => {
    const w = world([30, 33]);
    const G = orderMove(w.mo, w.all, { x: mid(70), y: mid(40) })!;
    const g = G.march!;
    let drawn = 0, least = Infinity, gap = Infinity, started = false;
    w.run(4500, () => {
      if (!g.alive || g.arrived) return;
      if (g.v > 25) started = true;
      if (!started) return;
      drawn = Math.max(drawn, g.drawn);
      least = Math.min(least, g.v);
      // Places of the same rank keep a spacing from each other, on the mud and behind it
      for (let r = 0; r < g.rows; r++) {
        for (let a = g.rowStart[r]; a < g.rowStart[r + 1]; a++) {
          if (g.mNear[a] > 0) continue;
          for (let b = a + 1; b < g.rowStart[r + 1]; b++) {
            if (g.mNear[b] > 0) continue;
            gap = Math.min(gap, Math.hypot(g.mX[a] - g.mX[b], g.mY[a] - g.mY[b]) / Math.min(g.rowSp[r], g.rowD[r]));
          }
        }
      }
    });
    // Places fell behind on the mud, and the front rank slowed down for them without ever standing
    expect(drawn).toBeGreaterThan(g.rowD[0]);
    expect(least).toBeGreaterThan(2);
    expect(gap).toBeGreaterThan(0.95);
    expect(w.top).toBeLessThanOrEqual(1.001);
    // Closed up again by the end
    expect(g.drawn).toBeLessThan(g.rowD[0]);
    expect(w.all.map(i => w.mo.state[i])).toEqual(w.all.map(() => MOVE_HOME));
  });
});

describe('a member that cannot come up with its place', () => {
  it('is waited for: the front rank eases off while one of the slowest members is off its place, and goes at the pace again once it is on it', () => {
    const w = world();
    const G = orderMove(w.mo, w.all, { x: mid(70), y: mid(40) })!;
    w.run(450);
    const g = G.march!, mo = w.mo;
    expect(g.v).toBeGreaterThan(29);
    // One of the slowest class (as fast as the pace) is set down four cells behind its place
    const i = w.all.find(u => mo.rank[u] === 2)!;
    const off = (): number => {
      marchSlot(g, mo.row[i], mo.col[i]);
      return Math.hypot(MARCH_SLOT.x - mo.x[i], MARCH_SLOT.y - mo.y[i]);
    };
    expect(off()).toBeLessThan(mo.radius[i]);
    mo.x[i] -= 4 * CELL;
    let least = Infinity, last = g.v, jump = 0, back = -1, step = 0;
    w.run(600, () => {
      step++;
      least = Math.min(least, g.v);
      jump = Math.max(jump, Math.abs(g.v - last));
      last = g.v;
      if (back < 0 && off() < mo.radius[i]) back = step;
    });
    // The front rank slowed down, smoothly, to no less than half the pace, and the member is back on its place
    expect(least).toBeLessThan(20);
    expect(least).toBeGreaterThan(14);
    expect(jump).toBeLessThan(1);
    expect(back).toBeGreaterThan(0);
    expect(back * DT).toBeLessThan(15);
    expect(off()).toBeLessThan(mo.radius[i]);
    expect(g.v).toBeGreaterThan(29);
    expect(w.top).toBeLessThanOrEqual(1.001);
  });

  it('is not waited for when it is fast enough to come up with its place by itself', () => {
    const w = world();
    const G = orderMove(w.mo, w.all, { x: mid(70), y: mid(40) })!;
    w.run(450);
    const g = G.march!, mo = w.mo, i = w.all.find(u => mo.rank[u] === 0)!;
    mo.x[i] -= 4 * CELL;
    let least = Infinity;
    w.run(300, () => (least = Math.min(least, g.v)));
    expect(least).toBeGreaterThan(29);
    marchSlot(g, mo.row[i], mo.col[i]);
    expect(Math.hypot(MARCH_SLOT.x - mo.x[i], MARCH_SLOT.y - mo.y[i])).toBeLessThan(mo.radius[i]);
  });
});

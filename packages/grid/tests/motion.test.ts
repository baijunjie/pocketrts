import { describe, expect, it } from 'vitest';
import {
  addUnit, createMotion, DEFAULT_MARCH_RULES, DEFAULT_MOTION_RULES, FlowFields, GridGround, haltUnits, MARCH_SLOT, marchSlot, motionRules, MOVE_HOME, MOVE_IDLE,
  MOVE_MARCH, MOVE_WALK, orderMove, removeUnit, stepMotion, walkToSpots, type Motion, type MotionContacts, type MotionRules,
} from '../src/index.js';
import { walkSpeed } from '../src/motionWalk.js';
import { plain, type TestGrid } from './helpers.js';

const CELL = 32, N = 60, DT = 1 / 30;
const mid = (c: number): number => (c + 0.5) * CELL;

/** Unit classes front to back: fast, medium, and one half as fast as the medium at the rear. */
const CLASSES = [{ row: 0, radius: 6, speed: 90 }, { row: 1, radius: 6, speed: 60 }, { row: 2, radius: 7, speed: 30 }];

interface World {
  mo: Motion;
  ground: GridGround;
  grid: TestGrid;
  all: number[];
  tick: number;
  /** The fastest any unit moved in a step, as a share of its full speed. */
  top: number;
  run(steps: number, each?: () => void): void;
}

/** `counts[k]` units of class k standing in a block round cell (cx, cy), four world units more than their bodies apart. */
function world(counts: number[], cx: number, cy: number, blocked: number[][] = [], contacts?: MotionContacts, moves?: MotionRules): World {
  const grid = plain(N, blocked), ff = new FlowFields(N, N, [grid]);
  const ground = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
  const total = counts.reduce((a, b) => a + b, 0);
  const mo = createMotion({ capacity: total, grounds: () => ground, rules: DEFAULT_MARCH_RULES, moves, contacts });
  const side = Math.ceil(Math.sqrt(total)), all: number[] = [];
  let k = 0;
  counts.forEach((n, c) => {
    for (let j = 0; j < n; j++, k++) {
      all.push(addUnit(mo, { ...CLASSES[c], x: mid(cx) + ((k % side) - side / 2) * 18, y: mid(cy) + (((k / side) | 0) - side / 2) * 18 }));
    }
  });
  const w: World = {
    mo, ground, grid, all, tick: 0, top: 0,
    run(steps, each) {
      const px = new Float32Array(total), py = new Float32Array(total);
      for (let s = 0; s < steps; s++) {
        px.set(mo.x);
        py.set(mo.y);
        w.tick++;
        ground.tick = w.tick;
        ff.maintain(w.tick);
        stepMotion(mo, DT, w.tick);
        for (const i of all) w.top = Math.max(w.top, Math.hypot(mo.x[i] - px[i], mo.y[i] - py[i]) / (mo.speed[i] * DT));
        each?.();
      }
    },
  };
  return w;
}

const states = (w: World): number[] => w.all.map(i => w.mo.state[i]);
const offSpot = (w: World, i: number): number => Math.hypot(w.mo.x[i] - w.mo.spotX[i], w.mo.y[i] - w.mo.spotY[i]);

describe('motionRules', () => {
  it('scales the distances and leaves the rest', () => {
    const r = motionRules(0.5, { accel: 6 });
    expect([r.scale, r.detach, r.near, r.accel, r.ease, r.giveUp, r.push]).toEqual([0.5, 128, 128, 6, 0.3, 5, 0.5]);
    expect(motionRules(1)).toEqual({ ...DEFAULT_MOTION_RULES });
  });
});

describe('an order far away', () => {
  it('marches as a column at the slowest unit\'s full speed, nobody ever faster than its own, and everybody ends on its spot', () => {
    const w = world([12, 12, 8], 10, 30);
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30) })!;
    expect(G.pace).toBe(30);
    expect(G.march!.speed).toBe(30);
    expect(states(w)).toEqual(w.all.map(() => MOVE_MARCH));
    // On its way the slowest rank's places move at the pace: the front rank goes as fast as lets them
    w.run(600);
    const g = G.march!;
    expect(g.v).toBeGreaterThan(29);
    expect(g.v).toBeLessThan(31);
    w.run(1500);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
    for (const i of w.all) expect(offSpot(w, i)).toBe(0);
    expect(w.top).toBeLessThanOrEqual(1.001);
    // The classes stand front to back, facing the way they came
    const meanX = (c: number): number => w.all.filter(i => w.mo.rank[i] === c).reduce((a, i) => a + w.mo.x[i], 0) / w.all.filter(i => w.mo.rank[i] === c).length;
    expect(meanX(0)).toBeGreaterThan(meanX(1));
    expect(meanX(1)).toBeGreaterThan(meanX(2));
  });

  it('faces the way it arrives where no facing is given: along the last stretch of its route, not along the line through the walls', () => {
    // A wall across the way, the nearer way round it far to the south, the goal straight east behind the wall: the
    // route comes up along the wall's far side, so the group arrives heading north
    const wall = Array.from({ length: 45 }, (_, k) => [30, 10 + k]);
    const w = world([12, 12, 8], 10, 40, wall);
    const G = orderMove(w.mo, w.all, { x: mid(34), y: mid(40) })!;
    expect(G.fy).toBeLessThan(-0.8);
    expect(Math.abs(G.fx)).toBeLessThan(0.6);
    // In plain sight of the goal it is the straight line; a facing that is given is kept
    const open = world([12, 12, 8], 10, 40);
    const O = orderMove(open.mo, open.all, { x: mid(34), y: mid(46) })!;
    // (from the middle of the units, a little off the cell they were put round)
    expect(O.fx).toBeCloseTo(24 / Math.hypot(24, 6), 1);
    expect(O.fy).toBeCloseTo(6 / Math.hypot(24, 6), 1);
    const given = world([12, 12, 8], 10, 40, wall);
    const F = orderMove(given.mo, given.all, { x: mid(34), y: mid(40), fx: 1, fy: 0 })!;
    expect([F.fx, F.fy]).toEqual([1, 0]);
  });

  it('gives the same result every time', () => {
    const once = (): number[] => {
      const w = world([12, 12, 8], 10, 30, [[30, 29], [30, 30], [30, 31]]);
      orderMove(w.mo, w.all, { x: mid(50), y: mid(30) });
      w.run(900);
      return [...w.mo.x.slice(0, w.mo.n), ...w.mo.y.slice(0, w.mo.n)];
    };
    expect(once()).toEqual(once());
  });

  it('returns null where nobody can stand near the goal, and takes the nearest free cell otherwise', () => {
    const wall: number[][] = [];
    for (let x = 20; x < 50; x++) for (let y = 5; y < 35; y++) wall.push([x, y]);
    const w = world([4, 0, 0], 8, 45, wall);
    expect(orderMove(w.mo, w.all, { x: mid(35), y: mid(20) })).toBeNull();
    const G = orderMove(w.mo, w.all, { x: mid(22), y: mid(36) - CELL })!;
    expect(w.ground.blocked(G.destCell)).toBe(false);
  });
});

describe('an order within the ground the group stands on', () => {
  it('has every unit walk straight to its spot, with no column', () => {
    const w = world([12, 12, 8], 30, 30);
    const G = orderMove(w.mo, w.all, { x: mid(30) + 20, y: mid(30), fx: 0, fy: 1 })!;
    expect(G.march).toBeNull();
    expect(states(w)).toEqual(w.all.map(() => MOVE_WALK));
    w.run(600);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
    expect(w.top).toBeLessThanOrEqual(1.001);
  });
});

describe('friendly units', () => {
  it('walk through each other without being held up, and settle apart where they stand', () => {
    // Steps until everybody is on its spot: one unit walking four cells, then two walking the same line head on
    const steps = (both: boolean): number => {
      const w = world([both ? 2 : 1, 0, 0], 20, 30);
      w.all.forEach((i, k) => {
        w.mo.x[i] = mid(k ? 24 : 20);
        w.mo.spotX[i] = mid(k ? 20 : 24);
        w.mo.y[i] = w.mo.spotY[i] = mid(30);
      });
      walkToSpots(w.mo, w.all);
      let n = 0;
      while (n < 600 && states(w).some(st => st !== MOVE_HOME)) {
        w.run(1);
        n++;
      }
      return n;
    };
    const alone = steps(false);
    expect(alone).toBeLessThan(120);
    expect(steps(true)).toBeLessThanOrEqual(alone + 3);
    // Two idle units on the same point move apart until their bodies clear, and no further
    const v = world([2, 0, 0], 20, 30);
    v.mo.x[1] = v.mo.x[0];
    v.mo.y[1] = v.mo.y[0];
    v.run(120);
    const d = Math.hypot(v.mo.x[0] - v.mo.x[1], v.mo.y[0] - v.mo.y[1]);
    expect(d).toBeGreaterThan(11.5);
    expect(d).toBeLessThan(15);
    expect(v.top).toBeLessThanOrEqual(1.001);
  });

  it('a unit on its spot gives way to nobody', () => {
    const w = world([2, 0, 0], 20, 30);
    const [a, b] = w.all;
    orderMove(w.mo, [a], { x: w.mo.x[a], y: w.mo.y[a] + 1 });
    w.run(30);
    expect(w.mo.state[a]).toBe(MOVE_HOME);
    const x = w.mo.x[a], y = w.mo.y[a];
    w.mo.x[b] = x + 3;
    w.mo.y[b] = y;
    w.run(120);
    expect([w.mo.x[a], w.mo.y[a]]).toEqual([x, y]);
    expect(Math.hypot(w.mo.x[b] - x, w.mo.y[b] - y)).toBeGreaterThan(11.5);
  });

  it('the game decides who gives way and who may not be walked through', () => {
    // Nobody gives way: two units on one point stay there
    const still = world([2, 0, 0], 20, 30, [], { yield: () => 0 });
    still.mo.x[1] = still.mo.x[0] + 2;
    still.mo.y[1] = still.mo.y[0];
    still.run(60);
    expect(still.mo.x[1] - still.mo.x[0]).toBeCloseTo(2, 3);
    // Solid to each other: a unit walking at another that stands on its spot is held off it
    const solid = world([2, 0, 0], 20, 30, [], { solid: () => true });
    const [a, b] = solid.all;
    orderMove(solid.mo, [a], { x: solid.mo.x[a], y: solid.mo.y[a] + 1 });
    solid.run(30);
    solid.mo.x[b] = solid.mo.x[a] - 60;
    solid.mo.y[b] = solid.mo.y[a];
    solid.mo.spotX[b] = solid.mo.x[a] + 60;
    solid.mo.spotY[b] = solid.mo.y[a];
    walkToSpots(solid.mo, [b]);
    let nearest = Infinity;
    solid.run(60, () => {
      nearest = Math.min(nearest, Math.hypot(solid.mo.x[b] - solid.mo.x[a], solid.mo.y[b] - solid.mo.y[a]));
    });
    expect(nearest).toBeGreaterThan(8);
  });
});

describe('a column ordered behind it', () => {
  it('turns round: its front rank leads on at once and never stands, and the others fall in behind it in their order', () => {
    const w = world([12, 12, 8], 30, 30);
    const G = orderMove(w.mo, w.all, { x: mid(55), y: mid(30) })!;
    w.run(240);
    const g = G.march!, front = g.x;
    const cols = w.all.map(i => w.mo.col[i]);
    expect(orderMove(w.mo, w.all, { x: mid(4), y: mid(30) })).toBe(G);
    expect(G.march).toBe(g);
    expect(g.hx).toBeLessThan(-0.99);
    // The front rank is faster than the slowest: its place is put ahead of it, towards the goal, for it to come up with
    expect(g.x).toBeLessThan(front - 1);
    expect(front - g.x).toBeLessThan(2 * g.depth);
    // Each unit keeps its rank and the side it marches on
    expect(w.all.map(i => g.rowN[w.mo.row[i]] - 1 - w.mo.col[i])).toEqual(cols);
    let slowest = Infinity, fastest = 0;
    w.run(600, () => {
      slowest = Math.min(slowest, g.v);
      fastest = Math.max(fastest, g.v);
    });
    expect(slowest).toBeGreaterThan(10);
    // The places keep to the march pace while the units fall in
    expect(fastest).toBeLessThanOrEqual(g.speed * 1.0001);
    w.run(1800);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
    const meanX = (c: number): number => w.all.filter(i => w.mo.rank[i] === c).reduce((a, i) => a + w.mo.x[i], 0) / w.all.filter(i => w.mo.rank[i] === c).length;
    expect(meanX(0)).toBeLessThan(meanX(1));
    expect(meanX(1)).toBeLessThan(meanX(2));
    expect(w.top).toBeLessThanOrEqual(1.001);
  });
});

describe('a unit on its own', () => {
  it('gives up on a spot it cannot reach and stays where it is until it is ordered again', () => {
    const w = world([1, 0, 0], 20, 30);
    const [a] = w.all;
    // A spot inside a walled cell
    for (const [x, y] of [[39, 29], [40, 29], [41, 29], [39, 30], [41, 30], [39, 31], [40, 31], [41, 31]]) w.grid.setBlocked(x, y, true);
    w.mo.spotX[a] = mid(40);
    w.mo.spotY[a] = mid(30);
    walkToSpots(w.mo, w.all);
    w.run(30 * 20);
    expect(w.mo.state[a]).toBe(MOVE_IDLE);
    expect([w.mo.spotX[a], w.mo.spotY[a]]).toEqual([w.mo.x[a], w.mo.y[a]]);
    expect(orderMove(w.mo, w.all, { x: mid(20), y: mid(30) })).not.toBeNull();
    w.run(30 * 20);
    expect(w.mo.state[a]).toBe(MOVE_HOME);
  });

  it('walks round an obstacle between it and its spot', () => {
    const wall: number[][] = [];
    for (let y = 22; y <= 38; y++) wall.push([30, y]);
    const w = world([1, 0, 0], 26, 30, wall);
    const [a] = w.all;
    w.mo.spotX[a] = mid(34);
    w.mo.spotY[a] = mid(30);
    walkToSpots(w.mo, w.all);
    w.run(30 * 12);
    expect(w.mo.state[a]).toBe(MOVE_HOME);
  });

  it('keeps its whole body out of the obstacles it passes, rolling round their corners', () => {
    // Single rocks on and beside the straight line to the spot, and a wall the unit comes along
    const rocks = [[14, 30], [17, 29], [17, 31], [20, 30], [23, 29], [23, 30]];
    for (let x = 26; x < 34; x++) rocks.push([x, 31]);
    const w = world([1, 0, 0], 10, 30, rocks);
    const i = w.all[0], r = w.mo.radius[i];
    /** How far the unit's body reaches into the nearest blocked cell. */
    const inRock = (): number => {
      let deep = 0;
      for (const [cx, cy] of rocks) {
        const nx = Math.max(cx * CELL, Math.min(w.mo.x[i], (cx + 1) * CELL)), ny = Math.max(cy * CELL, Math.min(w.mo.y[i], (cy + 1) * CELL));
        deep = Math.max(deep, r - Math.hypot(nx - w.mo.x[i], ny - w.mo.y[i]));
      }
      return deep;
    };
    w.mo.spotX[i] = mid(40);
    w.mo.spotY[i] = mid(30);
    walkToSpots(w.mo, [i]);
    let deepest = 0, turns = 0, lx = 0, ly = 0, px = w.mo.x[i], py = w.mo.y[i];
    w.run(900, () => {
      deepest = Math.max(deepest, inRock());
      const dx = w.mo.x[i] - px, dy = w.mo.y[i] - py;
      if (dx * lx + dy * ly < 0 && Math.hypot(dx, dy) > 0.15 && Math.hypot(lx, ly) > 0.15) turns++;
      lx = dx;
      ly = dy;
      px = w.mo.x[i];
      py = w.mo.y[i];
    });
    expect(deepest).toBeLessThan(0.01);
    expect(offSpot(w, i)).toBeLessThan(1);
    // (it goes round each rock in one sweep, not stepping to and fro at its face)
    expect(turns).toBeLessThanOrEqual(2);
    expect(w.top).toBeLessThanOrEqual(1.001);
  });

  it('reaches a spot the game chose right beside a wall, and a unit an obstacle was put beside walks out of it', () => {
    const wall = [[20, 29], [20, 30], [20, 31]];
    const w = world([1, 0, 0], 16, 30, wall);
    const i = w.all[0], r = w.mo.radius[i];
    // The spot's middle is on free ground, the body on it three world units into the wall
    w.mo.spotX[i] = 20 * CELL - r + 3;
    w.mo.spotY[i] = mid(30);
    walkToSpots(w.mo, [i]);
    w.run(300);
    expect(offSpot(w, i)).toBeLessThan(1);
    // Ordered away again it leaves the wall and never goes deeper into it on the way
    let deep = 3.01;
    w.mo.spotX[i] = mid(16);
    walkToSpots(w.mo, [i]);
    w.run(200, () => {
      const now = Math.max(0, r - (20 * CELL - w.mo.x[i]));
      expect(now).toBeLessThanOrEqual(deep + 1e-3);
      deep = Math.min(deep, Math.max(now, 0));
    });
    expect(offSpot(w, i)).toBeLessThan(1);
  });

  it('walks the long way round to a spot behind a wall without giving up, though it goes away from the spot first', () => {
    // A pocket open to the west: a wall from (20, 24) to (20, 36) with arms west from both ends. The unit stands in
    // it, its spot right behind the wall: the way there leads out of the pocket and round an arm, over twenty cells
    const wall: number[][] = [];
    for (let y = 24; y <= 36; y++) wall.push([20, y]);
    for (let x = 15; x < 20; x++) wall.push([x, 24], [x, 36]);
    const w = world([0, 0, 1], 18, 30, wall);
    const i = w.all[0];
    w.mo.spotX[i] = mid(22);
    w.mo.spotY[i] = mid(30);
    walkToSpots(w.mo, [i]);
    // For well over `giveUp` seconds it comes no nearer its spot in a straight line, and keeps walking
    let west = Infinity;
    w.run(10 * 30, () => {
      west = Math.min(west, w.mo.x[i]);
    });
    expect(w.mo.state[i]).toBe(MOVE_WALK);
    expect(west).toBeLessThan(15 * CELL);
    w.run(50 * 30);
    expect(w.mo.state[i]).toBe(MOVE_HOME);
    expect(offSpot(w, i)).toBeLessThan(1);
  });

  it('halted or removed, leaves its group, and a group with nobody left ends', () => {
    const w = world([6, 0, 0], 10, 30);
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30) })!;
    w.run(60);
    haltUnits(w.mo, w.all.slice(0, 3));
    expect(w.all.slice(0, 3).map(i => [w.mo.state[i], w.mo.group[i], w.mo.marchOf[i]])).toEqual(Array(3).fill([MOVE_IDLE, -1, -1]));
    expect(G.units.length).toBe(3);
    for (const i of w.all.slice(3)) removeUnit(w.mo, i);
    expect(G.alive).toBe(false);
    w.run(16);
    expect(w.mo.marches[0].alive).toBe(false);
  });
});

/** Stand the units of `w` at the given cells, at rest (the game may set a unit down elsewhere between steps). */
function standAt(w: World, cells: number[][]): void {
  cells.forEach(([cx, cy], k) => {
    w.mo.x[w.all[k]] = mid(cx);
    w.mo.y[w.all[k]] = mid(cy);
  });
}

/** Two blocks of units 30 cells apart, each with units of every class, and one unit far from both. */
function apart(): World {
  const w = world([4, 4, 5], 10, 10);
  // Every second unit moves 30 cells south with its neighbours: two bodies of six, each a block; the last unit goes
  // off to the north-east on its own
  for (let k = 1; k < 12; k += 2) w.mo.y[w.all[k]] += 30 * CELL;
  w.mo.x[w.all[12]] = mid(40);
  w.mo.y[w.all[12]] = mid(4);
  return w;
}

describe('units ordered together that stand apart', () => {
  it('march as one column per body of units, a unit near nobody walks alone, and all form the one formation at the goal', () => {
    const w = apart();
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(25) })!;
    expect(G.columns.length).toBe(2);
    expect(G.columns.map(g => g.gather)).toEqual([false, false]);
    for (let k = 0; k < 12; k++) expect(w.mo.marchOf[w.all[k]]).toBe(G.columns[k % 2].id);
    expect([w.mo.marchOf[w.all[12]], w.mo.state[w.all[12]]]).toEqual([-1, MOVE_WALK]);
    // Each column marches to its own part of the formation: the two parts lie apart at the goal
    expect(Math.hypot(G.columns[0].destX - G.columns[1].destX, G.columns[0].destY - G.columns[1].destY)).toBeGreaterThan(8);
    // Each at its own slowest unit's full speed
    expect(G.columns.map(g => g.speed)).toEqual([30, 30]);
    w.run(2400);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
    // (a column that has ended is the group's no longer)
    expect(G.columns).toEqual([]);
    w.all.forEach((i, k) => expect([w.mo.x[i], w.mo.y[i]]).toEqual([G.rawX[k], G.rawY[k]]));
    expect(w.top).toBeLessThanOrEqual(1.001);
    // The one formation: the rank classes front to back along the facing, whichever body a unit came with
    const along = (i: number): number => w.mo.x[i] * G.fx + w.mo.y[i] * G.fy;
    const rear = (c: number): number => Math.min(...w.all.filter(i => w.mo.rank[i] === c).map(along));
    const front = (c: number): number => Math.max(...w.all.filter(i => w.mo.rank[i] === c).map(along));
    expect(rear(0)).toBeGreaterThan(front(1));
    expect(rear(1)).toBeGreaterThan(front(2));
  });

  it('gives the same result every time', () => {
    const run = (): number[] => {
      const w = apart();
      orderMove(w.mo, w.all, { x: mid(50), y: mid(25) });
      w.run(600);
      return [...w.mo.x.slice(0, 13), ...w.mo.y.slice(0, 13)];
    };
    expect(run()).toEqual(run());
  });

  it('a body near enough to the goal walks straight to its spots while the far one marches', () => {
    const w = apart();
    // The goal within the ground the northern body stands on: its middle
    const north = w.all.filter((_, k) => k < 12 && k % 2 === 0);
    const G = orderMove(w.mo, w.all, { x: north.reduce((a, i) => a + w.mo.x[i], 0) / 6, y: north.reduce((a, i) => a + w.mo.y[i], 0) / 6, fx: 1, fy: 0 })!;
    expect(G.columns.length).toBe(1);
    for (let k = 0; k < 12; k += 2) expect(w.mo.marchOf[w.all[k]]).toBe(-1);
    for (let k = 1; k < 12; k += 2) expect(w.mo.marchOf[w.all[k]]).toBe(G.columns[0].id);
  });
});

describe('a body of units that stand scattered', () => {
  /** Strung out along the way to the goal in the east: the slow units in the west, the fast ones furthest ahead. */
  function strung(): World {
    const w = world([4, 4, 4], 10, 30);
    standAt(w, [[30, 29], [32, 31], [34, 29], [36, 31], [18, 29], [20, 31], [22, 29], [24, 31], [6, 29], [8, 31], [10, 29], [12, 31]]);
    return w;
  }

  it('gathers first: the column stands where everybody can be on its place soonest, the fast units coming back to the slow ones', () => {
    const w = strung(), { mo } = w;
    const x0 = Array.from(mo.x.slice(0, 12));
    const G = orderMove(mo, w.all, { x: mid(55), y: mid(30) })!, g = G.march!;
    expect(G.columns.length).toBe(1);
    expect(g.gather).toBe(true);
    const fx = g.x, fy = g.y;
    let steps = 0;
    for (; g.gather && steps < 1800; steps++) {
      w.run(1);
      if (g.gather) expect([g.x, g.y, g.v]).toEqual([fx, fy, 0]);
    }
    expect(g.gather).toBe(false);
    // Formed: everybody is on its place as the column sets off
    for (const i of w.all) {
      marchSlot(g, mo.row[i], mo.col[i]);
      expect(Math.hypot(MARCH_SLOT.x - mo.x[i], MARCH_SLOT.y - mo.y[i])).toBeLessThanOrEqual(mo.radius[i] + 1);
    }
    // The fast units came back, the slow ones went forward, and the slow ones had the shorter walk
    const moved = w.all.map((i, k) => mo.x[i] - x0[k]);
    for (let k = 0; k < 4; k++) expect(moved[k]).toBeLessThan(-2 * CELL);
    for (let k = 8; k < 12; k++) expect(moved[k]).toBeGreaterThan(0);
    expect(Math.max(...moved.slice(8).map(Math.abs))).toBeLessThan(Math.min(...moved.slice(0, 4).map(Math.abs)));
    // As soon as the slowest could be there: about the time its longest walk takes
    expect(steps * DT).toBeLessThan(Math.max(...moved.slice(8).map(Math.abs)) / 30 + 3);
    // Then it marches as one column at the pace, and never stops before it arrives
    let low = Infinity, going = false;
    w.run(1500, () => {
      if (g.v > 0.9 * g.speed) going = true;
      if (going && g.alive && !g.pDone && g.v < low) low = g.v;
    });
    expect(going).toBe(true);
    expect(low).toBeGreaterThan(0.5 * g.speed);
    w.run(600);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
    expect(w.top).toBeLessThanOrEqual(1.001);
  });

  it('ordered again while it gathers, gathers afresh', () => {
    const w = strung();
    const G = orderMove(w.mo, w.all, { x: mid(55), y: mid(30) })!;
    w.run(30);
    expect(orderMove(w.mo, w.all, { x: mid(55), y: mid(20) })).toBe(G);
    expect(G.columns.length).toBe(1);
    expect(G.march!.gather).toBe(true);
    expect(G.march!.destY).toBe(mid(20));
    w.run(3000);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
  });
});

describe('units on their own way through a narrow place', () => {
  /** A wall across the map with a passage one cell wide through it, along row 30 from column 26 to 40. */
  const WALL: number[][] = [];
  for (let y = 0; y < N; y++) if (y !== 30) for (let x = 26; x <= 40; x++) WALL.push([x, y]);

  /** The step at which unit i comes to stand on its spot, running the world for up to `steps` (Infinity: it never does). */
  function homeAt(w: World, i: number, steps: number): number {
    let at = Infinity;
    w.run(steps, () => {
      if (at === Infinity && w.mo.state[i] === MOVE_HOME) at = w.tick;
    });
    return at;
  }

  /** A fast unit sets out through the passage for a spot behind it, with a unit of `speed` just ahead of it on the same way (none: alone): the step it arrives at. */
  function behind(speed?: number): { w: World; at: number } {
    const w = world(speed === undefined ? [1, 0, 0] : [2, 0, 0], 24, 30, WALL);
    const fast = w.all[w.all.length - 1];
    if (speed !== undefined) {
      const ahead = w.all[0];
      w.mo.speed[ahead] = speed;
      w.mo.x[ahead] = mid(27);
      w.mo.y[ahead] = mid(30);
      w.mo.spotX[ahead] = mid(44);
      w.mo.spotY[ahead] = mid(30);
    }
    w.mo.x[fast] = mid(23);
    w.mo.y[fast] = mid(30);
    w.mo.spotX[fast] = mid(46);
    w.mo.spotY[fast] = mid(30);
    walkToSpots(w.mo, w.all);
    return { w, at: homeAt(w, fast, 30 * 40) };
  }

  it('a fast unit walks through a slow one ahead of it and is not held up', () => {
    const alone = behind().at, { w, at } = behind(30);
    expect(alone).toBeLessThan(30 * 12);
    expect(at).toBeLessThanOrEqual(alone + 3);
    expect(w.top).toBeLessThanOrEqual(1.0001);
    w.run(30 * 30);
    expect(states(w)).toEqual([MOVE_HOME, MOVE_HOME]);
  });

  it('a unit that as good as stands in the passage holds nobody up', () => {
    expect(behind(0.5).at).toBeLessThanOrEqual(behind().at + 3);
  });

  it('two streams walking against each other through the passage pass through each other', () => {
    const w = world([12, 0, 0], 24, 30, WALL), n = w.all.length;
    // Half of them start west of the wall with spots east of it, the other half the other way round, in two files
    // of three rows each, so that the streams meet inside the passage
    w.all.forEach((i, k) => {
      const east = k % 2 === 1, j = k >> 1, col = (j / 2) | 0, file = (j % 2) - 0.5;
      w.mo.x[i] = mid(east ? 42 + col : 24 - col);
      w.mo.y[i] = w.mo.spotY[i] = mid(30) + file * 14;
      w.mo.spotX[i] = mid(east ? 20 - col : 46 + col);
    });
    walkToSpots(w.mo, w.all);
    // The longest way is 26 cells: 9.3 s at the units' full speed. Everybody is on its spot soon after that
    let last = 0;
    w.run(30 * 14, () => {
      if (states(w).some(s => s !== MOVE_HOME)) last = w.tick;
    });
    expect(states(w)).toEqual(new Array(n).fill(MOVE_HOME));
    expect(last).toBeLessThan(30 * 12);
    expect(w.top).toBeLessThanOrEqual(1.0001);
  });
});

describe('a column at a wall with several gates', () => {
  /**
   * 240 units ordered through a wall two cells thick with gates two cells wide at the given rows, the middle one on
   * their way: how many went through each gate, the steps until everybody stands, and the world.
   */
  function through(gates: number[]): { w: World; used: number[]; steps: number } {
    const wall: number[][] = [];
    for (let y = 1; y < N - 1; y++) if (!gates.some(g => y === g || y === g + 1)) wall.push([28, y], [29, y]);
    const w = world([0, 240, 0], 12, 30, wall);
    orderMove(w.mo, w.all, { x: mid(48), y: mid(30) + CELL / 2 });
    const used = gates.map(() => 0), seen = new Set<number>();
    let steps = 0;
    for (; steps < 30 * 240 && states(w).some(s => s !== MOVE_HOME); steps += 30) {
      w.run(30, () => {
        for (const i of w.all) {
          if (seen.has(i) || w.mo.x[i] < 28 * CELL || w.mo.x[i] > 30 * CELL) continue;
          seen.add(i);
          const row = Math.floor(w.mo.y[i] / CELL);
          used[gates.findIndex(g => row === g || row === g + 1)]++;
        }
      });
    }
    return { w, used, steps };
  }

  it('shares itself out over the gates within its width, each part a block of its own, and is through sooner than by one gate', () => {
    // One cell of wall between the gates, and six: both less than the column is wide (7.5 cells). Every gate takes
    // the share of the column its width is of the three
    const one = through([30]);
    expect(one.used).toEqual([240]);
    for (const gates of [[27, 30, 33], [22, 30, 38]]) {
      const near = through(gates);
      expect(near.used.reduce((a, b) => a + b, 0)).toBe(240);
      for (const n of near.used) expect(n).toBeGreaterThanOrEqual(60);
      for (const n of near.used) expect(n).toBeLessThanOrEqual(100);
      // One column all the way, nobody over its own full speed, everybody on its spot
      expect(near.w.mo.groups[0].columns.length).toBeLessThanOrEqual(1);
      expect(near.w.top).toBeLessThanOrEqual(1.001);
      expect(states(near.w)).toEqual(near.w.all.map(() => MOVE_HOME));
      expect(near.steps).toBeLessThan(0.9 * one.steps);
    }
  });

  it('two gates take half the column each, whichever the route runs through', () => {
    for (const gates of [[26, 30], [30, 36]]) {
      const two = through(gates);
      expect(two.used).toEqual([120, 120]);
      expect(two.w.top).toBeLessThanOrEqual(1.001);
      expect(states(two.w)).toEqual(two.w.all.map(() => MOVE_HOME));
    }
  });

  it('uses one gate where the others are further away than its width', () => {
    // Eight cells of wall between the gates: wider than the column, it bounds its way
    const far = through([20, 30, 40]);
    expect(far.used).toEqual([0, 240, 0]);
    expect(states(far.w)).toEqual(far.w.all.map(() => MOVE_HOME));
  });
});

describe('a column on its way ordered into another formation', () => {
  it('keeps going at the pace it has: it neither stands to gather nor sets off from rest', () => {
    const w = world([12, 12, 8], 10, 30);
    orderMove(w.mo, w.all, { x: mid(50), y: mid(30) });
    w.run(600);
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30), shape: { gap: 12 } })!;
    const g = G.march!;
    expect(g.gather).toBe(false);
    expect(g.pace).toBeGreaterThan(29);
    let least = Infinity;
    w.run(120, () => { least = Math.min(least, g.v); });
    expect(least).toBeGreaterThan(15);
    w.run(1500);
    expect(states(w)).toEqual(w.all.map(() => MOVE_HOME));
  });
});

describe('a unit let go by its column', () => {
  it('walks to its spot at the pace the column marched at, its own speed factor counted once', () => {
    const w = world([1, 1], 10, 30), [a, b] = w.all;
    // Slowed to half its full speed (90 → 45), the slowest of the column: the pace is its own full speed now
    w.mo.speedFactor[a] = 0.5;
    w.mo.work.walkTop[a] = 45;
    expect(walkSpeed(w.mo, w.ground, a)).toBeCloseTo(45, 4);
    // Hastened above the pace (60 → 120) behind a slower unit: no faster than the pace
    w.mo.speedFactor[b] = 2;
    w.mo.work.walkTop[b] = 45;
    expect(walkSpeed(w.mo, w.ground, b)).toBeCloseTo(45, 4);
    // Let go on its own (no column's pace): its full speed with its factor
    w.mo.work.walkTop[b] = Infinity;
    expect(walkSpeed(w.mo, w.ground, b)).toBeCloseTo(120, 4);
  });
});

describe('removing and adding units', () => {
  it('reuses the lowest freed index, so the motion holds as many units at once as its capacity, however many come and go', () => {
    const w = world([3, 0, 0], 10, 30), unit = { ...CLASSES[0], x: mid(20), y: mid(20) };
    expect(() => addUnit(w.mo, unit)).toThrow(RangeError);
    removeUnit(w.mo, w.all[2]);
    removeUnit(w.mo, w.all[0]);
    expect(addUnit(w.mo, unit)).toBe(w.all[0]);
    expect(addUnit(w.mo, unit)).toBe(w.all[2]);
    expect(w.mo.n).toBe(3);
    expect(() => addUnit(w.mo, unit)).toThrow(RangeError);
    for (let k = 0; k < 10; k++) {
      removeUnit(w.mo, w.all[1]);
      expect(addUnit(w.mo, unit)).toBe(w.all[1]);
    }
  });

  it('a reused index carries nothing of the unit removed from it: not its group, its column or its walk', () => {
    const w = world([12, 12, 8], 10, 30), i = w.all[20];
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30) })!;
    w.run(90);
    expect(w.mo.state[i]).toBe(MOVE_MARCH);
    removeUnit(w.mo, i);
    const unit = { row: 1, radius: 6, speed: 60, x: mid(10), y: mid(50) };
    expect(addUnit(w.mo, unit)).toBe(i);
    // As a unit added to a motion that never had another under its index
    const fresh = createMotion({ capacity: w.all.length, grounds: () => w.ground, rules: DEFAULT_MARCH_RULES });
    for (let k = 0; k < i; k++) addUnit(fresh, unit);
    addUnit(fresh, unit);
    const arrays = (m: Motion): [string, ArrayLike<number>][] => [
      ...Object.entries(m).filter(([, v]) => ArrayBuffer.isView(v)),
      ...Object.entries(m.work).filter(([k, v]) => ArrayBuffer.isView(v) && k !== 'path'),
    ] as [string, ArrayLike<number>][];
    const want = new Map(arrays(fresh).map(([k, v]) => [k, v[i]]));
    for (const [k, v] of arrays(w.mo)) expect([k, v[i]]).toEqual([k, want.get(k)]);
    expect(Array.from(G.units)).not.toContain(i);
    expect(G.rawX.length).toBe(G.units.length);
    w.run(30);
    expect([w.mo.state[i], w.mo.group[i], w.mo.marchOf[i], w.mo.x[i], w.mo.y[i]]).toEqual([MOVE_IDLE, -1, -1, mid(10), mid(50)]);
  });
});

describe('a group whose column has ended', () => {
  it('has no column any more, so a march handed out to another group is not taken for its own', () => {
    const w = world([12, 12, 8], 10, 30);
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30) })!;
    const g = G.march!;
    w.run(2400);
    expect(g.alive).toBe(false);
    expect(G.alive).toBe(true);
    expect(G.columns).toEqual([]);
    expect(G.march).toBeNull();
  });
});

describe('a group ordered on with its units given in another order', () => {
  it('keeps its spots in step with its units', () => {
    const w = world([12, 12, 8], 10, 30);
    const G = orderMove(w.mo, w.all, { x: mid(50), y: mid(30) })!;
    w.run(60);
    const back = [...w.all].reverse();
    expect(orderMove(w.mo, back, { x: mid(50), y: mid(45) })).toBe(G);
    for (let k = 0; k < G.units.length; k++) {
      expect(w.mo.spotX[G.units[k]]).toBe(G.rawX[k]);
      expect(w.mo.spotY[G.units[k]]).toBe(G.rawY[k]);
    }
    haltUnits(w.mo, [back[3], back[17]]);
    expect(G.rawX.length).toBe(G.units.length);
    for (let k = 0; k < G.units.length; k++) expect(w.mo.spotX[G.units[k]]).toBe(G.rawX[k]);
  });
});

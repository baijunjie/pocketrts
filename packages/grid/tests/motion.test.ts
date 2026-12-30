import { describe, expect, it } from 'vitest';
import {
  addUnit, orientBody, createMotion, DEFAULT_MARCH_RULES, DEFAULT_MOTION_RULES, FlowFields, GridGround, haltUnits, lineFormation, MARCH_SLOT, marchSlot, motionRules, MOVE_HOME, MOVE_IDLE,
  MOVE_MARCH, MOVE_WALK, STEER, orderMove, removeUnit, rerouteGroup, stepMotion, walkToSpots, type Motion, type MotionContacts, type MotionRules,
} from '../src/index.js';
import { readSections, travel } from '../src/motionCohesion.js';
import { leadsOn, occupiedPassages, occupies } from '../src/motionPassage.js';
import { separate, walkSpeed } from '../src/motionWalk.js';
import { plain, type TestGrid } from './helpers.js';

const CELL = 32, N = 60, DT = 1 / 30;
const mid = (c: number): number => (c + 0.5) * CELL;

/** Unit classes front to back: fast, medium, and one half as fast as the medium at the rear. */
const CLASSES = [{ row: 0, radius: 6, speed: 90 }, { row: 1, radius: 6, speed: 60 }, { row: 2, radius: 7, speed: 30 }];

interface World {
  mo: Motion;
  ground: GridGround;
  grid: TestGrid;
  ff: FlowFields;
  all: number[];
  tick: number;
  /** The fastest any unit moved in a step, as a share of its full speed. */
  top: number;
  run(steps: number, each?: () => void): void;
}

/** `counts[k]` units of class k standing in a block round cell (cx, cy), four world units more than their bodies apart. */
function world(counts: number[], cx: number, cy: number, blocked: number[][] = [], contacts?: MotionContacts, moves?: MotionRules, rules = DEFAULT_MARCH_RULES, fields: { budget?: number } = {}): World {
  const grid = plain(N, blocked), ff = new FlowFields(N, N, [grid], fields);
  const ground = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
  const total = counts.reduce((a, b) => a + b, 0);
  const mo = createMotion({ capacity: total, grounds: () => ground, rules, moves, contacts });
  const side = Math.ceil(Math.sqrt(total)), all: number[] = [];
  let k = 0;
  counts.forEach((n, c) => {
    for (let j = 0; j < n; j++, k++) {
      all.push(addUnit(mo, { ...CLASSES[c], x: mid(cx) + ((k % side) - side / 2) * 18, y: mid(cy) + (((k / side) | 0) - side / 2) * 18 }));
    }
  });
  const w: World = {
    mo, ground, grid, ff, all, tick: 0, top: 0,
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
  it.each([
    [-40, mid(20), 1, 20], [N * CELL + 5, mid(20), N - 2, 20],
    [mid(20), -40, 20, 1], [mid(20), N * CELL + 40, 20, N - 2],
  ])('keeps an off-map order at (%i, %i) on the same edge', (x, y, col, row) => {
    const w = world([4], 10, 30);
    const g = orderMove(w.mo, w.all, { x, y })!;
    expect([g.destX, g.destY]).toEqual([mid(col), mid(row)]);
  });

  it('ignores removed and duplicate members before fitting or reserving a group', () => {
    const { mo, all } = world([4], 10, 30);
    removeUnit(mo, 3);
    const goal = { x: mid(50), y: mid(30) };
    expect(orderMove(mo, [3], goal)).toBeNull();
    const g = orderMove(mo, [...all, 1], goal)!;
    expect([...g.units]).toEqual([0, 1, 2]);
    expect(addUnit(mo, { ...CLASSES[0], x: mid(20), y: mid(20) })).toBe(3);
    for (const i of [0, 1, 2]) removeUnit(mo, i);
    expect(g.alive).toBe(false);
  });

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

  it('keeps a moving file after it yields sideways and slows with the column at a bridge', () => {
    const blocked: number[][] = [];
    for (let x = 26; x <= 31; x++) for (let y = 1; y < N - 1; y++) {
      if (y !== 30) blocked.push([x, y]);
    }
    const moves = motionRules(1, { detach: 2 * CELL, stuck: 1 });
    const w = world([8, 0, 4], 10, 30, blocked, undefined, moves), { mo, all, ground } = w;
    const speed = ground.speedAt.bind(ground);
    ground.speedAt = c => speed(c) * (c % N >= 24 && c % N <= 31 ? 0.4 : 1);
    const g = orderMove(mo, all, { x: mid(50), y: mid(30), hold: true })!.march!;
    w.run(120);
    const i = 0, row = mo.row[i], col = mo.col[i];
    const gap = () => {
      marchSlot(g, row, col);
      return Math.hypot(mo.x[i] - MARCH_SLOT.x, mo.y[i] - MARCH_SLOT.y);
    };
    expect(gap()).toBeLessThan(mo.radius[i]);

    // The game's traffic pass diverts a fast member around a slower one.
    // It keeps moving forward but cannot close the sideways gap yet.
    let x = mo.x[i], y = mo.y[i];
    w.run(120, () => {
      x += g.speed * DT;
      y += CELL * DT;
      mo.x[i] = x;
      mo.y[i] = y;
    });
    expect(gap()).toBeGreaterThan(moves.detach);
    expect(mo.marchOf[i]).toBe(g.id);
    w.run(120);
    expect(gap()).toBeLessThan(mo.radius[i]);
    expect(mo.marchOf[i]).toBe(g.id);

    // During the crossing it must stay with its own rank, even though
    // it could walk three times as fast as the slow members.
    let crossing = 0, lead = 0, detached = false;
    w.run(2400, () => {
      if (g.x >= mid(26) && g.x <= mid(31)) {
        crossing++;
        if (mo.marchOf[i] !== g.id) detached = true;
        marchSlot(g, row, col);
        lead = Math.max(lead, mo.x[i] - MARCH_SLOT.x);
      }
    });
    expect(crossing * DT).toBeGreaterThan(5 * CELL / CLASSES[2].speed);
    expect(detached).toBe(false);
    expect(lead).toBeLessThan(CELL);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
    for (const j of all) expect(offSpot(w, j)).toBe(0);
  });

  it('releases a pinned member of a proximity column to find its own way', () => {
    const w = world([8, 0, 4], 10, 30), { mo, all } = w;
    const g = orderMove(mo, all, { x: mid(50), y: mid(30) })!.march!;
    w.run(120);
    expect(mo.marchOf[0]).toBe(g.id);
    const x = mo.x[0], y = mo.y[0];
    while (mo.marchOf[0] === g.id && w.tick < 600) {
      w.run(1);
      mo.x[0] = x;
      // Small alternating pushes cannot free it.
      mo.y[0] = y + (w.tick % 2 ? 1 : -1);
    }
    expect(g.x - x).toBeGreaterThan(mo.moves.detach);
    expect(mo.marchOf[0]).toBe(-1);
    expect(mo.state[0]).toBe(MOVE_WALK);
    w.run(900);
    expect(mo.state[0]).toBe(MOVE_HOME);
    expect(offSpot(w, 0)).toBe(0);
  });

  it.each([false, true])('takes a detour to a hidden spot once clear of the last narrowing (gate: %s)', gate => {
    // One rear file has a spot across a solid block. With a gate the rear is still
    // queuing when the front arrives. Without one the column is folded by its width limit.
    const blocked: number[][] = [];
    for (let x = 34; x <= 42; x++) for (let y = 34; y <= 37; y++) blocked.push([x, y]);
    if (gate) for (let y = 1; y < N - 1; y++) if (y !== 30) blocked.push([35, y]);
    const rules = gate ? DEFAULT_MARCH_RULES : { ...DEFAULT_MARCH_RULES, widthMax: 2 * CELL };
    const w = world([gate ? 80 : 96], 19, 30, blocked, undefined, undefined, rules), { mo, all } = w;
    const g = orderMove(mo, all, { x: mid(40), y: mid(30), fx: 1, fy: 0, assembly: 'formed' })!.march!;
    const lastRow = all.filter(i => mo.row[i] === g.rows - 1);
    const rear = lastRow.reduce((a, b) => mo.spotY[b] > mo.spotY[a] ? b : a);
    const clear = lastRow.reduce((a, b) => mo.spotY[b] < mo.spotY[a] ? b : a);
    mo.spotX[rear] = mid(40);
    mo.spotY[rear] = mid(38);

    // Keep the file in the column on the approach, even with the block in sight.
    while (!g.tail && w.tick < 600) {
      expect(mo.state[rear]).toBe(MOVE_MARCH);
      w.run(1);
    }
    expect(g.tail).toBe(true);
    expect(Number.isFinite(g.narrowB)).toBe(gate);
    const slot = MARCH_SLOT;
    marchSlot(g, mo.row[rear], mo.col[rear]);
    if (gate) {
      expect(slot.b).toBeGreaterThan(g.narrowB);
      expect(w.ground.lineBlocked(slot.x, slot.y, mo.spotX[rear], mo.spotY[rear])).toBe(true);
      while (slot.b >= g.narrowB - slot.d && g.tail && w.tick < 900) {
        expect(mo.state[rear]).toBe(MOVE_MARCH);
        w.run(1);
        marchSlot(g, mo.row[rear], mo.col[rear]);
      }
    }
    expect(g.tail).toBe(true);
    expect(slot.b).toBeLessThan(g.narrowB - slot.d);
    expect(slot.stands).toBe(false);
    expect(w.ground.lineBlocked(slot.x, slot.y, mo.spotX[rear], mo.spotY[rear])).toBe(true);
    if (!gate) {
      expect(mo.state[clear]).toBe(MOVE_MARCH);
      // Slow ground at the goal holds up the ranks for five seconds. The detour
      // stays on firm ground, so the member can clear the far edge in that time.
      const speed = w.ground.speedAt.bind(w.ground);
      w.ground.speedAt = cell => cell === g.destCell ? 0.01 : speed(cell);
      w.run(5 / DT);
      w.ground.speedAt = speed;
      expect(mo.y[rear]).toBeGreaterThan(38 * CELL);
    } else {
      expect(mo.state[rear]).toBe(MOVE_WALK);
    }
    w.run(600);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
    expect(offSpot(w, rear)).toBe(0);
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

describe('forward redirects', () => {
  function column(speed: number, radius: number, walls: number[][] = []) {
    const size = 180, count = 60, grid = plain(size, walls), ff = new FlowFields(size, size, [grid]);
    const ground = new GridGround({ w: size, h: size, cellSize: CELL, block: grid.block, fields: ff });
    const mo = createMotion({ capacity: count, grounds: () => ground, rules: DEFAULT_MARCH_RULES });
    const unit = { speed, radius, row: 0 }, f = lineFormation(Array(count).fill(unit), 30 * CELL, 90 * CELL, 1, 0);
    const all = Array.from({ length: count }, (_, i) => addUnit(mo, { ...unit, x: f.sx[i], y: f.sy[i] }));
    const centreY = () => all.reduce((sum, i) => sum + mo.y[i], 0) / count;
    const place = (i: number) => {
      marchSlot(mo.marches[mo.marchOf[i]], mo.row[i], mo.col[i]);
      const { x, y, vx, vy } = MARCH_SLOT;
      return { x, y, vx, vy };
    };
    function redirect(x: number, y: number) {
      // Follow each member across the command, even if the order changes how the ranks are stored.
      const before = all.map(place);
      orderMove(mo, all, { x: x * CELL, y: y * CELL });
      let jump = 0, velocityChange = 0;
      for (const [k, i] of all.entries()) {
        const a = before[k], b = place(i);
        jump = Math.max(jump, Math.hypot(b.x - a.x, b.y - a.y));
        velocityChange = Math.max(velocityChange, Math.hypot(b.vx - a.vx, b.vy - a.vy));
      }
      // No step has elapsed. marchSlot reports the velocity of the last completed step.
      expect.soft(jump, 'place displacement at the order').toBeCloseTo(0);
      expect.soft(velocityChange, 'change to last-step velocity').toBeCloseTo(0);
    }
    let tick = 0;
    function step() {
      ground.tick = ++tick;
      ff.maintain(tick);
      stepMotion(mo, DT, tick);
    }
    function advance(steps: number) {
      const start = centreY();
      let slowest = Infinity, leastEast = Infinity;
      for (let t = 0; t < steps; t++) {
        const x = mo.x.slice(), y = mo.y.slice();
        step();
        // Allow the initial acceleration. Every turn, including its first step, is on clear ground.
        if (tick > 31) for (const i of all) {
          leastEast = Math.min(leastEast, mo.x[i] - x[i]);
          slowest = Math.min(slowest, Math.hypot(mo.x[i] - x[i], mo.y[i] - y[i]));
        }
      }
      expect.soft(leastEast, 'least eastward progress in a step').toBeGreaterThan(0);
      expect.soft(slowest, 'least distance in a step').toBeGreaterThanOrEqual(0.15 * speed * DT);
      return centreY() - start;
    }
    return { mo, all, redirect, advance, step, place, ground };
  }

  it.each([[102, 9], [56, 6]])('keeps moving and follows each alternating order at speed %i', (speed, radius) => {
    const { mo, all, redirect, advance } = column(speed, radius);
    orderMove(mo, all, { x: 130 * CELL, y: 90 * CELL });
    advance(89);
    for (let turn = 0; turn < 6; turn++) {
      const side = turn % 2 ? -1 : 1;
      redirect(130, 90 + side * 30);
      expect(side * advance(turn === 5 ? 61 : 90)).toBeGreaterThan(radius);
    }
  }, 30_000);

  it('continues past the old goal when redirected while turning into the arrival formation', () => {
    const { mo, all, redirect, advance } = column(102, 9);
    orderMove(mo, all, { x: 50 * CELL, y: 90 * CELL, fx: 0, fy: 1 });
    advance(165);
    redirect(80, 90);
    advance(150);
    expect(all.every(i => mo.x[i] > 50 * CELL)).toBe(true);
  }, 30_000);

  it('follows the closer goal without a detour for an order superseded in the same tick', () => {
    const radius = 9, direct = column(102, radius), changed = column(102, radius);
    for (const c of [direct, changed]) {
      orderMove(c.mo, c.all, { x: 50 * CELL, y: 90 * CELL, fx: 0, fy: 1 });
      c.advance(165);
      if (c === changed) c.redirect(80, 90);
      c.redirect(52, 90);
    }
    // No time elapsed on the longer route. A deviation larger than a
    // member radius would be visible even if the group arrived on time.
    let deviation = 0;
    for (let t = 0; t < 10 / DT; t++) {
      direct.step();
      changed.step();
      for (const i of changed.all) {
        deviation = Math.max(deviation, Math.hypot(changed.mo.x[i] - direct.mo.x[i], changed.mo.y[i] - direct.mo.y[i]));
      }
    }
    expect(deviation).toBeLessThan(radius);
    for (const { mo, all } of [direct, changed]) {
      expect(all.every(i => mo.state[i] === MOVE_HOME)).toBe(true);
      const x = all.reduce((sum, i) => sum + mo.x[i], 0) / all.length;
      const y = all.reduce((sum, i) => sum + mo.y[i], 0) / all.length;
      expect(Math.hypot(x - 52 * CELL, y - 90 * CELL)).toBeLessThan(CELL);
    }
  }, 30_000);

  it('folds into the first opening when redirected through successive walls during deployment', () => {
    const walls: number[][] = [];
    for (const x of [51, 53, 54, 55]) for (let y = 0; y < 180; y++) if (y !== 89 && y !== 90) walls.push([x, y]);
    const { mo, all, redirect, advance, step, place, ground } = column(102, 9, walls);
    orderMove(mo, all, { x: 50 * CELL, y: 90 * CELL, fx: 0, fy: 1 });
    advance(165);
    redirect(80, 90);
    let blocked = 0;
    for (let t = 0; t < 190; t++) {
      step();
      for (const i of all) {
        const { x, y } = place(i);
        if (!ground.standable(x, y) || ground.lineBlocked(mo.x[i], mo.y[i], x, y)) blocked++;
      }
    }
    expect(blocked).toBe(0);
    expect(all.some(i => mo.x[i] > 56 * CELL)).toBe(true);
  }, 30_000);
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
  it('walks around a rock even when the centre line runs exactly along its edge', () => {
    const w = world([1], 26, 30, [[30, 29]]);
    const { mo } = w;
    mo.x[0] = mid(26);
    mo.y[0] = 30 * CELL;
    mo.spotX[0] = mid(34);
    mo.spotY[0] = 30 * CELL;
    walkToSpots(mo, w.all);
    w.run(30 * 10);
    expect(mo.state[0]).toBe(MOVE_HOME);
    expect(mo.x[0]).toBe(mid(34));
    expect(w.top).toBeLessThanOrEqual(1.001);
  });

  it('keeps approaching a visible spot beyond the local detour budget', () => {
    const w = world([1], 10, 30, [[30, 29]], undefined, motionRules(1, { detour: 12 }));
    const { mo } = w;
    mo.y[0] = 30.1 * CELL;
    mo.spotX[0] = mid(34);
    mo.spotY[0] = mo.y[0];
    walkToSpots(mo, w.all);
    w.run(30 * 15);
    expect(mo.state[0]).toBe(MOVE_HOME);
    expect(mo.x[0]).toBe(mid(34));
  });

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
    const w = world([0, 240, 0], 12, 30, wall, undefined, undefined, { ...DEFAULT_MARCH_RULES, widthMax: 240 });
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
  }, 30_000);

  it('two gates take half the column each, whichever the route runs through', () => {
    for (const gates of [[26, 30], [30, 36]]) {
      const two = through(gates);
      expect(two.used).toEqual([120, 120]);
      expect(two.w.top).toBeLessThanOrEqual(1.001);
      expect(states(two.w)).toEqual(two.w.all.map(() => MOVE_HOME));
    }
  }, 30_000);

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

describe('an order to assemble as one column', () => {
  it('keeps an aligned file at the heading-adjusted pace when ranks split', () => {
    const w = world([12, 6, 4], 15, 28), { mo, all, ground } = w;
    ground.headingScale = () => 1.2;
    const g = orderMove(mo, all, { x: mid(55), y: mid(28), assembly: 'formed' })!.march!;
    w.run(240);
    expect(g.v).toBeGreaterThan(0);
    // Isolate the forward control of an on-slot member with no lateral correction.
    g.split = true;
    for (const i of all) {
      const j = g.rowStart[mo.row[i]] + mo.col[i];
      mo.x[i] = g.mX[j];
      mo.y[i] = g.mY[j];
      mo.vx[i] = g.mVx[j];
      mo.vy[i] = g.mVy[j];
    }
    readSections(mo);
    expect(g.splitLag).toBe(0);
    travel(mo, ground, g, 0, mo.speed[0]);
    expect(Math.hypot(STEER.vx, STEER.vy)).toBeCloseTo(g.v * 1.2, 3);
  });

  it('gives a folded file room to wait while it opens past the last obstacle', () => {
    const w = world([12, 6, 4], 15, 28), { mo, all, ground } = w;
    const g = orderMove(mo, all, { x: mid(55), y: mid(28), assembly: 'formed' })!.march!;
    w.run(240);
    const r = mo.row[0], j = g.rowStart[r] + mo.col[0];
    // The place has paused a row behind its member on a straight approach.
    g.mVx[j] = g.mVy[j] = 0;
    mo.x[0] = g.mX[j] + g.rowD[r];
    mo.y[0] = g.mY[j];
    mo.work.sections.dx[0] = mo.work.sections.dy[0] = 0;
    g.width = g.wide / 2;
    g.pDone = true;
    g.narrowB = Infinity;
    travel(mo, ground, g, 0, mo.speed[0]);
    const ordinary = STEER.vx;
    expect(ordinary).toBeLessThan(0);
    g.narrowB = g.width;
    travel(mo, ground, g, 0, mo.speed[0]);
    expect(STEER.vx).toBeGreaterThan(ordinary);
    expect(STEER.vx).toBeLessThanOrEqual(0);
  });

  it('slows the front and recovers a delayed rear file without releasing it to the goal', () => {
    const w = world([12, 6, 4], 15, 28), { mo, all } = w;
    const g = orderMove(mo, all, { x: mid(55), y: mid(28), assembly: 'gather' })!.march!;
    w.run(240);
    expect(g.gather).toBe(false);
    const rear = all[all.length - 1], front = g.x;
    const held = mo.x[rear] - mo.moves.detach - CELL;
    // Hold a slow member back longer than the ordinary detachment limit.
    w.run(120, () => { mo.x[rear] = held; });
    expect(mo.marchOf[rear]).toBe(g.id);
    expect(g.x).toBeGreaterThan(front);
    expect(g.x - front).toBeLessThan(4 * g.speed * 0.9);
    w.run(780);
    expect(mo.marchOf[rear]).toBe(g.id);
    marchSlot(g, mo.row[rear], mo.col[rear]);
    expect(Math.hypot(mo.x[rear] - MARCH_SLOT.x, mo.y[rear] - MARCH_SLOT.y)).toBeLessThan(CELL);
    w.run(1200);
    expect(states(w).every(s => s === MOVE_HOME)).toBe(true);
  });

  it('uses a budgeted route back to a moving rank even after the front changes cells', () => {
    const wall = Array.from({ length: 40 }, (_, i) => [8, i + 1]);
    const w = world([3], 16, 6, wall, undefined, undefined, DEFAULT_MARCH_RULES, { budget: 100 });
    const { mo, all } = w;
    const g = orderMove(mo, all, { x: mid(55), y: mid(6), assembly: 'formed' })!.march!;
    w.run(60);
    mo.x[0] = mid(6);
    mo.y[0] = mid(6);
    mo.vx[0] = mo.vy[0] = 0;
    // The far end of the wall is beyond a local detour. The front
    // crosses several cells in the time it takes to fill one field.
    w.run(300);
    expect(g.x).toBeGreaterThan(mid(25));
    expect(mo.marchOf[0]).toBe(g.id);
    expect(mo.y[0]).toBeGreaterThan(mid(20));
  });

  it('waits for a distant body around a wall, even beyond the local detour and detachment limits', () => {
    const wall = Array.from({ length: 32 }, (_, i) => [20, i + 1]);
    const w = world([12, 8], 11, 18, wall, undefined, motionRules(1, { detour: 3 }));
    const { mo, all } = w;
    for (const i of all.slice(0, 6)) mo.x[i] += 14 * CELL;
    const G = orderMove(mo, all, { x: mid(49), y: mid(37), assembly: 'gather' })!;
    const g = G.march!, front = [g.x, g.y];
    // The search budget, not synchronous searches for each missing place,
    // must carry the outlying body back round the wall.
    w.ground.detour = () => 0;
    w.ground.finish = () => { throw new Error('unexpected synchronous field during assembly'); };
    expect(G.columns).toHaveLength(1);
    expect(g.gather).toBe(true);
    for (let k = 0; k < 1800 && g.gather; k++) {
      w.run(1);
      expect([g.x, g.y, g.v]).toEqual([...front, 0]);
      expect(all.every(i => mo.marchOf[i] === g.id)).toBe(true);
    }
    expect(g.gather).toBe(false);
    for (const i of all) {
      marchSlot(g, mo.row[i], mo.col[i]);
      expect(Math.hypot(mo.x[i] - MARCH_SLOT.x, mo.y[i] - MARCH_SLOT.y)).toBeLessThanOrEqual(mo.radius[i]);
    }
    w.run(2700);
    expect(states(w).every(s => s === MOVE_HOME)).toBe(true);
    expect(w.top).toBeLessThan(1.01);
  });
});

describe('orders to formed ranks', () => {
  function rank() {
    const w = world([3], 25, 25);
    w.mo.x.fill(800);
    w.mo.y.set([785, 800, 815]);
    return w;
  }
  const order = { x: 1200, y: 800, fx: 1, assembly: 'formed' } as const;

  it('shares a sidestep with the neighbouring file before it reaches the far wing', () => {
    const a = rank(), b = rank();
    for (const w of [a, b]) {
      orderMove(w.mo, w.all, order);
      w.run(30);
    }
    // Open a gap without making contact. Only the adjacent file can
    // react to this movement in the current step, regardless of index.
    a.mo.y[0] -= 4;
    b.mo.y[2] += 4;
    a.run(1);
    b.run(1);
    expect(a.mo.vy[1]).toBeLessThan(0);
    expect(b.mo.vy[1]).toBeCloseTo(-a.mo.vy[1]);
    expect(a.mo.vy[2]).toBeCloseTo(0);
    expect(b.mo.vy[0]).toBeCloseTo(0);
  });

  it('takes the file order from the ground even for an unordered selection', () => {
    const { mo } = rank();
    orderMove(mo, [1, 0, 2], order);
    expect([...mo.col]).toEqual([0, 1, 2]);
    expect(mo.spotY).toEqual(mo.y);
  });

  it('shifts sideways without turning the rank onto the direction of the shift', () => {
    const { mo, all } = rank();
    orderMove(mo, all, { ...order, x: 800, y: 810 });
    expect([...mo.spotY]).toEqual([795, 810, 825]);
  });

  it('infers the axis of a single class on a first sideways click', () => {
    const { mo } = rank();
    orderMove(mo, [2, 0, 1], { x: 800, y: 801, assembly: 'formed' });
    expect(mo.spotX).toEqual(mo.x);
    expect([...mo.spotY]).toEqual([786, 801, 816]);
  });

  it('does not exchange a clear local approach for one across a wall', () => {
    const { mo, all, ground } = world([15, 21], 25, 25, [[27, 27]]);
    mo.speed.fill(90);
    const f = lineFormation(all.map(i => ({ row: mo.rank[i], radius: 6, speed: 90 })), 816, 816, 1, 0);
    mo.x.set(f.sx);
    mo.y.set(f.sy);
    const g = orderMove(mo, all, { x: 836, y: 826, fy: 1, assembly: 'formed' })!.march!;
    expect(mo.work.local[g.id]).toBe('form');
    expect(all.every(i => !ground.lineBlocked(mo.x[i], mo.y[i], mo.spotX[i], mo.spotY[i]))).toBe(true);
  });

  it('keeps the requested places when a short shift just clips a wall', () => {
    const w = world([3], 25, 25, Array.from({ length: 7 }, (_, i) => [26, 22 + i]));
    const { mo, all } = w;
    mo.x.fill(816);
    mo.y.set([785, 800, 815]);
    const group = orderMove(mo, all, { ...order, x: 827 })!;
    expect([...group.rawX]).toEqual([827, 827, 827]);
    expect(mo.spotX.every(x => x <= 832 - 6)).toBe(true);
    w.run(120);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
    // As in the demo, refit from the requested places once the wall is gone.
    w.grid.block.fill(0);
    mo.spotX.set(group.rawX);
    mo.spotY.set(group.rawY);
    walkToSpots(mo, all);
    w.run(120);
    expect([...mo.x]).toEqual([827, 827, 827]);
  });

  it('caps even the first steps of a local adjustment at the shared pace', () => {
    const w = rank();
    w.mo.speed[0] = 30;
    orderMove(w.mo, w.all, { ...order, x: 814 });
    w.run(12, () => expect(Math.max(...w.mo.vx)).toBeLessThanOrEqual(30));
  });

  it('remembers the two flanks after arriving facing back and shifting a few steps', () => {
    const w = rank(), { mo, all } = w;
    const back = { ...order, fx: -1 };
    orderMove(mo, all, back);
    w.run(500);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
    const y = mo.y.slice();
    orderMove(mo, all, back);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
    orderMove(mo, all, { ...back, x: 1205 });
    expect(mo.spotY).toEqual(y);
    w.run(60);
    expect(mo.y).toEqual(y);
  });

  it('checks the onward route from each end of the same street', () => {
    const walls = Array.from({ length: 33 }, (_, i) => [20 + i, 24]);
    for (let x = 20; x < 40; x++) walls.push([x, 28]);
    const w = world([100], 31, 20, walls), { mo, all } = w;
    const shape = { aspect: 0.3 };
    mo.speed.fill(60);
    const f = lineFormation(all.map(() => ({ row: 0, radius: 6, speed: 60 })), 31 * CELL, mid(20), 1, 0, null, shape);
    mo.x.set(f.sx);
    mo.y.set(f.sy);
    orderMove(mo, all, { ...order, shape, x: 56 * CELL, y: mid(20) });
    w.run(30);
    // The upper wall continues past the east exit. The western member
    // has a shorter route round its west end, unlike the eastern member.
    mo.x[0] = mid(37);
    mo.x[99] = mid(22);
    mo.y[0] = mo.y[99] = mid(26);
    orderMove(mo, all, { ...order, shape, x: mid(44), y: mid(16) });
    w.run(90);
    expect(mo.x[0]).toBeGreaterThan(mid(37));
    expect(mo.x[99]).toBeLessThan(mid(22));
  });

  it('can turn on the approach until a whole file has entered the passage', () => {
    const walls = [];
    for (let x = 20; x < 40; x++) walls.push([x, 24], [x, 28]);
    const { mo, all, ground } = world([100], 15, 26, walls);
    const g = orderMove(mo, all, { ...order, x: mid(50), y: mid(26) })!.march!;
    mo.y[0] = mid(26);
    mo.x[0] = 20 * CELL + mo.radius[0] / 2;
    expect(occupiedPassages(ground, g, [0], mo.x, mo.y, mo.radius)).toHaveLength(0);
    mo.x[0] = 20 * CELL + mo.radius[0];
    expect(occupiedPassages(ground, g, [0], mo.x, mo.y, mo.radius)).toHaveLength(1);
  });

  it('checks the exit again when a new goal changes which end of the street is closer', () => {
    const walls = [];
    for (let x = 20; x < 40; x++) walls.push([x, 24], [x, 28]);
    const { mo, all, ground } = world([100], 15, 26, walls);
    const g = orderMove(mo, all, { ...order, x: mid(50), y: mid(26) })!.march!;
    mo.x[0] = mid(29);
    mo.y[0] = mid(26);
    const [p] = occupiedPassages(ground, g, [0], mo.x, mo.y, mo.radius);
    const cell = ground.cellAt(mo.x[0], mo.y[0]);
    const west = ground.field(ground.cellAt(mid(29), mid(22)));
    const east = ground.field(ground.cellAt(mid(30), mid(22)));
    expect(leadsOn(ground, p, west, cell)).toBe(false);
    expect(leadsOn(ground, p, east, cell)).toBe(true);
    expect(leadsOn(ground, p, west, cell)).toBe(false);
  });

  it('keeps a replacement arrival spot after a wall is built during assembly', () => {
    const walls = [];
    for (let x = 26; x <= 30; x++) for (let y = 1; y < N - 1; y++) {
      if (Math.abs(y - 30) > 1) walls.push([x, y]);
    }
    const w = world([80], 16, 30, walls);
    const { mo, all, grid, ff, ground } = w;
    orderMove(mo, all, { ...order, x: mid(50), y: mid(30) });
    w.run(155);
    mo.x[0] = mid(23);
    mo.y[0] = mid(25);
    const group = orderMove(mo, all, { x: mid(21), y: mid(30), assembly: 'formed' })!;
    const g = group.march!;
    expect(mo.work.local[g.id]).toBe('arrive');
    const raw = [group.rawX[0], group.rawY[0]];
    grid.setBlocked(Math.floor(mo.spotX[0] / CELL), Math.floor(mo.spotY[0] / CELL), true);
    ff.invalidate();
    for (let step = 0; step < 60 && ground.stale(group.field!); step++) {
      ground.tick = ++w.tick;
      ff.maintain(w.tick);
    }
    expect(ground.stale(group.field!)).toBe(false);
    rerouteGroup(mo, group);
    w.run(1);
    expect(ground.standable(mo.spotX[0], mo.spotY[0])).toBe(true);
    expect([group.rawX[0], group.rawY[0]]).toEqual(raw);
    w.run(450);
    expect(states(w)).toEqual(all.map(() => MOVE_HOME));
  });

  it('treats the last cell of a westbound street as inside, even on its grid line', () => {
    const walls = [];
    for (let x = 20; x < 40; x++) walls.push([x, 24], [x, 28]);
    const { mo, all, ground } = world([100], 45, 26, walls);
    const g = orderMove(mo, all, { ...order, x: mid(10), y: mid(26), fx: -1 })!.march!;
    mo.x[0] = 21 * CELL;
    mo.y[0] = mid(26);
    const [p] = occupiedPassages(ground, g, [0], mo.x, mo.y, mo.radius);
    const last = ground.cellAt(20 * CELL, mid(26));
    expect(occupies(ground, p, last)).toBe(true);
    expect(occupies(ground, p, last - 1)).toBe(false);
    expect(leadsOn(ground, p, ground.field(last), ground.cellAt(mo.x[0], mo.y[0]))).toBe(false);
  });

  it('takes up distinct places when changing shape at the current destination', () => {
    const w = world([36], 25, 25), { mo, all } = w;
    orderMove(mo, all, order);
    w.run(500);
    expect(states(w).every(v => v === MOVE_HOME)).toBe(true);
    const g = orderMove(mo, all, { ...order, shape: { aspect: 0.3 } })!.march!;
    expect(g.gather).toBe(true);
    expect(new Set(all.map(i => [g.mX[i], g.mY[i]].join(','))).size).toBe(all.length);
    w.run(300);
    expect(states(w).every(v => v === MOVE_HOME)).toBe(true);
  });

  it('accepts the order again once an isolated member can rejoin', () => {
    const w = world([3], 25, 25, [[7, 8], [8, 7], [9, 8], [8, 9]]), { mo, all } = w;
    orderMove(mo, all, order);
    const x = mo.x[0], y = mo.y[0];
    mo.x[0] = mo.y[0] = mid(8);
    w.run(1);
    expect(mo.state[0]).toBe(MOVE_IDLE);
    mo.x[0] = x;
    mo.y[0] = y;
    orderMove(mo, all, order);
    w.run(500);
    expect(states(w).every(v => v === MOVE_HOME)).toBe(true);
  });
});

it('keeps the push from a follower when another file crosses head-on', () => {
  const { mo, all } = world([3], 10, 10);
  const g = orderMove(mo, all, { x: mid(45), y: mid(10) })!.march!;
  g.gather = false;
  g.split = true;
  const w = mo.work;
  mo.x.set([100, 94, 106]);
  mo.y.fill(100);
  w.wantX.set([30, 30, -30]);
  w.buckets.build(mo.n, mo.x, mo.y, mo.alive);
  separate(mo, DT);
  expect(w.pushX[0]).toBeGreaterThan(0);
  expect(w.pushY[0]).toBe(0);
  const first = w.pushX[0];
  w.easeX.fill(0);
  mo.x[2] += 0.001;
  w.buckets.build(mo.n, mo.x, mo.y, mo.alive);
  separate(mo, DT);
  expect(w.pushX[0]).toBeCloseTo(first, 5);
  // The next order folds the ranks to a narrower marching width.
  g.width = g.wide / 2;
  g.gather = true;
  w.wantX[0] = 0;
  w.wantY[0] = 30;
  separate(mo, DT);
  expect(w.pushX[0]).toBeGreaterThan(0);
  w.wantY[0] = 0;
  w.wantX[0] = -30;
  separate(mo, DT);
  expect(w.pushX[0]).toBe(0);
});

it('uses the body surface inside the broad phase before applying the game yield policy', () => {
  const body = orientBody({ halfLength: 5, halfWidth: 1 });
  const w = world([2], 10, 10, [], { body: () => body, solid: () => true });
  const { x, y } = w.mo;
  x[1] = x[0];
  y[1] = y[0] + 3;
  w.run(1);
  expect(y[1] - y[0]).toBe(3);
  y[1] = y[0] + 1;
  w.run(1);
  expect(y[1] - y[0]).toBeGreaterThan(1);
});

it('keeps separate columns on the requested side when their own goals cross the map edge', () => {
  const { mo, all } = world([12, 12], 10, 30);
  for (const i of all) {
    mo.x[i] = 320 + 18 * (i % 4);
    mo.y[i] = (i < 12 ? 300 : 960) + Math.floor(i / 4) * 18;
    mo.radius[i] = 8;
    mo.speed[i] = 60;
  }
  const g = orderMove(mo, all, { x: N * CELL + 5, y: 640, fx: 1, fy: 0, shape: { aspect: 0.3 } })!;
  expect(g.columns).toHaveLength(2);
  for (const column of g.columns) expect(column.destX).toBeGreaterThan(mid(50));
});

it('steps every member identically with synchronous on-demand directions around a wall', () => {
  const wall = Array.from({ length: 9 }, (_, i) => [30, 26 + i]);
  const a = world([12, 8], 24, 30, wall), b = world([12, 8], 24, 30, wall);
  let checks = 0;
  b.grid.snapshot = () => ({ ...b.grid, canStep: () => { checks++; return true; } });
  for (const w of [a, b]) orderMove(w.mo, w.all, { x: mid(36), y: mid(30) });
  expect(checks).toBeGreaterThan(0);
  const start = b.mo.x[0];
  for (let tick = 0; tick < 120; tick++) {
    a.run(1);
    b.run(1);
    for (const key of ['x', 'y', 'vx', 'vy', 'state'] as const) expect(b.mo[key]).toEqual(a.mo[key]);
  }
  expect(b.mo.x[0]).toBeGreaterThan(start);
  const before = checks;
  expect(b.ff.save()).toEqual(a.ff.save());
  // Walking the route left distant parts of the layer untouched until the snapshot.
  expect(checks).toBeGreaterThan(before);
});

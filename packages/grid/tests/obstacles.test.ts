import { dmath } from '@pocketrts/determinism';
import { describe, expect, it } from 'vitest';
import {
  addUnit, type Body, bodyRectGap, cornerFree, createMotion, FlowFields, GridGround, marchRules, motionRules, MOVE_HOME,
  ObstacleContacts, type ObstacleLayers, orderMove, orientBody, stepMotion,
} from '../src/index.js';

const T = 10, W = 20;
const TOUCH = 1e-3 * T;
const disc = orientBody({ radius: 3 });
const car = (radians: number, extra = {}): Body => orientBody({ halfLength: 12, halfWidth: 4, ...extra }, radians);

/** Walls as cell -> half thickness, blocked cells as a list. */
function field(walls: [x: number, y: number, half?: number][], blocks: [x: number, y: number][] = []) {
  const map = { w: W, h: W, cellSize: T, walls: new Float32Array(W * W), blocked: new Uint8Array(W * W) };
  for (const [x, y, half = 2] of walls) map.walls[y * W + x] = half;
  for (const [x, y] of blocks) map.blocked[y * W + x] = 1;
  const contacts = new ObstacleContacts(map);
  return {
    map, contacts,
    settle(body: Body, x: number, y: number, layers?: ObstacleLayers, maxPush?: number) {
      const at = { x: NaN, y: NaN }, result = contacts.settle(body, x, y, at, layers, maxPush);
      if (result !== 'stuck') expect(contacts.isClear(body, at.x, at.y, layers)).toBe(true);
      return { result, ...at };
    },
  };
}
const row = (y: number, half?: number, from = 2, to = 17) =>
  Array.from({ length: to - from + 1 }, (_, i): [number, number, number?] => [from + i, y, half]);
/** Runs down to the right, its axis on y = x. */
const diagonal = (half?: number) => Array.from({ length: 16 }, (_, i): [number, number, number?] => [2 + i, 2 + i, half]);
const fromDiagonal = (x: number, y: number) => (y - x) * Math.SQRT1_2;

describe('walls', () => {
  it('keeps a disc its radius off a straight wall, moving it square to the wall anywhere along it', () => {
    const f = field(row(8));
    for (const x of [90, 95, 97.3, 100]) {
      const near = f.settle(disc, x, 88);
      expect(near.result).toBe('moved');
      expect(near.x).toBeCloseTo(x);
      expect(near.y).toBeCloseTo(90);
      expect(f.settle(disc, x, 82).y).toBeCloseTo(80);
    }
    expect(f.settle(disc, 95, 90)).toEqual({ result: 'clear', x: 95, y: 90 });
  });

  it('closes the steps of a diagonal wall down to its band', () => {
    const f = field(diagonal());
    // The open cell below (8, 8): its corner lies on the axis of the wall
    for (const [x, y] of [[82, 86], [85, 91], [88, 92]]) {
      const p = f.settle(disc, x, y);
      expect(p.result).toBe('moved');
      expect(fromDiagonal(p.x, p.y)).toBeCloseTo(5);
      expect(p.x + p.y).toBeCloseTo(x + y);
    }
    expect(f.contacts.isClear(disc, 80, 90)).toBe(true);
  });

  it('uses the thickness of each cell', () => {
    const f = field([...row(8, 1, 2, 8), ...row(8, 4, 9, 17)]);
    expect(f.settle(disc, 50, 87).y).toBeCloseTo(89);
    expect(f.settle(disc, 140, 87).y).toBeCloseTo(92);
    // More than half a cell counts as half a cell
    expect(field(row(8, 50)).settle(disc, 95, 91).y).toBeCloseTo(93);
  });

  it('holds a disc in the inner corner off both walls and lets it round the outer one', () => {
    const f = field([...row(8, 2, 8, 17), ...row(8, 2, 9, 17).map(([a, b, c]): [number, number, number?] => [b, a, c])]);
    const inside = f.settle(disc, 88, 87);
    expect(inside.x).toBeCloseTo(90);
    expect(inside.y).toBeCloseTo(90);
    // Beyond the corner the band ends in an arc about the cell's centre
    const outside = f.settle(disc, 82, 82);
    expect(Math.hypot(outside.x - 85, outside.y - 85)).toBeCloseTo(5);
  });

  it('moves the flank of a box off an outer corner by no more than the overlap', () => {
    const f = field([...row(8, 2, 8, 17), ...row(8, 2, 9, 17).map(([a, b, c]): [number, number, number?] => [b, a, c])]);
    for (const overlap of [0.5, 1, 2, 3, 5]) {
      // The corner is at (85, 85), the flank faces it at 45 degrees
      const off = (4 + 2 - overlap) * Math.SQRT1_2, start = { x: 85 - off, y: 85 - off };
      const p = f.settle(car(-Math.PI / 4), start.x, start.y);
      expect(p.result).toBe('moved');
      expect(Math.hypot(p.x - start.x, p.y - start.y)).toBeCloseTo(overlap);
    }
  });

  it('moves a box off a corner no farther where a building stands inside the turn', () => {
    // Two walls run down from (95, 95), a building between them. The tip points up.
    const legs = Array.from({ length: 6 }, (_, i): [number, number][] => i ? [[9 - i, 9 + i], [9 + i, 9 + i]] : [[9, 9]]).flat();
    const f = field(legs, [[9, 10], [9, 11]]);
    for (const overlap of [0.5, 1, 2, 3]) {
      const p = f.settle(car(0), 95, 95 - 6 + overlap);
      expect(p.result).toBe('moved');
      expect(Math.hypot(p.x - 95, p.y - (89 + overlap))).toBeCloseTo(overlap);
    }
  });

  it('rounds wall ends and lone posts', () => {
    const f = field([...row(8, 2, 2, 8), [14, 14, 4]]);
    expect(f.settle(disc, 89, 85).x).toBeCloseTo(90);
    expect(f.contacts.isClear(disc, 90.1, 85)).toBe(true);
    const post = f.settle(disc, 148, 149);
    expect(Math.hypot(post.x - 145, post.y - 145)).toBeCloseTo(7);
    expect((post.x - 145) / (post.y - 145)).toBeCloseTo(3 / 4);
  });

  it('slips a long body off a wall end sideways instead of backing it out', () => {
    const f = field(row(8, 2, 2, 8));
    // Nose up, the end of the wall just inside its left side
    const p = f.settle(car(-Math.PI / 2), 90, 88);
    expect(p.x).toBeCloseTo(91);
    expect(p.y).toBeCloseTo(88);
  });
});

describe('turning', () => {
  it('brings a nose that swung through a wall back to the side of the pivot', () => {
    for (const [name, wall, side] of [
      ['straight', row(8), (_x: number, y: number) => y - 85],
      ['diagonal', diagonal(), fromDiagonal],
    ] as const) {
      const f = field(wall);
      for (const from of [5, 8, 11]) {
        for (let deg = 0; deg < 360; deg += 7) {
          for (const forwardOffset of [0, 3]) {
            const body = car(deg * Math.PI / 180, { forwardOffset, cornerRadius: 1 });
            for (const sign of [1, -1]) {
              const start = name === 'straight' ? { x: 95, y: 85 + sign * from }
                : { x: 95 - sign * from * Math.SQRT1_2, y: 95 + sign * from * Math.SQRT1_2 };
              const p = f.settle(body, start.x, start.y);
              expect(p.result, `${name} ${deg}° from ${sign * from}`).not.toBe('stuck');
              expect(Math.sign(side(p.x, p.y)), `${name} ${deg}° from ${sign * from}`).toBe(sign);
            }
          }
        }
      }
    }
  });

  it('rests where it was put, also in single precision', () => {
    const f = field([...row(8), ...diagonal(3)], [[4, 12], [5, 12]]);
    let moved = 0;
    for (let i = 0; i < 400; i++) {
      const body = car(i * 0.37), p = f.settle(body, 30 + (i * 7.3) % 130, 30 + (i * 11.9) % 130);
      if (p.result !== 'moved') continue;
      moved++;
      const x = Math.fround(p.x), y = Math.fround(p.y);
      expect(f.settle(body, x, y)).toEqual({ result: 'clear', x, y });
    }
    expect(moved).toBeGreaterThan(100);
  });
});

describe('blocked cells', () => {
  it('pushes a body off the faces and corners of a building', () => {
    const f = field([], [[8, 8], [9, 8], [8, 9], [9, 9]]);
    expect(f.settle(disc, 90, 102)).toMatchObject({ result: 'moved', x: 90, y: 103 });
    const corner = f.settle(disc, 101, 101);
    expect(Math.hypot(corner.x - 100, corner.y - 100)).toBeCloseTo(3);
    const nose = f.settle(car(Math.PI / 2), 90, 70);
    expect(nose.x).toBeCloseTo(90);
    expect(nose.y).toBeCloseTo(68);
  });

  it('backs a nose out of the side it came in by', () => {
    // One cell thick: the nose already shows on the far side
    const f = field([], row(8).map(([x, y]): [number, number] => [x, y]));
    const p = f.settle(car(-Math.PI / 2), 95, 93);
    expect(p.x).toBeCloseTo(95);
    expect(p.y).toBeCloseTo(102);
  });

  it('leads out of a building put on top of the pivot by the nearest open side', () => {
    const f = field([], [[8, 8], [9, 8]]);
    expect(f.settle(disc, 88, 82)).toMatchObject({ result: 'moved', x: 88, y: 77 });
  });

  it('can leave the cells to the game while the walls still hold', () => {
    const f = field(row(8), [[9, 9]]);
    expect(f.settle(disc, 95, 91).result).not.toBe('clear');
    expect(f.settle(disc, 95, 91, 'walls').result).toBe('clear');
    expect(f.settle(disc, 95, 88, 'walls').y).toBeCloseTo(90);
    expect(f.contacts.isClear(disc, 95, 91)).toBe(false);
    expect(f.contacts.isClear(disc, 95, 91, 'walls')).toBe(true);
  });

  it('leaves no slit between the end of a wall and a building it touches', () => {
    // The wall ends at (85, 85), the building begins at x = 90
    for (const building of [[9, 8], [9, 9]] as [number, number][]) {
      const f = field(row(8, 2, 2, 8), [building]), thin = orientBody({ radius: 0.4 });
      expect(f.contacts.isClear(thin, 87.5, 86)).toBe(false);
      const p = f.settle(orientBody({ halfLength: 12, halfWidth: 1 }, -Math.PI / 2), 84, 96);
      expect(p.result).toBe('moved');
      expect(p.y).toBeGreaterThan(96);
    }
    // Where the game manages the cells, the wall ends by itself
    expect(field(row(8, 2, 2, 8), [[9, 8]]).contacts.isClear(orientBody({ radius: 0.4 }), 88, 85, 'walls')).toBe(true);
  });

  it('counts a cell with a wall as the wall only', () => {
    const f = field(row(8), row(8).map(([x, y]): [number, number] => [x, y]));
    expect(f.contacts.isClear(disc, 95, 90)).toBe(true);
  });
});

describe('narrow places', () => {
  // Parallel walls with their axes 20 apart leave 16 between them
  const lane = [...row(8), ...row(10)];

  it('straightens the position of a body that fits and reports one that does not', () => {
    const f = field(lane);
    const fits = f.settle(car(0), 95, 90);
    expect(fits).toMatchObject({ result: 'moved', x: 95 });
    expect(fits.y).toBeCloseTo(91);
    expect(f.settle(orientBody({ halfLength: 12, halfWidth: 8 }), 95, 96).y).toBeCloseTo(95);
    // Across the lane: too long, whatever the position
    expect(f.settle(car(Math.PI / 2), 95, 96)).toEqual({ result: 'stuck', x: 95, y: 96 });
  });

  it('ends the search at the given distance', () => {
    const f = field(row(8));
    // Half thickness 2 and radius 3 below an axis at y = 85: 4 to go
    expect(f.settle(disc, 95, 86, 'all', 4.01)).toEqual(f.settle(disc, 95, 86));
    expect(f.settle(disc, 95, 86, 'all', 3.99)).toEqual({ result: 'stuck', x: 95, y: 86 });
    expect(f.settle(disc, 95, 86, 'all', 0)).toEqual({ result: 'stuck', x: 95, y: 86 });
    expect(f.settle(disc, 95, 95, 'all', 0).result).toBe('clear');
    for (const maxPush of [-1, NaN]) expect(() => f.settle(disc, 95, 86, 'all', maxPush)).toThrow(RangeError);
  });

  it('gives the same places as without a limit on an ordinary map, where they lie within it', () => {
    const f = field([...row(8), ...diagonal(3)], [[4, 12], [5, 12]]);
    let near = 0, far = 0;
    for (let i = 0; i < 400; i++) {
      const body = car(i * 0.37), x = 30 + (i * 7.3) % 130, y = 30 + (i * 11.9) % 130;
      const free = f.settle(body, x, y), capped = f.settle(body, x, y, 'all', 6);
      if (free.result === 'moved' && Math.hypot(free.x - x, free.y - y) >= 6) {
        far++;
        expect(capped).toEqual({ result: 'stuck', x, y });
      } else {
        if (free.result === 'moved') near++;
        expect(capped).toEqual(free);
      }
    }
    expect(near).toBeGreaterThan(20);
    expect(far).toBeGreaterThan(20);
  });

  it('keeps a pivot pushed into the side of a lane from leaving on the far side', () => {
    // A lane one cell wide between two buildings one cell thick, and a truck too wide for it
    const sides = Array.from({ length: W }, (_, y): [number, number][] => [[9, y], [11, y]]).flat();
    const f = field([], sides), truck = orientBody({ halfLength: 12, halfWidth: 5.5 }, Math.PI / 2);
    // Its pivot is just inside the right-hand building, which ends at x = 120
    expect(f.settle(truck, 111, 95).x).toBeGreaterThan(120);
    expect(f.settle(truck, 111, 95, 'all', 5)).toEqual({ result: 'stuck', x: 111, y: 95 });
  });

  it('sees a wall beside a pivot that lies outside the body', () => {
    // The body reaches from x = 104.5 to 116.5, ahead of its pivot, and one unit into a building above it
    const body = orientBody({ halfLength: 6, halfWidth: 2, forwardOffset: 30 }), size = 200;
    const map = { w: size, h: size, cellSize: 1, walls: new Float32Array(size * size), blocked: new Uint8Array(size * size) };
    for (let y = 90; y < 100; y++) map.blocked.fill(1, y * size + 100, y * size + 120);
    const contacts = new ObstacleContacts(map), at = { x: 0, y: 0 };
    expect(contacts.settle(body, 80.5, 101, at, 'all', 1.5)).toBe('moved');
    expect(at).toEqual({ x: 80.5, y: 102 });
    // A wall between the pivot and that place
    map.walls.fill(0.1, 101 * size + 70, 101 * size + 90);
    expect(contacts.settle(body, 80.5, 101, at, 'all', 1.5)).toBe('stuck');
  });

  it('finds no way out along the line between two blocked cells', () => {
    const sides = Array.from({ length: W }, (_, y): [number, number][] => [[9, y], [11, y]]).flat();
    const f = field([], sides), body = orientBody({ halfLength: 12, halfWidth: 5.5 }, Math.PI / 2);
    for (const y of [89.99, 90, 90.01]) expect(f.settle(body, 104, y)).toEqual({ result: 'stuck', x: 104, y });
    // Standing on such a line under a building, a pivot can still leave
    expect(field([], [[8, 8], [9, 8]]).settle(disc, 90, 82)).toMatchObject({ result: 'moved', x: 90, y: 77 });
  });

  it.each([0.1, 0.3, 1.1, 3.3, 12.8])('holds along such lines whatever rounding does to them, with cells of %d', size => {
    const map = { w: W, h: W, cellSize: size, blocked: new Uint8Array(W * W) };
    for (let y = 0; y < W; y++) map.blocked[y * W + 9] = map.blocked[y * W + 11] = 1;
    const contacts = new ObstacleContacts(map), at = { x: 0, y: 0 };
    const body = orientBody({ halfLength: 1.2 * size, halfWidth: 0.55 * size }, Math.PI / 2);
    for (let y = 3; y < W - 3; y++) {
      for (const py of [y * size, Math.fround(y * size)]) expect(contacts.settle(body, 10.4 * size, py, at)).toBe('stuck');
    }
  });

  it('gives the same answer every step for a body that fits nowhere', () => {
    const pocket: [number, number][] = [];
    for (let k = 7; k <= 11; k++) pocket.push([k, 7], [k, 11], [7, k], [11, k]);
    const f = field([], pocket), body = orientBody({ halfLength: 18, halfWidth: 4 }, 0.3);
    let at = { x: 95, y: 95 };
    for (let step = 0; step < 5; step++) {
      const p = f.settle(body, at.x, at.y);
      expect(p).toEqual({ result: 'stuck', x: 95, y: 95 });
      at = { x: p.x, y: p.y };
    }
  });

  it('does not squeeze a wide body through a gap between wall ends', () => {
    // Posts at 85 and 105 leave 16: a disc of 7 passes, one of 9 is sent back to its own side
    const f = field([...row(8, 2, 2, 8), ...row(8, 2, 10, 17)]);
    expect(f.settle(orientBody({ radius: 7 }), 92, 85)).toMatchObject({ result: 'moved', x: 94, y: 85 });
    const back = f.settle(orientBody({ radius: 9 }), 95, 88);
    expect(back.result).toBe('moved');
    expect(back.y).toBeGreaterThan(88);
  });
});

it('finds the nearest clear place among random obstacles', () => {
  let state = 11;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  let moved = 0, missed = 0, longer = 0;
  for (let n = 0; n < 600; n++) {
    const f = field([]);
    for (let c = 0; c < W * W; c++) {
      const roll = random();
      if (roll < 0.08) f.map.walls[c] = 1 + random() * 3;
      else if (roll < 0.11) f.map.blocked[c] = 1;
    }
    const body = random() < 0.5 ? disc : car(random() * 6.28, { halfLength: 8 });
    const x = 90 + random() * 20, y = 90 + random() * 20;
    if (!f.contacts.isClear(orientBody({ radius: 0.5 }), x, y)) continue;
    const p = f.settle(body, x, y);
    if (p.result === 'clear') continue;
    if (p.result === 'moved') moved++;
    // Any clear place on a fine grid that is nearer by more than the spacing of the grid. Within the pivot's own
    // clearance no wall can lie in between.
    const found = p.result === 'moved' ? Math.hypot(p.x - x, p.y - y) : Infinity;
    let free = 0;
    while (free < 10 && f.contacts.isClear(orientBody({ radius: free + 0.5 }), x, y)) free += 0.5;
    let nearer = false;
    for (let dy = -free; dy <= free; dy += 0.5) for (let dx = -free; dx <= free; dx += 0.5) {
      const d = Math.hypot(dx, dy);
      if (d <= free && d < found - 1 && f.contacts.isClear(body, x + dx, y + dy)) nearer = true;
    }
    if (nearer) p.result === 'stuck' ? missed++ : longer++;
  }
  expect(moved).toBeGreaterThan(80);
  // Rounded pieces are approximated by straight lines, so a tight spot can cost a detour. Rare on a map this cluttered.
  expect(missed + longer).toBeLessThanOrEqual(moved * 0.02);
});

it('reads edits to the map at once and treats the outside of the map as open', () => {
  const f = field([]);
  expect(f.contacts.isClear(disc, 95, 85)).toBe(true);
  f.map.walls[8 * W + 9] = 2;
  expect(f.contacts.isClear(disc, 95, 85)).toBe(false);
  expect(f.settle(disc, -50, 5000).result).toBe('clear');
  expect(() => new ObstacleContacts({ w: 1, h: 1, cellSize: 0 })).toThrow(RangeError);
});

it('keeps the bodies of a marching column out of the walls after stepMotion, and the column still arrives', () => {
  const cell = 32, w = 40, h = 40, block = new Uint8Array(w * h), walls = new Float32Array(w * h);
  for (let k = 0; k < w; k++) for (const c of [k, (h - 1) * w + k, k * w, k * w + w - 1]) block[c] = 1;
  for (let y = 1; y < h - 1; y++) {
    if (y === 20) continue;
    block[y * w + 16] = 1;
    walls[y * w + 16] = 12;
  }
  const cost = Uint16Array.from(block, b => b ? 0 : 10);
  const fields = new FlowFields(w, h, [{ cost, canStep: () => true, canStepDiag: (a, b) => cornerFree(block, w, a, b) }]);
  const ground = new GridGround({ w, h, cellSize: cell, block, fields });
  const motion = createMotion({ capacity: 40, grounds: () => ground, rules: marchRules(1), moves: motionRules(1) });
  const wagons = Array.from({ length: 8 }, (_, i) => addUnit(motion, {
    row: 0, radius: 14, speed: 90, x: (8 + (i % 4)) * cell, y: (28 + Math.floor(i / 4)) * cell,
  }));
  const shape = { halfLength: 30, halfWidth: 12, cornerRadius: 3 };
  const bodies = wagons.map(() => orientBody(shape));
  // Through a gate one cell wide with a sharp turn on either side, where the long bodies cut the corners
  orderMove(motion, wagons, { x: 21 * cell, y: 10 * cell });
  const contacts = new ObstacleContacts({ w, h, cellSize: cell, walls, blocked: block });
  const at = { x: 0, y: 0 };
  let pushed = 0;
  for (let tick = 0; tick < 30 * 60; tick++) {
    ground.tick = tick;
    fields.maintain(tick);
    stepMotion(motion, 1 / 30, tick);
    wagons.forEach((i, k) => {
      const vx = motion.vx[i], vy = motion.vy[i];
      const turned = vx * vx + vy * vy > 100 ? orientBody(shape, dmath.atan2(vy, vx)) : bodies[k];
      if (contacts.settle(turned, motion.x[i], motion.y[i], at) !== 'stuck') bodies[k] = turned;
      else expect(contacts.settle(bodies[k], motion.x[i], motion.y[i], at)).not.toBe('stuck');
      if (at.x !== motion.x[i] || at.y !== motion.y[i]) pushed++;
      motion.x[i] = at.x;
      motion.y[i] = at.y;
    });
  }
  expect(pushed).toBeGreaterThan(0);
  expect(wagons.every(i => motion.state[i] === MOVE_HOME)).toBe(true);
});

it('measures the reach from a body to a rectangle', () => {
  const nose = orientBody({ halfLength: 12, halfWidth: 4, forwardOffset: 3 });
  // The front is 15 ahead of the pivot
  expect(bodyRectGap(nose, 50, 90, 80, 80, 100, 100)).toBeCloseTo(15);
  expect(bodyRectGap(nose, 65, 90, 80, 80, 100, 100)).toBeCloseTo(0);
  expect(bodyRectGap(nose, 70, 90, 80, 80, 100, 100)).toBeCloseTo(-5);
  expect(bodyRectGap(disc, 76, 77, 80, 80, 100, 100)).toBeCloseTo(2);
  const turned = orientBody({ halfLength: 5, halfWidth: 5 }, Math.PI / 4);
  expect(bodyRectGap(turned, 70, 90, 80, 80, 100, 100)).toBeCloseTo(10 - 5 * Math.SQRT2);
});

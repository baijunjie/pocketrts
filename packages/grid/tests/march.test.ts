import { describe, expect, it } from 'vitest';
import { Hasher } from '@pocketrts/determinism';
import {
  createMarch, DEFAULT_MARCH_RULES, FlowFields, FOLLOW_APART, FOLLOW_SLOT, FOLLOW_SQUEEZE, GridGround, lineFormation, MARCH_FOLLOW,
  MARCH_POINT, MARCH_SLOT, marchFollow, marchRules, marchSlot, marchTrailAt, MEMBER_ENGAGED, MEMBER_FREE, MEMBER_OPPOSED, MEMBER_OUT,
  rerouteMarch, STEER, STEER_APART, STEER_IDLE, STEER_KEEP, STEER_LEAVE, STEER_PUSH, steerMember, updateMarches,
  type Formation, type FormationOptions, type FormationUnit, type March, type MarchGround, type MarchMembers, type MarchRules,
} from '../src/index.js';
import { CHOKE, chokeAt } from '../src/marchChoke.js';
import { plain, type TestGrid } from './helpers.js';

const CELL = 32, N = 60, DT = 1 / 30;
const M: MarchRules = DEFAULT_MARCH_RULES;
const mid = (c: number): number => (c + 0.5) * CELL;
const soldier: FormationUnit = { row: 0, radius: 6, speed: 90 };
const FOLLOW = MARCH_FOLLOW, SLOT = MARCH_SLOT, TP = MARCH_POINT, trailAt = marchTrailAt;

/** A vertical wall at column `x`, open only at the rows `gap`. */
function gate(x: number, gap: number[]): TestGrid {
  const cells: number[][] = [];
  for (let y = 1; y < N - 1; y++) if (!gap.includes(y)) cells.push([x, y]);
  return plain(N, cells);
}

/**
 * A small game around the march system: `count` soldiers standing in a block round (x, y), ordered to (tx, ty). Each
 * step the members move as `steerMember` says (straight for their spot once they leave, along the flow field when on
 * their own), never into a blocked cell.
 */
class Game {
  readonly ground: GridGround;
  /** The ground the march system is given: `ground`, unless a test wraps it. */
  gr: MarchGround;
  readonly M: MarchRules;
  readonly unit: FormationUnit;
  readonly ff: FlowFields;
  readonly marches: March[] = [];
  readonly ux: Float64Array;
  readonly uy: Float64Array;
  readonly grp: Int16Array;
  readonly spotX: Float64Array;
  readonly spotY: Float64Array;
  readonly apart: Uint8Array;
  readonly state: Uint8Array;
  /** Members that do not move (held back by the test). */
  readonly held: Uint8Array;
  readonly members: MarchMembers;
  readonly modes: number[] = [];
  f!: Formation;
  g!: March;
  tick = 0;
  left: number[] = [];

  /** @param scale The size of the world: 1 is cells of 32; everything (positions, radii, speeds, rules) is multiplied by it. */
  constructor(readonly grid: TestGrid, readonly count: number, x: number, y: number, readonly scale = 1, rules: Partial<MarchRules> = {}) {
    this.ff = new FlowFields(N, N, [grid]);
    this.ground = this.gr = new GridGround({ w: N, h: N, cellSize: CELL * scale, block: grid.block, fields: this.ff });
    this.M = scale === 1 ? { ...M, ...rules } : marchRules(scale, rules);
    this.unit = { row: 0, radius: 6 * scale, speed: 90 * scale };
    x *= scale;
    y *= scale;
    const n = count;
    this.ux = new Float64Array(n);
    this.uy = new Float64Array(n);
    this.grp = new Int16Array(n).fill(-1);
    this.spotX = new Float64Array(n);
    this.spotY = new Float64Array(n);
    this.apart = new Uint8Array(n);
    this.state = new Uint8Array(n);
    this.held = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      this.ux[i] = x + ((i % 8) - 3.5) * 14 * scale;
      this.uy[i] = y + (((i / 8) | 0) - 2) * 14 * scale;
    }
    this.members = {
      n,
      alive: () => true,
      march: i => this.grp[i],
      leave: i => {
        this.grp[i] = -1;
        this.left.push(i);
      },
      x: i => this.ux[i],
      y: i => this.uy[i],
      row: i => this.f.row[i],
      col: i => this.f.col[i],
      lateral: i => this.f.fl[i],
      apart: i => this.apart[i] !== 0,
      state: i => this.state[i],
    };
  }

  centre(): [number, number] {
    let x = 0, y = 0;
    for (let i = 0; i < this.count; i++) {
      x += this.ux[i];
      y += this.uy[i];
    }
    return [x / this.count, y / this.count];
  }

  /** @param shape Formation options instead of the line's (lengths for a world of scale 1). */
  order(tx: number, ty: number, hold = false, shape: Partial<FormationOptions> = {}): March {
    const s = this.scale;
    tx *= s;
    ty *= s;
    const [mx, my] = this.centre();
    const l = Math.hypot(tx - mx, ty - my);
    const fx = (tx - mx) / l, fy = (ty - my) / l;
    const units = Array<FormationUnit>(this.count).fill(this.unit);
    this.f = lineFormation(units, tx, ty, fx, fy, units.map((_, i) => ({ x: this.ux[i], y: this.uy[i] })), { ...shape, gap: (shape.gap ?? 3) * s, minWidth: 48 * s });
    this.spotX.set(this.f.sx);
    this.spotY.set(this.f.sy);
    this.ground.tick = this.tick;
    this.g = createMarch(this.marches, this.gr, this.M, {
      layer: 0, x: mx, y: my, destX: tx, destY: ty, destCell: this.ground.cellAt(tx, ty), speed: 55 * s, run: 90 * s, hold, fx, fy, formation: this.f,
    });
    this.grp.fill(this.g.id);
    return this.g;
  }

  private move(i: number, x: number, y: number, sp: number): void {
    const dx = x - this.ux[i], dy = y - this.uy[i], d = Math.hypot(dx, dy);
    if (d < 1e-6) return;
    const s = Math.min(sp, d), nx = this.ux[i] + (dx / d) * s, ny = this.uy[i] + (dy / d) * s;
    const open = (x: number, y: number): boolean => !this.grid.block[this.ground.cellAt(x, y)];
    // Blocked: slide along the obstacle
    if (open(nx, ny)) {
      this.ux[i] = nx;
      this.uy[i] = ny;
    } else if (open(nx, this.uy[i])) this.ux[i] = nx;
    else if (open(this.ux[i], ny)) this.uy[i] = ny;
  }

  private own(i: number, sp: number): void {
    if (!this.ground.lineBlocked(this.ux[i], this.uy[i], this.spotX[i], this.spotY[i])) {
      this.move(i, this.spotX[i], this.spotY[i], sp);
      return;
    }
    const c = this.ground.cellAt(this.ux[i], this.uy[i]);
    const d = this.ground.field(this.g.destCell).dirs[c];
    if (d < 8) this.move(i, mid((c % N) + [1, 1, 0, -1, -1, -1, 0, 1][d]) * this.scale, mid(((c / N) | 0) + [0, 1, 1, 1, 0, -1, -1, -1][d]) * this.scale, sp);
  }

  step(): void {
    this.tick++;
    this.ground.tick = this.tick;
    this.ff.maintain(this.tick);
    updateMarches(this.marches, () => this.gr, this.members, this.M, DT, this.tick);
    this.modes.length = 0;
    const run = 90 * this.scale;
    for (let i = 0; i < this.count; i++) {
      this.apart[i] = 0;
      if (this.held[i]) continue;
      if (this.grp[i] < 0) {
        this.own(i, run * DT);
        continue;
      }
      const what = steerMember(this.gr, this.marches[this.grp[i]], this.M, this.f.row[i], this.f.col[i], this.f.fl[i],
        this.ux[i], this.uy[i], this.spotX[i], this.spotY[i], run, run, (this.state[i] & MEMBER_FREE) !== 0);
      this.modes.push(what);
      this.apart[i] = STEER.apart ? 1 : 0;
      if (what === STEER_LEAVE) this.grp[i] = -1;
      else if (what === STEER_KEEP) this.move(i, this.ux[i] + STEER.vx, this.uy[i] + STEER.vy, Math.hypot(STEER.vx, STEER.vy) * DT);
      else if (what === STEER_APART || what === STEER_PUSH) this.own(i, STEER.speed * DT);
    }
  }

  run(steps: number, each?: () => void): void {
    for (let k = 0; k < steps; k++) {
      this.step();
      each?.();
    }
  }
}

describe('chokeAt', () => {
  /** As `createMarch` sets it up for members of radius 6. */
  const march = (width: number, rules: MarchRules): March => ({ width, open: rules.flank ? width + 6 : width / 2 + 6 }) as March;
  const at = (grid: TestGrid, x: number, y: number, tx: number, ty: number, width = 200, rules = M): typeof CHOKE => {
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
    chokeAt(gr, march(width, rules), rules, x, y, tx, ty);
    return CHOKE;
  };

  it('measures a gate across the route: the widths to each jamb less the clearance, the cross-section along the wall', () => {
    const c = at(gate(30, [28, 29, 30]), mid(30), mid(29), 1, 0);
    expect(c.has).toBe(1);
    // The gate is three cells wide; from its middle, one and a half cells to each side
    expect(c.L).toBeCloseTo(1.5 * CELL - M.chokePad, 6);
    expect(c.R).toBeCloseTo(1.5 * CELL - M.chokePad, 6);
    // Travelling east, the right-hand side is +y
    expect([c.ax, c.ay]).toEqual([0, 1]);
  });

  it('orients a supplied cross-section in both directions, including an open side or a local fallback', () => {
    const game = new Game(gate(30, [29]), 40, mid(10), mid(29));
    const gr = game.gr, g = march(200, M);
    const section = { axisX: 0.6, axisY: 0.8, negative: 10, positive: 40 };
    gr.crossSection = x => x >= mid(30) ? section : undefined;
    chokeAt(gr, g, M, mid(30), mid(29), 0.8, -0.6);
    expect(CHOKE).toEqual({ L: 9, R: 39, ax: 0.6, ay: 0.8, has: 1 });
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect(CHOKE).toEqual({ L: 39, R: 9, ax: -0.6, ay: -0.8, has: 1 });
    section.negative = Infinity;
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect([CHOKE.L, CHOKE.R, CHOKE.has]).toEqual([39, 206, 0]);
    section.positive = Infinity;
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect(CHOKE).toEqual({ L: g.open, R: g.open, ax: 0, ay: 0, has: 0 });
    chokeAt(gr, g, M, mid(10), mid(29), 1, 0);
    expect(CHOKE).toEqual({ L: g.open, R: g.open, ax: 0, ay: 0, has: 0 });
  });

  it('is not a narrow place with an obstacle on one side only, or one that leaves the wing tip free', () => {
    const oneSide: number[][] = [];
    for (let x = 1; x < N - 1; x++) oneSide.push([x, 27]);
    const c = at(plain(N, oneSide), mid(30), mid(29), 1, 0);
    expect(c.has).toBe(0);
    expect([c.L, c.R]).toEqual([106, 106]);
    // A single boulder on each side: the wings pass round them
    expect(at(plain(N, [[30, 27], [30, 31]]), mid(30), mid(29), 1, 0).has).toBe(0);
  });

  it('with flank, an obstacle on one side counts on that side, and thin walls on both sides narrow the way', () => {
    const flank = { ...M, flank: true };
    const oneSide: number[][] = [];
    for (let x = 1; x < N - 1; x++) oneSide.push([x, 27]);
    // Travelling east one and a half cells below the wall: it is on the left
    const c = at(plain(N, oneSide), mid(30), mid(29), 1, 0, 200, flank);
    expect(c.has).toBe(0);
    expect(c.L).toBeCloseTo(1.5 * CELL - M.chokePad, 6);
    expect(c.R).toBe(206);
    // On a solid cell nothing is measured
    expect({ ...at(plain(N, oneSide), mid(30), mid(27), 1, 0, 200, flank) }).toEqual({ L: 206, R: 206, ax: 0, ay: 0, has: 0 });
    // One-cell walls three cells apart, and a column 400 wide: too thin to block a wing, so no narrow place without flank
    const thin = oneSide.concat(oneSide.map(([x]) => [x, 31]));
    expect(at(plain(N, thin), mid(30), mid(29), 1, 0, 400).has).toBe(0);
    const d = at(plain(N, thin), mid(30), mid(29), 1, 0, 400, flank);
    expect([d.L, d.R]).toEqual([1.5 * CELL - M.chokePad, 1.5 * CELL - M.chokePad]);
  });

  it('with flank, a long thin wall blocks its wing like a thick one, and a boulder still does not', () => {
    const flank = { ...M, flank: true };
    // A corridor five cells (160) wide between one-cell walls, and a column 250 wide: each wing reaches 45 past the
    // wall, further than the wall is thick
    const walls: number[][] = [];
    for (let x = 1; x < N - 1; x++) walls.push([x, 26], [x, 32]);
    // Without flank the walls do not count across the corridor; they do along the diagonal, where they are thick
    // enough: the corridor passes for 226 wide, the length of the diagonal across it
    const c = at(plain(N, walls), mid(30), mid(29), 1, 0, 250);
    expect([c.has, c.ax, c.ay]).toEqual([1, Math.SQRT1_2, Math.SQRT1_2]);
    expect(c.L + c.R).toBeCloseTo(160 * Math.SQRT2 - 2 * M.chokePad, 6);
    // With flank the cross-section is the corridor's own
    const d = at(plain(N, walls), mid(30), mid(29), 1, 0, 250, flank);
    expect({ ...d }).toEqual({ L: 80 - M.chokePad, R: 80 - M.chokePad, ax: 0, ay: 1, has: 1 });
    // Walls that end near the point still count; a stretch shorter than half the column's width is a boulder
    const run = (len: number): number[][] => Array.from({ length: len }, (_, k) => [[30 + k, 26], [30 + k, 32]]).flat();
    expect(at(plain(N, run(5)), mid(30), mid(29), 1, 0, 250, flank).has).toBe(1);
    expect(at(plain(N, run(3)), mid(30), mid(29), 1, 0, 250, flank).has).toBe(0);
    expect(at(plain(N, run(1)), mid(30), mid(29), 1, 0, 250, flank).has).toBe(0);
  });

  it('a place as wide as the column is not narrow', () => {
    expect(at(gate(30, [26, 27, 28, 29, 30, 31, 32]), mid(30), mid(29), 1, 0).has).toBe(0);
    expect(at(gate(30, [26, 27, 28, 29, 30, 31, 32]), mid(30), mid(29), 1, 0, 400).has).toBe(1);
  });
});

describe('createMarch', () => {
  it('forms the column up round the centre, heading for the goal, and reuses a march that is no longer alive', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    expect([g.id, g.alive, g.arrived, g.layer, g.n]).toEqual([0, true, false, 0, 40]);
    expect([g.hx, g.hy]).toEqual([1, 0]);
    // The front rank stands half the column's depth ahead of the centre
    const [mx, my] = game.centre();
    expect(g.x).toBeCloseTo(mx + g.depth / 2, 6);
    expect(g.y).toBeCloseTo(my, 6);
    expect(g.width).toBe(game.f.width);
    // The probe has walked out its lead
    expect(g.lead).toBeCloseTo(g.ahead, 0);
    g.alive = false;
    expect(game.order(mid(50), mid(30))).toBe(g);
    expect(game.marches.length).toBe(1);
  });

  it('creates the march\'s properties in a fixed order (games hash their state in property order)', () => {
    const g = new Game(plain(N), 40, mid(10), mid(30)).order(mid(50), mid(30));
    expect(Object.keys(g)).toEqual([
      'id', 'trail', 'rowA', 'rowW', 'rowD', 'rowSp', 'rowRad', 'rowRun', 'rowB', 'rowLen', 'rowE', 'rowK',
      'alive', 'layer', 'destX', 'destY', 'destCell', 'speed', 'run', 'hold', 'engaged', 'free', 'cEngaged', 'cFree', 'cOpposed', 'fx', 'fy',
      'arrived', 'blocked', 'loose', 'opposedT', 'n', 'cnt', 'lagSum', 'lagApart', 'over', 'sx', 'sy', 'cap', 'width', 'depth', 'open', 'ahead',
      'rows', 'tail', 'tailT',
      'x', 'y', 'hx', 'hy', 'px', 'py', 'phx', 'phy', 'head', 'rec', 'v', 'lag', 'lead', 'pDone', 'pBarred', 'narrowB', 'endB', 'field',
    ]);
  });

  it('in the open the places are the formation, moved to the front rank', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    const f = game.f;
    let front = -Infinity;
    for (let i = 0; i < 40; i++) front = Math.max(front, f.fa[i]);
    for (let i = 0; i < 40; i++) {
      marchSlot(g, M, f.row[i], f.col[i], f.fl[i]);
      // Heading east: back along −x, the right-hand side is +y
      expect(SLOT.x).toBeCloseTo(g.x + f.fa[i] - front, 3);
      expect(SLOT.y).toBeCloseTo(g.y + f.fl[i], 3);
      expect([SLOT.hx, SLOT.hy]).toEqual([1, -0]);
    }
  });
});

describe('a march over open ground', () => {
  it('waits for its members to form up, marches at the group pace, arrives and lets every member go', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    // Before the first tally the lag counts as full: the front rank waits
    game.step();
    expect(g.v).toBe(0);
    let top = 0;
    game.run(1500, () => {
      top = Math.max(top, g.v);
    });
    expect(top).toBeCloseTo(55, 6);
    expect([g.arrived, g.tail]).toEqual([true, false]);
    expect([g.x, g.y]).toEqual([mid(50), mid(30)]);
    expect(Array.from(game.grp)).toEqual(Array(40).fill(-1));
    for (let i = 0; i < 40; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
    // With nobody left, the next tally ends the march
    game.run(8);
    expect(g.alive).toBe(false);
  });

  it('the front rank waits while members lag, and does not wait for a member whose place is behind it', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(200);
    expect(g.v).toBeGreaterThan(50);
    game.held.fill(1);
    game.run(200);
    // The places have moved on until the members are about `lagStop` behind: the front rank all but stands
    expect(g.v).toBeLessThan(2);
    expect(g.lag).toBeGreaterThan(M.lagStop - 5);
    game.held.fill(0);
    game.run(200);
    expect(g.v).toBeGreaterThan(50);
    // One member far ahead of its place: it stands and waits, and the column keeps its pace
    game.ux[0] += 300;
    game.run(16);
    expect(g.v).toBeGreaterThan(50);
    const x0 = game.ux[0];
    game.run(10);
    expect(game.ux[0]).toBe(x0);
  });
});

describe('a march through a gate', () => {
  const through = (fallback = false): Game => {
    const game = new Game(gate(30, [28, 29, 30]), 40, mid(10), mid(29));
    if (fallback) {
      game.gr.crossSection = () => undefined;
      game.gr.probeBlocked = () => undefined;
    }
    game.order(mid(50), mid(29));
    return game;
  };

  it('records the narrow place, folds its ranks there, and brings everybody through to their spots', () => {
    const game = through(), g = game.g;
    let stretch = 0, narrow = false, wound = false;
    game.run(2400, () => {
      narrow ||= g.narrowB < Infinity;
      wound ||= g.tail;
      for (let r = 0; r < g.rows; r++) stretch = Math.max(stretch, g.rowLen[r] / g.rowD[r]);
      for (let i = 0; i < 40; i++) expect(game.grid.block[game.ground.cellAt(game.ux[i], game.uy[i])]).toBe(0);
    });
    expect(narrow).toBe(true);
    expect(wound).toBe(false);
    // Four ranks about 150 wide through 96: stretched to about that ratio, within the limit
    expect(stretch).toBeGreaterThan(1.5);
    expect(stretch).toBeLessThanOrEqual(M.stretchMax);
    expect(g.arrived).toBe(true);
    for (let i = 0; i < 40; i++) {
      expect(game.ux[i]).toBeGreaterThan(mid(31));
      expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
    }
  });

  it('in the gate the places are within the opening, and the trail there is as wide as the gate', () => {
    const game = through(), g = game.g;
    let least = Infinity;
    game.run(2400, () => {
      for (let i = 0; i < 40; i++) {
        if (game.grp[i] < 0) continue;
        marchSlot(g, M, game.f.row[i], game.f.col[i], game.f.fl[i]);
        if (Math.abs(SLOT.x - mid(30)) < CELL / 2) {
          expect(SLOT.y).toBeGreaterThan(28 * CELL);
          expect(SLOT.y).toBeLessThan(31 * CELL);
        }
      }
      for (let b = 0; b < g.cap * M.trailStep; b += M.trailStep) {
        trailAt(g, M, b);
        if (Math.abs(TP.x - mid(30)) < M.trailStep / 2) least = Math.min(least, TP.L + TP.R);
      }
    });
    // Three cells less the clearance on each side, give or take the narrowing over half a trail step
    expect(least).toBeGreaterThanOrEqual(3 * CELL - 2 * M.chokePad - 1e-6);
    expect(least).toBeLessThan(3 * CELL + M.trailStep * M.narrowOut);
  });

  it('winds up when the goal is just behind the gate: the column keeps leading the ranks through', () => {
    const game = new Game(gate(30, [28, 29, 30]), 40, mid(10), mid(29));
    const g = game.order(mid(32), mid(29));
    let wound = false;
    game.run(2400, () => {
      wound ||= g.tail;
    });
    expect(wound).toBe(true);
    // Every member has left on its own, which ends the march
    for (let i = 0; i < 40; i++) expect(game.grp[i]).toBe(-1);
    expect([g.arrived, g.alive]).toEqual([true, false]);
  });

  it.each([false, true])('preserves the fixed gate march hash (local fallback=%s)', fallback => {
    const game = through(fallback), g = game.g;
    const h = new Hasher();
    game.run(1200, () => {
      if (game.tick % 20) return;
      for (const v of [g.x, g.y, g.hx, g.hy, g.px, g.py, g.lead, g.v, g.narrowB]) h.num(v);
      for (let i = 0; i < 40; i++) {
        h.num(game.ux[i]);
        h.num(game.uy[i]);
      }
    });
    h.typed(g.trail);
    expect(h.digest()).toBe(1000724987);
  });
});

describe('marchFollow', () => {
  it('heads for the place, closes in beside an obstacle, and gives up when the rank is out of sight', () => {
    const wall: number[][] = [];
    for (let x = 20; x <= 40; x++) wall.push([x, 27]);
    const grid = plain(N, wall);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
    const place = (y: number, l: number): void => {
      Object.assign(SLOT, { x: mid(30), y, cx: mid(30), cy: mid(29), l, half: 100 });
    };
    // In reach
    place(mid(29) + 20, 20);
    expect(marchFollow(gr, mid(29), mid(29))).toBe(FOLLOW_SLOT);
    expect([FOLLOW.x, FOLLOW.y]).toEqual([mid(30), mid(29) + 20]);
    // The place is inside the wall above: the member stands short of it, at its share of the width left
    place(mid(27), -64);
    expect(marchFollow(gr, mid(29), mid(29))).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.x).toBe(mid(30));
    expect(FOLLOW.y).toBeGreaterThan(28 * CELL);
    expect(FOLLOW.y).toBeLessThan(mid(29));
    // The member is on the other side of the wall
    expect(marchFollow(gr, mid(30), mid(25))).toBe(FOLLOW_APART);
  });
});

describe('steerMember', () => {
  it('leaves an ended march, idles while the group is loose or the member is free, keeps its place otherwise', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    const steer = (free = false): number => steerMember(game.ground, g, M, game.f.row[3], game.f.col[3], game.f.fl[3],
      game.ux[3], game.uy[3], game.spotX[3], game.spotY[3], 90, 90, free);
    expect(steer()).toBe(STEER_KEEP);
    expect(Math.hypot(STEER.vx, STEER.vy)).toBeGreaterThan(40);
    expect(steer(true)).toBe(STEER_IDLE);
    g.loose = true;
    expect(steer()).toBe(STEER_IDLE);
    g.loose = false;
    g.alive = false;
    expect(steer()).toBe(STEER_LEAVE);
  });

  it('a member behind a wall finds its own way; one ahead of its place walks on only while the group is opposed', () => {
    const wall: number[][] = [];
    for (let x = 5; x <= 40; x++) wall.push([x, 34]);
    const game = new Game(plain(N, wall), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    game.uy[5] = mid(38);
    const steer = (i: number): number => steerMember(game.ground, g, M, game.f.row[i], game.f.col[i], game.f.fl[i],
      game.ux[i], game.uy[i], game.spotX[i], game.spotY[i], 60, 90, false);
    expect(steer(5)).toBe(STEER_APART);
    expect(STEER.apart).toBe(true);
    // Its place is ahead: it runs
    expect(STEER.speed).toBe(90);
    game.ux[6] += 300;
    expect(steer(6)).toBe(STEER_KEEP);
    expect([STEER.vx, STEER.vy, STEER.set]).toEqual([0, 0, true]);
    g.opposedT = 1;
    expect(steer(6)).toBe(STEER_PUSH);
  });
});

describe('the tally', () => {
  it('takes out members that are out, and breaks ranks while enough members are engaged', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30), true);
    game.run(120);
    game.state[0] = MEMBER_OUT;
    game.run(8);
    expect(game.grp[0]).toBe(-1);
    expect(game.left).toEqual([0]);
    expect(g.n).toBe(39);
    for (let i = 1; i <= 8; i++) game.state[i] = MEMBER_ENGAGED | MEMBER_OPPOSED;
    game.run(8);
    expect([g.loose, g.cOpposed]).toEqual([true, 8]);
    expect(g.opposedT).toBe(M.opposedLinger);
    expect(g.v).toBe(0);
    game.state.fill(0, 1);
    game.run(8);
    // Formed up again where the members stand, and counting down
    expect(g.loose).toBe(false);
    expect(g.opposedT).toBeCloseTo(M.opposedLinger - 8 * DT, 9);
    game.run(1500);
    expect(g.arrived).toBe(true);
  });
});

describe('a march along a wall', () => {
  /**
   * A march along a wall: the share of places, over the whole march, that are in the wall or cut off from their
   * rank's middle by it, and the hash of the trail it leaves.
   */
  const along = (rules: MarchRules, rows = [27], count = 40): { cutOff: number; trail: number } => {
    const wall: number[][] = [];
    for (let x = 12; x <= 48; x++) for (const y of rows) wall.push([x, y]);
    const grid = plain(N, wall);
    const ff = new FlowFields(N, N, [grid]);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
    const units = Array<FormationUnit>(count).fill(soldier);
    // Heading east along the wall, one cell below it
    const f = lineFormation(units, mid(50), mid(28), 1, 0);
    const marches: March[] = [];
    const g = createMarch(marches, gr, rules, {
      layer: 0, x: mid(8), y: mid(28), destX: mid(50), destY: mid(28), destCell: gr.cellAt(mid(50), mid(28)), speed: 55, run: 90, hold: false,
      fx: 1, fy: 0, formation: f,
    });
    const members: MarchMembers = {
      n: count, alive: () => true, march: () => 0, leave: () => {}, x: i => (marchSlot(g, rules, f.row[i], f.col[i], f.fl[i]), SLOT.x),
      y: i => (marchSlot(g, rules, f.row[i], f.col[i], f.fl[i]), SLOT.y), row: i => f.row[i], col: i => f.col[i], lateral: i => f.fl[i],
      apart: () => false, state: () => 0,
    };
    let bad = 0, all = 0;
    for (let tick = 1; tick <= 900 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      // Members that are always exactly on their places: the column moves at its full pace
      updateMarches(marches, () => gr, members, rules, DT, tick);
      for (let i = 0; i < count; i++) {
        marchSlot(g, rules, f.row[i], f.col[i], f.fl[i]);
        all++;
        if (!gr.standable(SLOT.x, SLOT.y) || gr.lineBlocked(SLOT.cx, SLOT.cy, SLOT.x, SLOT.y)) bad++;
      }
    }
    expect(g.arrived).toBe(true);
    const hash = new Hasher();
    hash.typed(g.trail);
    return { cutOff: bad / all, trail: hash.digest() };
  };

  it('without flank part of every rank is cut off by the wall; with flank the ranks move over and nobody is', () => {
    expect(along(M).cutOff).toBeGreaterThan(0.2);
    const flank = along({ ...M, flank: true });
    expect(flank.cutOff).toBe(0);
    // A fixed result with flank too: the hash of the trail it leaves does not change
    expect(flank.trail).toBe(1665191510);
  });

  it('between two thin walls the ranks lie across the corridor; with flank they are as wide as it and nobody is in a wall', () => {
    // A corridor five cells (160) wide between one-cell walls, entered and left in the open, and a column wider than it
    const rows = [25, 31], count = 100;
    expect(along(M, rows, count).cutOff).toBeGreaterThan(0.1);
    expect(along({ ...M, flank: true }, rows, count).cutOff).toBe(0);
  });
});

describe('members acting on their own', () => {
  it('free members keep no place; once most are free the group breaks ranks and its front may run', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    for (let i = 0; i < 8; i++) game.state[i] = MEMBER_FREE;
    game.run(8);
    expect([g.cFree, g.loose]).toEqual([8, false]);
    expect(game.modes.filter(m => m === STEER_IDLE).length).toBe(8);
    game.state.fill(MEMBER_FREE);
    game.run(8);
    expect([g.free, g.loose]).toEqual([1, true]);
    // With everybody free the top pace is the full speed
    expect(g.v).toBeCloseTo(90, 6);
  });

  it('a front rank that does not hold keeps marching while members are engaged', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30), false);
    game.run(120);
    game.state.fill(MEMBER_ENGAGED);
    game.run(16);
    expect([g.engaged, g.loose]).toEqual([1, false]);
    expect(g.v).toBeGreaterThan(50);
  });
});

describe('the ground\'s speed factors and barred cells', () => {
  /** The front rank's speed 300 steps into a march over open ground, with part of the ground replaced. */
  const pace = (over: Partial<MarchGround>): number => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const base = game.ground;
    game.gr = new Proxy(base, { get: (o, k) => (k in over ? (over as Record<string | symbol, unknown>)[k] : Reflect.get(o, k)) });
    const g = game.order(mid(50), mid(30));
    game.run(300);
    return g.v;
  };

  it('the front rank\'s pace is the group pace times the ground, weather and heading factors', () => {
    expect(pace({})).toBeCloseTo(55, 6);
    expect(pace({ speedScale: 0.5 })).toBeCloseTo(27.5, 6);
    expect(pace({ speedAt: () => 0.8 })).toBeCloseTo(44, 6);
    // A factor of the heading moves the front rank further each step; its speed is still reported without it
    expect(pace({ headingScale: () => 1.2 })).toBeCloseTo(55, 6);
    // Ground that cannot be walked under the front rank falls back to the cell the probe walked through, then to 1
    expect(pace({ speedAt: () => 0 })).toBeCloseTo(55, 6);
  });

  it('in front of a barred cell the probe waits, the front rank closes up and the march counts as blocked', () => {
    const grid = gate(30, [28, 29, 30]);
    const game = new Game(grid, 40, mid(10), mid(29));
    const bar = [28, 29, 30].map(y => y * N + 30);
    const base = game.ground;
    let closed = true;
    game.gr = new Proxy(base, {
      get: (o, k) => (k === 'barred' ? (c: number) => closed && bar.includes(c)
        : k === 'blocked' ? (c: number) => (closed && bar.includes(c)) || base.blocked(c)
          : k === 'canStep' ? (a: number, b: number) => !(closed && bar.includes(b)) && base.canStep(a, b) : Reflect.get(o, k)),
    });
    const g = game.order(mid(50), mid(29));
    game.run(1500);
    expect([g.pBarred, g.blocked, g.arrived]).toEqual([true, true, false]);
    expect(g.x).toBeLessThan(mid(30));
    expect(game.modes.every(m => m === STEER_IDLE)).toBe(true);
    // The bar goes away: the column moves on
    closed = false;
    game.run(2400);
    expect([g.blocked, g.arrived]).toEqual([false, true]);
  });
});

describe('marchRules', () => {
  it('scales the distances and leaves the rest', () => {
    const r = marchRules(0.5, { trot: 0.9 });
    expect([r.scale, r.lagFull, r.lagStop, r.trailStep, r.chokeMin, r.lookMin, r.probePad]).toEqual([0.5, 15, 55, 6, 16, 48, 24]);
    expect([r.narrowIn, r.turn, r.stretchMax, r.leadTime, r.trot, r.flank, r.faceRoute, r.wheel, r.lookClear]).toEqual([M.narrowIn, M.turn, M.stretchMax, M.leadTime, 0.9, false, false, false, 0]);
    expect(marchRules(1)).toEqual({ ...M });
  });

  it('the same march in a world half the size is the same march at half the size', () => {
    const through = (scale: number): Game => {
      const game = new Game(gate(30, [28, 29, 30]), 40, mid(10), mid(29), scale);
      game.order(mid(50), mid(29));
      return game;
    };
    const a = through(1), b = through(0.5);
    for (let k = 0; k < 1500; k++) {
      a.step();
      b.step();
      if (k % 50) continue;
      expect(b.g.x * 2).toBeCloseTo(a.g.x, 6);
      expect(b.g.y * 2).toBeCloseTo(a.g.y, 6);
      expect(b.g.lead * 2).toBeCloseTo(a.g.lead, 6);
      for (let i = 0; i < 40; i += 7) expect(b.ux[i] * 2).toBeCloseTo(a.ux[i], 6);
    }
    expect(a.g.arrived && b.g.arrived).toBe(true);
  });
});

describe('a column wider than its corridor round a bend', () => {
  /**
   * 80 soldiers (a column about 213 wide) along a corridor five cells (160) wide that runs east, then turns south.
   * Returns how much the probe's heading lags behind the way it walks, summed over the march: radians × distance
   * (the lag at any moment is capped by `slide`, so it is the distance spent lagging that tells).
   */
  const lag = (flank: boolean): number => {
    const cells: number[][] = [];
    // Open: rows 10–14 for columns 2–44, then columns 40–44 down to row 50
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const east = y >= 10 && y <= 14 && x >= 2 && x <= 44, south = x >= 40 && x <= 44 && y >= 10 && y <= 50;
        if (!east && !south) cells.push([x, y]);
      }
    }
    const game = new Game(plain(N, cells), 80, mid(8), mid(12), 1, { flank });
    const g = game.order(mid(42), mid(46));
    let sum = 0, px = g.px, py = g.py;
    game.run(2500, () => {
      const dx = g.px - px, dy = g.py - py, d = Math.hypot(dx, dy);
      px = g.px;
      py = g.py;
      if (d < 0.5) return;
      sum += Math.acos(Math.min(1, (dx * g.phx + dy * g.phy) / d)) * d;
    });
    expect(g.arrived).toBe(true);
    return sum;
  };

  it('with flank the column turns as tightly as the corridor is wide, so its ranks stay nearer square to the way', () => {
    const plainLag = lag(false), flankLag = lag(true);
    expect(flankLag).toBeLessThan(plainLag * 0.8);
  });
});

describe('rerouteMarch', () => {
  it('keeps the column for a route that leads on, and refuses one that turns back', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(300);
    const before = [g.destX, g.destY, g.destCell, g.x, g.y, g.lead];
    expect(rerouteMarch(game.ground, g, M, mid(5), mid(30), game.ground.cellAt(mid(5), mid(30)), false, -1, 0)).toBe(false);
    expect([g.destX, g.destY, g.destCell, g.x, g.y, g.lead]).toEqual(before);
    const x = g.x, y = g.y;
    expect(rerouteMarch(game.ground, g, M, mid(45), mid(50), game.ground.cellAt(mid(45), mid(50)), false, 0, 1)).toBe(true);
    expect([g.destX, g.destY, g.fx, g.fy]).toEqual([mid(45), mid(50), 0, 1]);
    // The front rank stays where it was (to within a trail step); the probe starts again from it
    expect(Math.hypot(g.x - x, g.y - y)).toBeLessThan(M.trailStep);
    game.spotX.fill(mid(45));
    game.spotY.fill(mid(50));
    game.run(2000);
    expect(g.arrived).toBe(true);
    expect([g.x, g.y]).toEqual([mid(45), mid(50)]);
  });
});

describe('world-space probe steps', () => {
  it.each([mid(30), mid(50) - 0.2])('stays behind a gate at x=%s when it closes after the probe passes', gateX => {
    const game = new Game(plain(N), 8, mid(10), mid(29));
    let closed = false;
    game.gr.probeBlocked = (ax, _ay, bx) => closed && Math.min(ax, bx) < gateX + 0.2 && Math.max(ax, bx) >= gateX;
    game.gr.lineBlocked = (ax, ay, bx, by) => !!game.gr.probeBlocked!(ax, ay, bx, by);
    game.gr.barred = () => closed;
    const g = game.order(mid(50), mid(29));
    while (!g.pDone && g.px < gateX + M.trailStep && game.tick < 1200) game.step();
    expect(g.px).toBeGreaterThan(gateX);
    expect(g.x).toBeLessThan(gateX);
    closed = true;
    game.run(240, () => expect(g.x).toBeLessThan(gateX));
    closed = false;
    game.run(1200);
    expect(g.arrived).toBe(true);
  });

  it('waits at a subcell gate on the final step and reaches the goal after it opens', () => {
    const game = new Game(plain(N), 1, mid(10), mid(10));
    const x = mid(10), y = mid(10), goal = x + 1;
    game.ux[0] = x;
    game.uy[0] = y;
    let closed = true;
    game.gr.probeBlocked = (ax, _ay, bx) => closed && ax < x + 0.5 && bx >= x + 0.5;
    game.gr.lineBlocked = (ax, ay, bx, by) => !!game.gr.probeBlocked!(ax, ay, bx, by);
    game.gr.barred = () => closed;
    const g = game.order(goal, y);
    game.run(12);
    expect([g.pDone, g.pBarred, g.px]).toEqual([false, true, x]);
    closed = false;
    game.run(30);
    expect([g.pDone, g.pBarred, g.px]).toEqual([true, false, goal]);
  });
});

describe('a route closed behind the probe', () => {
  it('forms the column up again from the front rank and takes the other way', () => {
    const grid = gate(30, [10, 11, 12, 28, 29, 30]);
    const game = new Game(grid, 40, mid(10), mid(29));
    const g = game.order(mid(50), mid(29));
    game.run(200);
    expect(g.x).toBeLessThan(mid(29));
    for (const y of [28, 29, 30]) grid.setBlocked(30, y, true);
    game.ff.invalidate();
    game.run(4000);
    expect(g.arrived).toBe(true);
    for (let i = 0; i < 40; i++) expect(game.ux[i]).toBeGreaterThan(mid(31));
  });
});

describe('GridGround', () => {
  const grid = plain(N, [[10, 10], [11, 11]]);
  const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]), speed: c => (c === 5 * N + 5 ? 0.5 : 1) });

  it('answers the march system from the block array', () => {
    expect(gr.cellAt(mid(10), mid(12))).toBe(12 * N + 10);
    expect([gr.solid(10 * N + 10), gr.blocked(10 * N + 10), gr.solid(10 * N + 11), gr.barred()]).toEqual([true, true, false, false]);
    expect([gr.standable(mid(10), mid(10)), gr.standable(mid(12), mid(10)), gr.standable(-5, 40)]).toEqual([false, true, false]);
    expect(gr.nearestFree(10 * N + 10, 3)).not.toBe(10 * N + 10);
    expect([gr.speedAt(5 * N + 5), gr.speedAt(6 * N + 6), gr.speedAt(10 * N + 10), gr.speedScale, gr.headingScale()]).toEqual([0.5, 1, 0, 1, 1]);
  });

  it('lets no line or diagonal step pass between two diagonal obstacles', () => {
    expect(gr.lineBlocked(mid(11), mid(10), mid(10), mid(11))).toBe(true);
    expect(gr.lineBlocked(mid(12), mid(10), mid(14), mid(10))).toBe(false);
    expect(gr.lineReach(mid(8), mid(10), mid(12), mid(10))).toBeLessThan(1);
    expect(gr.canStep(10 * N + 11, 11 * N + 10)).toBe(false);
    expect(gr.canStep(10 * N + 12, 10 * N + 13)).toBe(true);
    expect(gr.canStep(13 * N + 13, 14 * N + 14)).toBe(true);
    // Only neighbours: not two cells on, and not from the end of one row to the start of the next
    expect(gr.canStep(13 * N + 13, 13 * N + 15)).toBe(false);
    expect(gr.canStep(13 * N + N - 1, 14 * N)).toBe(false);
    expect([gr.standable(N * CELL - 0.5, mid(5)), gr.standable(N * CELL, mid(5))]).toEqual([false, false]);
  });

  it('gives one cached flow field per goal cell, marked as used on its step', () => {
    gr.tick = 7;
    const f = gr.field(20 * N + 20);
    expect(gr.field(20 * N + 20)).toBe(f);
    expect([f.cell, f.lastUse, f.pending]).toEqual([20 * N + 20, 7, true]);
    gr.finish(f);
    expect(f.pending).toBe(false);
  });
});

describe('the result objects', () => {
  it('have the documented fields, and each call overwrites the last', () => {
    expect(Object.keys(SLOT)).toEqual(['x', 'y', 'hx', 'hy', 'cx', 'cy', 'b', 'l', 'half', 'v']);
    expect(Object.keys(STEER)).toEqual(['vx', 'vy', 'set', 'speed', 'apart']);
    expect(Object.keys(TP)).toEqual(['x', 'y', 'hx', 'hy', 'L', 'R', 'lx', 'ly']);
    expect([FOLLOW_SLOT, FOLLOW_SQUEEZE, FOLLOW_APART]).toEqual([0, 1, 2]);
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    marchSlot(g, M, game.f.row[0], game.f.col[0], game.f.fl[0]);
    const first = { ...SLOT };
    marchSlot(g, M, game.f.row[39], game.f.col[39], game.f.fl[39]);
    expect({ ...SLOT }).not.toEqual(first);
  });
});

describe('forming up', () => {
  it('faces the goal by default, and with faceRoute the way the route sets off', () => {
    // A wall with its only gap far to the north: the route to a goal straight east sets off north-east
    const start = (faceRoute: boolean): [number, number] => {
      const game = new Game(gate(30, [5, 6, 7]), 40, mid(12), mid(40), 1, { faceRoute });
      const g = game.order(mid(50), mid(40));
      // The trail laid out behind the front rank when forming up has the heading the column formed up with
      trailAt(g, game.M, g.lead + 100);
      return [TP.hx, TP.hy];
    };
    expect(start(false)).toEqual([1, 0]);
    const [hx, hy] = start(true);
    expect(hy).toBeLessThan(-0.7);
    expect(Math.hypot(hx, hy)).toBeCloseTo(1, 9);
    // In the open there is nothing to look along: the column faces the goal either way
    const open = new Game(plain(N), 40, mid(12), mid(40), 1, { faceRoute: true });
    const g = open.order(mid(50), mid(40));
    trailAt(g, open.M, g.lead + 100);
    expect([TP.hx, TP.hy]).toEqual([1, 0]);
  });
});

describe('forming up along the route', () => {
  /** How many places are in a wall, or cut off from their rank's middle, right after forming up. */
  const cutOff = (game: Game): number => {
    let n = 0;
    for (let i = 0; i < game.count; i++) {
      marchSlot(game.g, game.M, game.f.row[i], game.f.col[i], game.f.fl[i]);
      if (!game.ground.standable(SLOT.x, SLOT.y) || game.ground.lineBlocked(SLOT.cx, SLOT.cy, SLOT.x, SLOT.y)) n++;
    }
    return n;
  };

  it('with faceRoute every place can be walked to, where a straight column would stand across a wall', () => {
    // A deep column (aspect 0.3: twenty ranks of four, 300 deep) forms up three cells from the edge of the map,
    // heading away from it: laid out straight round the centre, its rear ranks would stand in the edge
    const form = (faceRoute: boolean): Game => {
      const game = new Game(plain(N), 80, mid(3), mid(30), 1, { faceRoute });
      game.order(mid(40), mid(30), false, { aspect: 0.3 });
      return game;
    };
    expect(cutOff(form(false))).toBeGreaterThan(10);
    const along = form(true);
    expect(cutOff(along)).toBe(0);
    // The ranks are neither stretched nor closed up, and the rear of the last one is behind the centre, as far back
    // as there was room for: clear of the edge, which is one cell wide
    const g = along.g, last = g.rows - 1;
    expect(g.rowB[last] - g.rowB[0]).toBeCloseTo(g.depth - 15, 6);
    trailAt(g, along.M, g.rowB[last] + g.rowLen[last] / 2);
    expect(TP.x).toBeGreaterThan(CELL);
    expect(TP.x).toBeLessThan(mid(3) - CELL);
    // And the column marches off and arrives
    along.run(3000);
    expect(along.g.arrived).toBe(true);
  });

  it('a goal nearer than the column is deep is reached at once', () => {
    const game = new Game(plain(N), 80, mid(20), mid(30), 1, { faceRoute: true });
    const g = game.order(mid(22), mid(30), false, { aspect: 0.3 });
    expect(g.depth).toBeGreaterThan(2 * CELL);
    expect([g.pDone, g.lead]).toEqual([true, 0]);
    game.run(600);
    expect(g.arrived).toBe(true);
    for (let i = 0; i < 80; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
  });
});

describe('wheeling round a bend', () => {
  /**
   * A line of 60 marching east, then south round the end of a wall. Returns how far the worst member is from its
   * place, at most; how short the column gets along the trail, as a share of its length in the open; and when it
   * arrives.
   */
  const round = (wheel: boolean): { worst: number; shortest: number; ticks: number } => {
    const wall: number[][] = [];
    for (let x = 1; x <= 30; x++) wall.push([x, 30]);
    const game = new Game(plain(N, wall), 60, mid(10), mid(22), 1, { flank: true, faceRoute: true, wheel });
    const g = game.order(mid(10), mid(40));
    const last = g.rows - 1, open = g.rowB[last] - g.rowB[0];
    let worst = 0, shortest = 1, ticks = 0;
    // Counted once the column has formed up and marches
    game.run(2500, () => {
      if (g.arrived) return;
      ticks++;
      if (ticks < 150) return;
      shortest = Math.min(shortest, (g.rowB[last] - g.rowB[0]) / open);
      for (let i = 0; i < 60; i++) {
        marchSlot(g, game.M, game.f.row[i], game.f.col[i], game.f.fl[i]);
        worst = Math.max(worst, Math.hypot(SLOT.x - game.ux[i], SLOT.y - game.uy[i]));
      }
    });
    expect(g.arrived).toBe(true);
    return { worst, shortest, ticks };
  };

  it('with wheel the ranks close up on the bend, and the members on the outside keep their places', () => {
    const plainRun = round(false), wheelRun = round(true);
    // Without it the column keeps its length along the trail, and the members on the outside fall behind
    expect(plainRun.shortest).toBeGreaterThan(0.99);
    expect(wheelRun.shortest).toBeLessThan(0.8);
    expect(wheelRun.worst).toBeLessThan(plainRun.worst * 0.5);
    // Only the ranks on the bend slow down: the march takes little longer
    expect(wheelRun.ticks).toBeGreaterThan(plainRun.ticks);
    expect(wheelRun.ticks).toBeLessThan(plainRun.ticks * 1.2);
  });

  it('on a straight march wheel changes nothing', () => {
    const straight = (wheel: boolean): number[] => {
      const game = new Game(plain(N), 40, mid(10), mid(30), 1, { wheel });
      const g = game.order(mid(50), mid(30));
      let ticks = 0;
      game.run(1500, () => {
        if (!g.arrived) ticks++;
      });
      return [ticks, ...game.ux, ...game.uy];
    };
    expect(straight(true)).toEqual(straight(false));
  });
});

describe('straightening a route that keeps its distance from walls', () => {
  /**
   * A wall with a gap four cells wide at its south end, and ground near walls charged for, so the route runs through
   * the middle of the gap. Returns how near the probe comes to the end of the wall on its way through.
   */
  const nearest = (lookClear: number): number => {
    const wall: number[][] = [];
    for (let y = 1; y <= 54; y++) wall.push([30, y]);
    const grid = plain(N, wall);
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        if (grid.block[grid.cell(x, y)]) continue;
        // Cells from the wall (or its end), and from the south edge of the map
        const d = Math.min(Math.max(Math.abs(x - 30), y - 54), N - 1 - y);
        if (d < 3) grid.cost[grid.cell(x, y)] = 10 + (3 - d) * 20;
      }
    }
    const game = new Game(grid, 100, mid(20), mid(40), 1, { flank: true, lookClear });
    const g = game.order(mid(40), mid(40));
    let near = Infinity;
    game.run(4000, () => {
      // The end of the wall is the south side of cell (30, 54)
      near = Math.min(near, Math.hypot(g.px - Math.max(30 * CELL, Math.min(31 * CELL, g.px)), g.py - 55 * CELL));
    });
    expect(g.arrived).toBe(true);
    return near;
  };

  it('by sight alone the probe is drawn back to the corner; with lookClear it stays out on the route', () => {
    // By sight alone it scrapes the end of the wall; with a quarter of the gap's usable width (about 110) kept clear
    // to each side it passes that far out
    expect(nearest(0)).toBeLessThan(2);
    expect(nearest(0.25)).toBeGreaterThan(24);
  });
});

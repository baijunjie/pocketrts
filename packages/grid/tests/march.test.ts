import { describe, expect, it } from 'vitest';
import { Hasher } from '@pocketrts/determinism';
import {
  createMarch, DEFAULT_MARCH_RULES, FlowFields, FOLLOW_APART, FOLLOW_SLOT, FOLLOW_SQUEEZE, GridGround, lineFormation, MARCH_FOLLOW,
  MARCH_POINT, MARCH_SLOT, marchFollow, marchRules, marchSlot, marchTrailAt, MEMBER_ENGAGED, MEMBER_FREE, MEMBER_OPPOSED, MEMBER_OUT,
  rerouteMarch, STEER, STEER_APART, STEER_IDLE, STEER_KEEP, STEER_LEAVE, STEER_PUSH, steerMember, updateMarches,
  type Formation, type FormationOptions, type FormationUnit, type March, type MarchGround, type MarchMembers, type MarchRules,
} from '../src/index.js';
import { continuesAhead } from '../src/march.js';
import { BESIDE, CHOKE, END, GAPS, besideWalk, chokeAt, endAt, endPorousWalk, gapsAt, onSolid, porousCell, porousWalk } from '../src/marchChoke.js';
import { SLOT_AHEAD, marchSlotAhead } from '../src/marchFollow.js';
import { addPoint, layTrail, PARTS, partsAt, TRAIL, usable, widthAt } from '../src/marchTrail.js';
import { plain, rankSpan, rankSpeeds, type TestGrid } from './helpers.js';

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
    this.M = marchRules(scale, rules);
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
  order(tx: number, ty: number, hold = false, shape: Partial<FormationOptions> = {}, units = Array<FormationUnit>(this.count).fill(this.unit)): March {
    const s = this.scale;
    tx *= s;
    ty *= s;
    const [mx, my] = this.centre();
    const l = Math.hypot(tx - mx, ty - my);
    const fx = (tx - mx) / l, fy = (ty - my) / l;
    this.f = lineFormation(units, tx, ty, fx, fy, units.map((_, i) => ({ x: this.ux[i], y: this.uy[i] })), { ...shape, gap: (shape.gap ?? 3) * s, minWidth: 48 * s });
    this.spotX.set(this.f.sx);
    this.spotY.set(this.f.sy);
    this.ground.tick = this.tick;
    this.g = createMarch(this.marches, this.gr, this.M, {
      layer: 0, x: mx, y: my, destX: tx, destY: ty, destCell: this.ground.cellAt(tx, ty), hold, fx, fy, formation: this.f,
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
      const what = steerMember(this.gr, this.marches[this.grp[i]], this.M, this.f.row[i], this.f.col[i],
        this.ux[i], this.uy[i], this.spotX[i], this.spotY[i], run, (this.state[i] & MEMBER_FREE) !== 0);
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
  const march = (width: number): March => ({ width, open: width + 6 }) as March;
  const at = (grid: TestGrid, x: number, y: number, tx: number, ty: number, width = 200): typeof CHOKE => {
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
    chokeAt(gr, march(width), M, x, y, tx, ty);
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
    const gr = game.gr, g = march(200);
    const section = { axisX: 0.6, axisY: 0.8, negative: 10, positive: 40 };
    gr.crossSection = x => x >= mid(30) ? section : undefined;
    chokeAt(gr, g, M, mid(30), mid(29), 0.8, -0.6);
    expect(CHOKE).toEqual({ L: 9, R: 39, ax: 0.6, ay: 0.8, has: 1, own: 1 });
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect(CHOKE).toEqual({ L: 39, R: 9, ax: -0.6, ay: -0.8, has: 1, own: 1 });
    section.negative = Infinity;
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect([CHOKE.L, CHOKE.R, CHOKE.has]).toEqual([39, 206, 0]);
    section.positive = Infinity;
    chokeAt(gr, g, M, mid(30), mid(29), -0.8, 0.6);
    expect(CHOKE).toEqual({ L: g.open, R: g.open, ax: 0, ay: 0, has: 0, own: 1 });
    chokeAt(gr, g, M, mid(10), mid(29), 1, 0);
    expect(CHOKE).toEqual({ L: g.open, R: g.open, ax: 0, ay: 0, has: 0, own: 0 });
  });

  it('an obstacle on one side counts on that side, and thin walls on both sides narrow the way', () => {
    const oneSide: number[][] = [];
    for (let x = 1; x < N - 1; x++) oneSide.push([x, 27]);
    // Travelling east one and a half cells below the wall: it is on the left
    const c = at(plain(N, oneSide), mid(30), mid(29), 1, 0, 200);
    expect(c.has).toBe(0);
    expect(c.L).toBeCloseTo(1.5 * CELL - M.chokePad, 6);
    expect(c.R).toBe(206);
    // On a solid cell nothing is measured
    expect({ ...at(plain(N, oneSide), mid(30), mid(27), 1, 0, 200) }).toEqual({ L: 206, R: 206, ax: 0, ay: 0, has: 0, own: 0 });
    // One-cell walls three cells apart, and a column 400 wide: the opening sets the width
    const thin = oneSide.concat(oneSide.map(([x]) => [x, 31]));
    const d = at(plain(N, thin), mid(30), mid(29), 1, 0, 400);
    expect([d.L, d.R]).toEqual([1.5 * CELL - M.chokePad, 1.5 * CELL - M.chokePad]);
  });

  it('stops measuring through a rock as soon as its far side proves too narrow', () => {
    const wall = Array.from({ length: N }, (_, x) => [x, 25]);
    const grid = plain(N, [...wall, [30, 27], [31, 27]]);
    const { gr } = new Game(grid, 40, mid(10), mid(29));
    const g = march(6 * CELL);
    g.destCell = grid.cell(50, 29);
    g.field = gr.field(g.destCell);
    gr.finish(g.field);
    const left = () => {
      chokeAt(gr, g, M, mid(30), mid(29), 1, 0);
      return CHOKE.L;
    };
    const near = 1.5 * CELL - M.chokePad, far = 3.5 * CELL - M.chokePad;
    porousWalk(gr, g);
    try {
      expect(left()).toBeCloseTo(far, 9);
      // The same obstacle, met at its other cell. The one-cell gap cannot carry a block.
      gapsAt(gr, g, M, mid(31), mid(29), 0, -1, 1, 0, g.width);
      expect(GAPS.n).toBe(1);
      expect(GAPS.id[0]).toBe(grid.cell(30, 27));
      expect(GAPS.free[0]).toBe(0);
      expect(left()).toBe(near);
      g.field = null;
      expect(left()).toBeCloseTo(far, 9);
    } finally {
      endPorousWalk();
    }
    // A wall extension between walks need not change the march or its goal.
    grid.setBlocked(31, 26, true);
    expect(left()).toBe(near);
  });

  it('a long thin wall blocks its wing like a thick one, and a short stretch of wall is porous ground', () => {
    // A corridor five cells (160) wide between one-cell walls, and a column 250 wide: each wing reaches 45 past the
    // wall, further than the wall is thick
    const walls: number[][] = [];
    for (let x = 1; x < N - 1; x++) walls.push([x, 26], [x, 32]);
    const d = at(plain(N, walls), mid(30), mid(29), 1, 0, 250);
    expect({ ...d }).toEqual({ L: 80 - M.chokePad, R: 80 - M.chokePad, ax: 0, ay: 1, has: 1, own: 0 });
    // Walls that end near the point still count, as long as they are as long as the column is wide (250: eight
    // cells). A shorter stretch stands alone like a boulder, which the column passes on both sides
    const run = (len: number, x = 30): number[][] => Array.from({ length: len }, (_, k) => [[x + k, 26], [x + k, 32]]).flat();
    expect(at(plain(N, run(8)), mid(30), mid(29), 1, 0, 250).has).toBe(1);
    expect(at(plain(N, run(7)), mid(30), mid(29), 1, 0, 250).has).toBe(0);
    expect(at(plain(N, run(1)), mid(30), mid(29), 1, 0, 250).has).toBe(0);
    // Short pieces in a row (the wall between gates that lie close together, a row of posts) are porous like the
    // same piece on its own: the lane lies over them and the column goes through the gaps side by side
    const ground = (cells: number[][]): GridGround => {
      const grid = plain(N, cells);
      return new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
    };
    const posts = [0, 1, 2, 3].flatMap(k => run(2, 26 + 3 * k));
    expect(porousCell(ground(posts), march(250), 29, 26)).toBe(true);
    expect(porousCell(ground(run(2, 29)), march(250), 29, 26)).toBe(true);
    // What is porous goes by the column's width: an obstacle narrower than the column lies under its lane (the
    // members whose places it takes step round it, each by the side nearest it); one as wide or wider bounds the
    // lane, and the column goes round it or through the gap beside it as a whole
    expect(porousCell(ground(run(7, 29)), march(250), 29, 26)).toBe(true);
    expect(porousCell(ground(run(8, 29)), march(250), 29, 26)).toBe(false);
    expect(porousCell(ground(run(3, 29)), march(100), 29, 26)).toBe(true);
    expect(porousCell(ground(run(4, 29)), march(100), 29, 26)).toBe(false);
    const rock = [0, 1, 2, 3].flatMap(x => [0, 1, 2, 3].map(y => [40 + x, 10 + y]));
    expect(porousCell(ground(rock), march(250), 41, 11)).toBe(true);
    expect(porousCell(ground(rock), march(100), 41, 11)).toBe(false);
    expect(porousCell(ground(rock.filter(c => c[0] < 43 && c[1] < 13)), march(100), 41, 11)).toBe(true);
    // (a single tree is porous for the narrowest column too)
    expect(porousCell(ground(run(1, 29)), march(20), 29, 26)).toBe(true);
    expect(porousCell(ground(run(2, 29)), march(20), 29, 26)).toBe(false);
  });

  it('a point on a solid cell measures nothing', () => {
    // Inside a wall, crossing it at an angle: rays from a solid cell read 0 both ways, which is not a narrow place
    // of no width
    const c = at(gate(30, [28, 29, 30]), mid(30), mid(15), 0.6, 0.8);
    expect(c.has).toBe(0);
    expect([c.L, c.R]).toEqual([206, 206]);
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
      'id', 'trail', 'holes', 'rowA', 'rowW', 'rowD', 'rowSp', 'rowN', 'rowRad', 'rowRun', 'rowStart', 'rowClass', 'runAt', 'runN', 'runRun', 'blockRun', 'blockK', 'blockAt', 'order', 'flowAt', 'flowFile',
      'mLat', 'mKind', 'mRank', 'mRun', 'mB', 'mT', 'mX', 'mY', 'mHx', 'mHy', 'mCx', 'mCy', 'mHalf', 'mLag', 'mNear', 'mHome', 'mSpotX', 'mSpotY', 'mVx', 'mVy', 'mSlow', 'mWait', 'mStood', 'mBlock', 'mMember', 'mEmpty',
      'alive', 'layer', 'destX', 'destY', 'destCell', 'speed', 'hold', 'engaged', 'free', 'cEngaged', 'cFree', 'cOpposed', 'fx', 'fy',
      'arrived', 'blocked', 'loose', 'opposedT', 'n', 'cnt', 'sx', 'sy', 'cap', 'width', 'turnWidth', 'departure', 'wide', 'depth', 'open',
      'ahead', 'rows', 'runs', 'blocks', 'tail', 'gather', 'deploy', 'laid', 'rear', 'vMax', 'squeeze', 'flow', 'flowAlong', 'probeIn', 'pace', 'drawn', 'ease', 'cEase', 'split', 'splitLag', 'odo', 'odoWide', 'laidOdo',
      'x', 'y', 'hx', 'hy', 'px', 'py', 'phx', 'phy', 'head', 'rec', 'v', 'lead', 'pDone', 'pBarred', 'narrowB', 'endB', 'past', 'windUp', 'field',
    ]);
  });

  it('keeps even the smallest rank finite when the trail samples are farther apart than its reach', () => {
    const walls: number[][] = [];
    for (let y = 1; y < 48; y++) walls.push([28, y], [40, y]);
    for (let y = 12; y < N - 1; y++) walls.push([34, y]);
    const units = Array<FormationUnit>(32).fill(soldier);
    units.push(...Array<FormationUnit>(2).fill({ row: 1, radius: 1, speed: 30 }));
    const game = new Game(plain(N, walls), units.length, mid(16), mid(30));
    const g = game.order(mid(45), mid(30), false, { gap: 0, aspect: 40 }, units);
    expect(g.turnWidth).toBe(M.lookMin);
    expect(g.mB.every(Number.isFinite)).toBe(true);
    expect(g.mX.every(Number.isFinite)).toBe(true);
    expect(g.mY.every(Number.isFinite)).toBe(true);
  });

  it('in the open the places are the formation, moved to the front rank', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    const f = game.f;
    let front = -Infinity;
    for (let i = 0; i < 40; i++) front = Math.max(front, f.fa[i]);
    for (let i = 0; i < 40; i++) {
      marchSlot(g, f.row[i], f.col[i]);
      // Heading east: back along −x, the right-hand side is +y
      expect(SLOT.x).toBeCloseTo(g.x + f.fa[i] - front, 3);
      expect(SLOT.y).toBeCloseTo(g.y + f.fl[i], 3);
      expect([SLOT.hx, SLOT.hy]).toEqual([1, -0]);
    }
  });
});

describe('a folded column in the open', () => {
  it('marches the unit classes that share ranks one behind the other, each a solid block of its own', () => {
    // One rank class, two unit classes side by side in every rank of the formation
    const units = [...Array<FormationUnit>(110).fill({ row: 0, kind: 3, radius: 6, speed: 90 }), ...Array<FormationUnit>(70).fill({ row: 0, kind: 5, radius: 6, speed: 90 })];
    const game = new Game(plain(N), units.length, mid(8), mid(30), 1, { widthMax: 240 });
    const g = game.order(mid(52), mid(30), false, {}, units);
    expect(g.wide).toBeGreaterThan(g.width);
    for (let r = 0; r < g.rows - 1; r++) {
      const kinds = Array.from(g.mKind.subarray(g.rowStart[r], g.rowStart[r + 1]));
      expect(new Set(kinds).size).toBe(2);
      expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
    }
    // Two runs to a rank, the first unit class's first, and a block for each unit class
    expect(g.runs).toBe(2 * g.rows);
    expect(g.blocks).toBe(2);
    expect(g.mKind[g.runAt[0]]).toBe(3);
    expect(g.mKind[g.runAt[g.blockRun[1]]]).toBe(5);
    for (let t = 0; t < 240; t++) game.step();
    const K = g.blockK[0], d = g.rowD[0];
    for (const [kind, n] of [[3, 110], [5, 70]]) {
      const rows = new Map<number, number>();
      for (let i = 0; i < g.rowStart[g.rows]; i++) if (g.mKind[i] === kind) rows.set(Math.round(g.mB[i] * 1e6), (rows.get(Math.round(g.mB[i] * 1e6)) ?? 0) + 1);
      const counts = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
      // Full rows, and one short row at the rear
      expect(counts.length).toBe(Math.ceil(n / K));
      counts.forEach((c, q) => expect(c).toBe(q < counts.length - 1 ? K : n - (counts.length - 1) * K));
    }
    // The second block a row spacing behind the first
    let rear = -Infinity, head = Infinity;
    for (let i = 0; i < g.rowStart[g.rows]; i++) {
      if (g.mKind[i] === 3) rear = Math.max(rear, g.mB[i]);
      else head = Math.min(head, g.mB[i]);
    }
    expect(head - rear).toBeCloseTo(d, 6);
    // At the goal every member stands on its spot in the formation, the two unit classes side by side again
    game.run(1500);
    for (let i = 0; i < units.length; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
  });

  it('marches each kind of rank as one solid block: full rows, and a last row closed up in the middle', () => {
    // Two rank classes of different sizes, in a formation wider than the column marches, ordered far enough to form
    // up folded
    const units = [...Array<FormationUnit>(200).fill({ row: 0, radius: 6, speed: 90 }), ...Array<FormationUnit>(63).fill({ row: 1, radius: 9, speed: 90 })];
    const game = new Game(plain(N), units.length, mid(8), mid(30), 1, { widthMax: 240 });
    const g = game.order(mid(52), mid(30), false, {}, units);
    expect(g.wide).toBeGreaterThan(g.width);
    // (until the whole column has narrowed from its formation to the marching width)
    for (let t = 0; t < 240; t++) game.step();
    let blocks = 0;
    for (let r0 = 0, r1 = 0; r0 < g.rows; r0 = r1) {
      for (r1 = r0 + 1; r1 < g.rows && g.rowRad[r1] === g.rowRad[r0]; r1++);
      const K = g.blockK[blocks], sp = g.rowSp[r0], n = g.rowStart[r1] - g.rowStart[r0];
      // Several ranks, each folded, none a whole number of rows
      expect(r1 - r0).toBeGreaterThan(1);
      expect(g.rowN[r0]).toBeGreaterThan(K);
      expect(g.rowN[r0] % K).toBeGreaterThan(0);
      // The block's places by row, from the front: how far across the trail each stands
      const rows = new Map<number, number[]>();
      for (let i = g.rowStart[r0]; i < g.rowStart[r1]; i++) {
        const b = Math.round(g.mB[i] * 1e6);
        rows.set(b, [...(rows.get(b) ?? []), g.mT[i]]);
      }
      const byRow = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1].sort((a, b) => a - b));
      expect(byRow.length).toBe(Math.ceil(n / K));
      byRow.forEach((row, q) => {
        // Every row is full but the last
        expect(row.length).toBe(q < byRow.length - 1 ? K : n - (byRow.length - 1) * K);
        // Its places stand a spacing apart with none missing between them, about the middle of the column
        for (let c = 1; c < row.length; c++) expect(row[c] - row[c - 1]).toBeCloseTo(sp, 6);
        expect(row[0] + row[row.length - 1]).toBeCloseTo(0, 6);
      });
      expect(byRow[byRow.length - 1].length).toBeLessThan(K);
      blocks++;
    }
    expect(blocks).toBe(2);
  });
});

describe('a march over open ground', () => {
  it('sets off from rest at once, marches at its slowest member\'s full speed, arrives and lets every member go', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    expect(g.speed).toBe(90);
    game.step();
    expect(g.v).toBeGreaterThan(0);
    expect(g.v).toBeLessThan(10);
    let top = 0;
    game.run(1500, () => {
      top = Math.max(top, g.v);
    });
    expect(top).toBeGreaterThan(89);
    expect(top).toBeLessThan(91);
    expect([g.arrived, g.tail]).toEqual([true, false]);
    expect([g.x, g.y]).toEqual([mid(50), mid(30)]);
    expect(Array.from(game.grp)).toEqual(Array(40).fill(-1));
    for (let i = 0; i < 40; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
    // With nobody left, the next tally ends the march
    game.run(8);
    expect(g.alive).toBe(false);
  });

  it('the front rank does not wait for members left behind, and a member ahead walks back', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(60);
    expect(g.v).toBeGreaterThan(50);
    game.held.fill(1);
    game.run(30);
    // The members stand, the places move on at the march pace
    expect(g.v).toBeGreaterThan(50);
    game.held.fill(0);
    game.run(60);
    expect(g.v).toBeGreaterThan(50);
    // One member overshoots its place while the rest of the column keeps pace.
    game.ux[0] += 300;
    game.run(16);
    expect(g.v).toBeGreaterThan(50);
    const x0 = game.ux[0];
    game.run(10);
    expect(game.ux[0]).toBeLessThan(x0 - 20);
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
      for (let r = 0; r < g.rows; r++) {
        const fold = rankSpan(g, r).len / g.rowD[r];
        stretch = Math.max(stretch, fold);
        // No further than the rank folds at most: single file
        expect(fold).toBeLessThanOrEqual(g.rowN[r] + 1e-9);
      }
      for (let i = 0; i < 40; i++) expect(game.grid.block[game.ground.cellAt(game.ux[i], game.uy[i])]).toBe(0);
    });
    expect(narrow).toBe(true);
    // (the front rank stands on its line while the ranks behind come up to theirs)
    expect(wound).toBe(true);
    // Four ranks about 150 wide through 96: stretched to about that ratio
    expect(stretch).toBeGreaterThan(1.5);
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
        marchSlot(g, game.f.row[i], game.f.col[i]);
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
    // (a member following its place past an obstacle keeps clear of it by its rank's largest radius and a little more,
    // and steps aside by as little as the obstacle a cell on the way its place moves asks)
    // Both ground-query paths look ahead across the full span of the rank as it narrows.
    expect(h.digest()).toBe(2686566875);
  });
});

describe('a column whose rows are not a power of two files wide, through a long passage', () => {
  /** A passage three cells wide and 24 long across the map. */
  const passage = (): TestGrid => {
    const cells: number[][] = [];
    for (let x = 20; x < 44; x++) for (let y = 1; y < N - 1; y++) if (y < 28 || y > 30) cells.push([x, y]);
    return plain(N, cells);
  };
  const rider: FormationUnit = { row: 0, radius: 9, speed: 90 };

  it('files through with no depth left empty: twelve files in the open, rows of four a spacing apart in the passage', () => {
    const game = new Game(passage(), 72, mid(8), mid(29), 1, { widthMax: 240 });
    const g = game.order(mid(54), mid(29), false, {}, Array<FormationUnit>(72).fill(rider));
    expect(g.blockK[0]).toBe(12);
    const d = g.rowD[0], inside: number[] = [];
    let seen = false;
    game.run(1500, () => {
      inside.length = 0;
      for (let i = 0; i < 72; i++) if (g.mX[i] > 20 * CELL && g.mX[i] < 44 * CELL) inside.push(g.mB[i]);
      if (inside.length < 72) return;
      seen = true;
      inside.sort((a, b) => a - b);
      // 72 places four abreast are 18 rows: as long as that, and no row missing among them (laid out as lines of
      // eight and four with the four taken for eight, every third row would be followed by an empty one: 24 rows)
      expect((inside[71] - inside[0]) / d).toBeLessThan(19);
      for (let k = 1; k < 72; k++) expect((inside[k] - inside[k - 1]) / d).toBeLessThan(1.2);
    });
    expect(seen).toBe(true);
  });
});

describe('a column narrowing towards a gate and widening behind it', () => {
  /**
   * `count` units of radius `radius`, in one rank class, through a gate three cells wide: over the places within five
   * cells of the gate, the mean distance from a place to its four nearest ÷ the spacing (`loose`) and the least
   * distance between two places ÷ the units' diameter (`least`), and the same mean over the column marching in the
   * open before it comes to the gate (`open`).
   */
  const funnel = (count: number, radius: number): { files: number; loose: number; open: number; least: number } => {
    const game = new Game(gate(30, [28, 29, 30]), count, mid(8), mid(29), 1, { widthMax: 240 });
    const g = game.order(mid(52), mid(29), false, {}, Array<FormationUnit>(count).fill({ row: 0, radius, speed: 90 }));
    const sp = g.rowSp[0], near = [0, 0, 0, 0];
    let sum = 0, n = 0, openSum = 0, openN = 0, least = Infinity;
    game.run(1500, () => {
      if (game.tick % 5 || g.arrived) return;
      const head = Math.max(...g.mX.subarray(0, count));
      for (let i = 0; i < count; i++) {
        const far = Math.abs(g.mX[i] - mid(30)), inFunnel = far < 5 * CELL;
        // (in the open: the whole column still short of the funnel)
        if (!inFunnel && !(head < mid(30) - 6 * CELL && game.tick > 30)) continue;
        near.fill(Infinity);
        for (let j = 0; j < count; j++) {
          if (j === i) continue;
          const d = Math.hypot(g.mX[j] - g.mX[i], g.mY[j] - g.mY[i]);
          if (d >= near[3]) continue;
          let k = 3;
          for (; k > 0 && near[k - 1] > d; k--) near[k] = near[k - 1];
          near[k] = d;
        }
        const mean = (near[0] + near[1] + near[2] + near[3]) / 4 / sp;
        if (inFunnel) {
          sum += mean;
          n++;
          if (near[0] < least) least = near[0];
        } else {
          openSum += mean;
          openN++;
        }
      }
    });
    expect(g.arrived).toBe(true);
    expect(n).toBeGreaterThan(1000);
    expect(openN).toBeGreaterThan(300);
    return { files: g.blockK[0], loose: sum / n, open: openSum / openN, least: least / (2 * radius) };
  };

  it.each([[16, 128, 6], [12, 96, 9], [8, 64, 12]])('keeps its spacing: rows of %i files are no looser there than in the open', (files, count, radius) => {
    const f = funnel(count, radius);
    expect(f.files).toBe(files);
    // In the open a block reads about 1.05 (its edges counted). Narrowing, it grows longer by what it loses in width:
    // its places stand in the gaps of the row ahead, a spacing from their neighbours, and do not open up (1.06 to
    // 1.09 measured; rows whose halves ran together two by two read 1.20 to 1.30 here)
    expect(f.loose).toBeLessThan(f.open + 0.05);
    expect(f.loose).toBeGreaterThan(0.95);
    // (where files merge, a place that fell behind and its neighbour are laid nearer than their bodies for a moment)
    expect(f.least).toBeGreaterThan(0.8);
  });
});

describe('a column with something in its way that it can pass on both sides', () => {
  /**
   * 128 units through ground with the cells `cells` solid, from the west to the east along row 29: how many places
   * passed column `at` north of row `split` and how many south of it, the most a place stood inside a solid cell (by
   * how far, in units), the furthest any place stepped in one step ÷ what its member covers at full speed, the
   * least distance between two places ÷ the units' diameter while the column passes, and how many steps a member
   * took against the direction of travel (by more than a twentieth of its full speed) while the column marched.
   */
  const pass = (grid: TestGrid, at: number, split: number): { north: number; south: number; inside: number; step: number; least: number; back: number; divided: boolean; game: Game } => {
    const count = 128, game = new Game(grid, count, mid(8), mid(29), 1, { widthMax: 240 });
    const g = game.order(mid(52), mid(29));
    const seen = new Uint8Array(count), px = new Float64Array(count), py = new Float64Array(count), ux = new Float64Array(count);
    let north = 0, south = 0, inside = 0, step = 0, least = Infinity, back = 0, divided = false;
    game.run(1500, () => {
      if (g.arrived || g.tail) return;
      if (g.split) divided = true;
      for (let i = 0; i < count; i++) {
        const x = g.mX[i], y = g.mY[i];
        if (game.tick > 60) {
          const d = Math.hypot(x - px[i], y - py[i]) / (90 * DT);
          if (d > step) step = d;
          if (game.ux[i] < ux[i] - 0.05 * 90 * DT) back++;
          if (grid.block[game.ground.cellAt(x, y)]) {
            const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
            const deep = Math.min(x - cx * CELL, (cx + 1) * CELL - x, y - cy * CELL, (cy + 1) * CELL - y);
            if (deep > inside) inside = deep;
          }
          if (Math.abs(x - mid(at)) < 4 * CELL) {
            for (let j = 0; j < i; j++) {
              const e = Math.hypot(g.mX[j] - x, g.mY[j] - y);
              if (e < least) least = e;
            }
          }
        }
        px[i] = x;
        py[i] = y;
        ux[i] = game.ux[i];
        if (!seen[i] && x > mid(at)) {
          seen[i] = 1;
          if (y < split * CELL) north++;
          else south++;
        }
      }
    });
    expect(g.arrived).toBe(true);
    return { north, south, inside, step, least: least / 12, back, divided, game };
  };

  it('keeps the exact place trajectories across a split, an open stretch and a narrow passage', () => {
    const walls: number[][] = [];
    for (let y = 1; y < N - 1; y++) {
      if (![26, 27, 31, 32].includes(y)) walls.push([21, y]);
      if (y < 28 || y > 30) for (let x = 35; x <= 41; x++) walls.push([x, y]);
    }
    const game = new Game(plain(N, walls), 76, mid(8), mid(29), 1, { trailStep: 9.5 });
    const g = game.order(mid(53), mid(29), false, { aspect: 5 });
    const members = onPlaces(g, game.f, game.count), hash = new Hasher();
    let split = false, joined = false;
    for (let tick = 1; tick <= 900 && !g.arrived; tick++) {
      game.ground.tick = tick;
      game.ff.maintain(tick);
      updateMarches(game.marches, () => game.gr, members, game.M, DT, tick);
      split ||= g.split === true;
      joined ||= split && !g.split && g.x < mid(35);
      hash.typed(g.mX, game.count);
      hash.typed(g.mY, game.count);
      hash.typed(g.mB, game.count);
      hash.num(g.squeeze);
    }
    expect(joined).toBe(true);
    expect(g.arrived).toBe(true);
    // The full scan at every line head gives this trajectory. Even a single
    // skipped narrowing can change the squeeze before a place reaches it.
    expect(hash.digest()).toBe(2566095777);
  });

  it('looks past the ordinary sampling window when a wide front folds into a bend', () => {
    const walls = [];
    for (let y = 1; y < 48; y++) walls.push([28, y], [40, y]);
    for (let y = 12; y < N - 1; y++) walls.push([34, y]);
    const game = new Game(plain(N, walls), 32, mid(16), mid(30));
    const g = game.order(mid(45), mid(30), false, { gap: 0, aspect: 40 });
    // The outer files sample the changing width beyond four trail steps.
    // Repeating the width at the fourth step understates the stagger.
    expect(Math.max(...g.mB) - Math.min(...g.mB)).toBeCloseTo(2.023, 2);
  });

  it('keeps ordinary pace control when unused side gates flank a single stream', () => {
    const walls = [];
    for (let x = 25; x <= 26; x++) for (let y = 1; y < N - 1; y++) {
      const d = Math.abs(y - 30);
      if ((d >= 3 && d < 5) || d > 7) walls.push([x, y]);
    }
    const game = new Game(plain(N, walls), 3, mid(20), mid(30));
    const g = game.order(mid(50), mid(30), false, { aspect: 35 });
    game.run(240, () => {
      expect(g.mY.every(y => Math.abs(y - mid(30)) < 2.5 * CELL)).toBe(true);
      expect(g.split).toBe(false);
    });
    expect(Math.min(...g.mX)).toBeGreaterThan(mid(26));
  });

  it('stops counting the split when only a single rear file is still at the gates', () => {
    const game = new Game(gate(30, [26, 27, 31, 32]), 17, mid(8), mid(29), 1, { widthMax: 240 });
    const g = game.order(mid(52), mid(29), false, { aspect: 40 });
    expect(g.blockK[0]).toBe(16);
    let divided = false, last = false;
    game.run(400, () => {
      if (g.split) divided = true;
      if (!divided) return;
      let inside = 0;
      for (const slot of g.order) {
        partsAt(g, game.M, g.mB[slot]);
        if (PARTS.n) inside++;
      }
      if (inside === 1 && PARTS.n) {
        last = true;
        expect(g.split).toBe(false);
      }
    });
    expect(last).toBe(true);
  });

  it('parts round a rock in the open, each member by the nearer side, and closes up behind it', () => {
    const rock: number[][] = [];
    for (let x = 30; x <= 32; x++) for (let y = 28; y <= 30; y++) rock.push([x, y]);
    const r = pass(plain(N, rock), 31, 29.5);
    // The route passes the rock on one side, and the files that stand beyond its middle pass it on the other (32 of
    // 128 measured): no place is ever laid in it, none moves faster than its member can, none walks back
    expect(r.north + r.south).toBe(128);
    expect(Math.min(r.north, r.south)).toBeGreaterThanOrEqual(16);
    expect(r.inside).toBe(0);
    expect(r.step).toBeLessThanOrEqual(1.001);
    expect(r.least).toBeGreaterThan(0.6);
    expect(r.back).toBe(0);
  });

  it('passes a rock on one side as a whole where its other side is only a slit', () => {
    // A rock four cells by five on the route, and a wall from the map's edge that leaves one cell between its end and
    // the rock: nobody is sent through the slit, the rock bounds the column's way like a wall
    const cells: number[][] = [];
    for (let x = 30; x <= 33; x++) for (let y = 25; y <= 29; y++) cells.push([x, y]);
    for (let y = 1; y <= 23; y++) cells.push([31, y]);
    const r = pass(plain(N, cells), 31, 25);
    expect(r.north).toBe(0);
    expect(r.south).toBe(128);
    expect(r.inside).toBe(0);
    expect(r.step).toBeLessThanOrEqual(1.001);
    expect(r.back).toBe(0);
  });

  it('two gates with less wall between them than the column is wide take half of it each, as two blocks', () => {
    const r = pass(gate(30, [26, 27, 31, 32]), 30, 29.5);
    expect(r.divided).toBe(true);
    // (64 and 64 measured: the nearer gate for each, and no more through either than its share of the two)
    expect(r.north + r.south).toBe(128);
    expect(Math.min(r.north, r.south)).toBeGreaterThanOrEqual(56);
    expect(r.inside).toBe(0);
    expect(r.step).toBeLessThanOrEqual(1.001);
    expect(r.least).toBeGreaterThan(0.6);
    expect(r.back).toBe(0);
  });

  it('nobody steps back while the column files through a gate', () => {
    const r = pass(gate(30, [29, 30]), 30, 0);
    // (a member a little ahead of a place that has slowed down waits for it; a place the rows ahead have drawn
    // away from stands until they have moved on)
    expect(r.south).toBe(128);
    expect(r.inside).toBe(0);
    expect(r.step).toBeLessThanOrEqual(1.001);
    expect(r.back).toBe(0);
  });
});

describe('marchFollow', () => {
  it('heads for the place, closes in beside an obstacle, and gives up when the rank is out of sight', () => {
    const wall: number[][] = [];
    for (let x = 20; x <= 40; x++) wall.push([x, 27]);
    const grid = plain(N, wall);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
    const place = (y: number, l: number): void => {
      Object.assign(SLOT, { x: mid(30), y, hx: 1, hy: 0, cx: mid(30), cy: mid(29), l, half: 100, rad: 6, vx: 0, vy: 0 });
    };
    // In reach
    place(mid(29) + 20, 20);
    expect(marchFollow(gr, mid(29), mid(29))).toBe(FOLLOW_SLOT);
    expect([FOLLOW.x, FOLLOW.y]).toEqual([mid(30), mid(29) + 20]);
    // The place is inside the wall above: the member steps aside along the rank's line to where it stands clear of
    // the wall (by the rank's largest radius and a sixteenth of a cell), short of it
    place(mid(27), -64);
    expect(marchFollow(gr, mid(29), mid(29))).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.x).toBe(mid(30));
    expect(FOLLOW.y).toBeGreaterThan(28 * CELL);
    expect(FOLLOW.y).toBeLessThan(mid(29));
    // Beside its place there is a tree ahead: it passes the tree on the side towards the rank's middle
    const tree = plain(N, [[31, 29]]);
    const gt = new GridGround({ w: N, h: N, cellSize: CELL, block: tree.block, fields: new FlowFields(N, N, [tree]) });
    Object.assign(SLOT, { x: mid(30) + 10, y: mid(29), hx: 1, hy: 0, cx: mid(30), cy: mid(31), l: -64, half: 100, rad: 6, vx: 0, vy: 0 });
    expect(marchFollow(gt, mid(30), mid(29))).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.x).toBe(mid(30) + 10);
    expect(FOLLOW.y).toBeGreaterThanOrEqual(30 * CELL + 6 + CELL / 16);
    // Two trees a cell apart, its place between them: it goes through, as its body does
    const pair = plain(N, [[31, 28], [31, 30]]);
    const gp = new GridGround({ w: N, h: N, cellSize: CELL, block: pair.block, fields: new FlowFields(N, N, [pair]) });
    Object.assign(SLOT, { x: mid(30), y: mid(29), hx: 1, hy: 0, cx: mid(30), cy: mid(31), l: -64, half: 100, rad: 9, vx: 0, vy: 0 });
    expect(marchFollow(gp, mid(30) - 10, mid(29))).toBe(FOLLOW_SLOT);
    // The member is on the other side of a wall too thick to step aside out of: it finds its own way
    const thick: number[][] = [];
    for (let x = 20; x <= 40; x++) for (let y = 25; y <= 28; y++) thick.push([x, y]);
    const tg = plain(N, thick);
    const gw = new GridGround({ w: N, h: N, cellSize: CELL, block: tg.block, fields: new FlowFields(N, N, [tg]) });
    place(mid(27), -64);
    expect(marchFollow(gw, mid(30), mid(23))).toBe(FOLLOW_APART);
  });
});

describe('marchFollow beside trees and rocks', () => {
  const ground = (cells: number[][]): GridGround => {
    const grid = plain(N, cells);
    return new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
  };
  const R = 4.5 * CELL / 16;

  it.each([-1, 1])('keeps a tied centre but steps aside beyond half a step (%s)', side => {
    const gr = ground([]), px = mid(30), py = mid(29), step = CELL / 8;
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, l: 0, rad: R, vx: 0, vy: 0 });
    // Only the centre is blocked two cells on. Its penalty is one lateral step.
    gr.standable = (x, y) => x !== px + 2 * CELL || y !== py;
    expect(marchFollow(gr, px, py + side * step / 2)).toBe(FOLLOW_SLOT);
    expect(FOLLOW.y).toBe(py);
    expect(marchFollow(gr, px, py + side * (step / 2 + 0.01))).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBe(py + side * step);
  });

  it('steps in by as little as a rock corner asks where its place passes the corner, not out before the rock face', () => {
    // A rock below and ahead; the rank's heading slants down towards it, the place itself moves on past its corner
    const rock: number[][] = [];
    for (let x = 27; x <= 29; x++) for (let y = 22; y <= 24; y++) rock.push([x, y]);
    const gr = ground(rock), h = Math.hypot(0.95, 0.31), px = 27 * CELL - 1.1 * CELL, py = 22 * CELL - R + CELL / 8;
    // (the last member of the row's lower end: the rank's middle is above)
    Object.assign(SLOT, { x: px, y: py, hx: 0.95 / h, hy: 0.31 / h, cx: px, cy: py - 100, l: 100, half: 110, rad: R, vx: 0.8 * CELL, vy: -0.1 * CELL });
    expect(marchFollow(gr, px, py)).toBe(FOLLOW_SQUEEZE);
    // Up, towards the rank's middle, by less than half a cell
    expect(FOLLOW.y).toBeLessThan(py);
    expect(Math.hypot(FOLLOW.x - px, FOLLOW.y - py)).toBeLessThan(CELL / 2);
  });

  it('passes a tree its place runs through on the side it is on already', () => {
    const gr = ground([[31, 29]]), px = mid(30) - CELL / 4, py = mid(29);
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py + 64, l: -64, half: 100, rad: R, vx: 0, vy: 0 });
    // Above its place: over the top of the tree, though the rank's middle is below
    expect(marchFollow(gr, px, py - CELL / 3)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeLessThan(29 * CELL - R);
    expect(FOLLOW.y).toBeGreaterThan(28 * CELL);
    // Below it: under the tree
    expect(marchFollow(gr, px, py + CELL / 3)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeGreaterThan(30 * CELL + R);
    expect(FOLLOW.y).toBeLessThan(31 * CELL);
    // On it: towards the rank's middle
    expect(marchFollow(gr, px, py)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeGreaterThan(30 * CELL + R);
  });

  it.each([-1, 1])('takes the nearer side from the member when its place favours the other side (%s)', side => {
    const gr = ground([[31, 29]]), px = mid(30), py = mid(29) - side * CELL / 4;
    const uy = mid(29) + side * CELL / 5;
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py - side * 64, l: side * 64, half: 100, rad: R, vx: CELL, vy: 0 });
    expect(marchFollow(gr, px, uy)).toBe(FOLLOW_SQUEEZE);
    expect((FOLLOW.y - mid(29)) * side).toBeGreaterThan(CELL / 2 + R);
    expect(Math.abs(FOLLOW.y - uy)).toBeLessThan(CELL);
  });

  it('stays on the nearer side as the look-ahead and the place pass the edges of a tree', () => {
    const gr = ground([[31, 29]]), px = 29.69 * CELL, py = mid(29) - CELL / 4, uy = mid(29) + CELL / 5;
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py - 64, l: 64, half: 100, rad: R, vx: CELL, vy: 0 });
    // The point two cells ahead clears the tree first, then the place itself comes up against it.
    // Neither changes the ways past it for a member approaching just below the middle of the trunk.
    for (let tick = 0; tick <= 31; tick++) {
      SLOT.x = SLOT.cx = px + tick * CELL * DT;
      expect(marchFollow(gr, SLOT.x, uy)).toBe(FOLLOW_SQUEEZE);
      expect(FOLLOW.y).toBeGreaterThan(uy);
    }
  });

  it('keeps a member on the near side when an oblique rank sweeps past the tree', () => {
    const gr = ground([[31, 29]]), px = 30.33 * CELL, py = 29.16 * CELL, hx = Math.sqrt(0.84), hy = 0.4;
    Object.assign(SLOT, { x: px, y: py, hx, hy, cx: px + hy * 64, cy: py - hx * 64, l: 64, half: 100, rad: R, vx: CELL, vy: 0 });
    const uy = 29.78 * CELL;
    for (let tick = 0; tick < 3; tick++) {
      SLOT.x = px + tick * CELL * DT;
      SLOT.cx = SLOT.x + hy * 64;
      expect(marchFollow(gr, SLOT.x, uy)).toBe(FOLLOW_SQUEEZE);
      expect(FOLLOW.y).toBeGreaterThan(uy);
    }
  });

  it('allows for a place moving across its rank when the way on is still blocked', () => {
    // The rank faces down and right, but this place travels almost due east, past the upper edge of a tree.
    const gr = ground([[52, 22]]), px = 50.98 * CELL, py = 22.17 * CELL, hx = Math.sqrt(15) / 4, hy = 0.25;
    Object.assign(SLOT, { x: px, y: py, hx, hy, cx: px + hy * 36, cy: py - hx * 36, l: 36, half: 85, rad: 6, vx: 20, vy: -1.2 });
    expect(marchFollow(gr, 50.91 * CELL, 22.54 * CELL)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeLessThan(22 * CELL - SLOT.rad);
  });

  it('closes in to the near edge when already clear of the tree and comes back once past it', () => {
    const gr = ground([[31, 29]]), px = mid(30), py = mid(29) + CELL / 4, uy = mid(28);
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py + 64, l: -64, half: 100, rad: R, vx: CELL, vy: 0 });
    expect(marchFollow(gr, px, uy)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeGreaterThan(uy);
    expect(FOLLOW.y).toBeLessThan(29 * CELL - R);
    SLOT.x = SLOT.cx = mid(32);
    expect(marchFollow(gr, SLOT.x, uy)).toBe(FOLLOW_SLOT);
    expect(FOLLOW.y).toBe(py);
  });

  it('takes the other side when the nearer edge leads straight into another tree', () => {
    const gr = ground([[31, 29], [32, 28]]), px = mid(30), py = mid(29) + CELL / 4;
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py + 64, l: -64, half: 100, rad: R, vx: CELL, vy: 0 });
    expect(marchFollow(gr, px, mid(29) - CELL / 5)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.y).toBeGreaterThan(30 * CELL + R);
  });

  it('beside a tree with another further on on its side, stays where it is until its place is in reach: no further out', () => {
    // Its place is inside the first tree, the member above it; the second tree is ahead of the member, not of the place
    const gr = ground([[30, 29], [32, 28]]), px = mid(30), py = mid(29), uy = 29 * CELL - R - CELL / 8;
    Object.assign(SLOT, { x: px, y: py, hx: 1, hy: 0, cx: px, cy: py + 64, l: -64, half: 100, rad: R, vx: 0, vy: 0 });
    expect(marchFollow(gr, px, uy)).toBe(FOLLOW_SQUEEZE);
    expect(FOLLOW.x).toBe(px);
    expect(Math.abs(FOLLOW.y - uy)).toBeLessThanOrEqual(CELL / 8);
  });
});

describe('steerMember', () => {
  it('avoids measuring the same route twice and rechecks its thickness after edits', () => {
    const grid = plain(N), game = new Game(grid, 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30)), gr = game.ground;
    const x = mid(10), y = mid(30), goal = mid(40);
    g.mX[0] = x;
    g.mY[0] = y;
    const reach = gr.lineReach.bind(gr);
    let rays = 0;
    gr.lineReach = (ax, ay, bx, by) => {
      if (ax === x && ay === y && bx === goal && by === y) rays++;
      return reach(ax, ay, bx, by);
    };
    const steer = () => {
      rays = 0;
      steerMember(gr, g, M, 0, 0, x, y, goal, y, 90, false);
      expect(rays).toBeLessThanOrEqual(1);
      return g.mBlock[0];
    };
    expect(steer()).toBe(0);
    for (let col = 20; col <= 23; col++) grid.setBlocked(col, 30, true);
    expect(steer()).toBe(1);
    for (let col = 21; col <= 23; col++) grid.setBlocked(col, 30, false);
    expect(steer()).toBe(0);
  });

  it('keeps moving forward when a faster place catches up from just behind on slower ground', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    const i = 3, row = game.f.row[i], col = game.f.col[i], place = g.rowStart[row] + col;
    g.mVx[place] = 62.859;
    g.mVy[place] = 0;
    const steer = (speed: number) => steerMember(game.ground, g, M, row, col,
      g.mX[place] + 2.262, g.mY[place], game.spotX[i], game.spotY[i], speed, false);
    expect(steer(90)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeCloseTo(62.859 - 2.262 / M.leadTime, 6);
    expect(steer(53.55)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeCloseTo(53.55, 6);
    expect(STEER.vy).toBeCloseTo(0, 6);
  });

  it('uses the speed left over from matching its place to close a sideways gap', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    const i = 3, row = game.f.row[i], col = game.f.col[i], place = g.rowStart[row] + col;
    g.mVx[place] = 30;
    g.mVy[place] = 0;
    expect(steerMember(game.ground, g, M, row, col, g.mX[place], g.mY[place] - 24,
      game.spotX[i], game.spotY[i], 50, false)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeCloseTo(30, 6);
    expect(STEER.vy).toBeCloseTo(40, 6);
  });

  it('leaves an ended march, idles while the group is loose or the member is free, keeps its place otherwise', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    game.run(120);
    const steer = (free = false): number => steerMember(game.ground, g, M, game.f.row[3], game.f.col[3],
      game.ux[3], game.uy[3], game.spotX[3], game.spotY[3], 90, free);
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
    const steer = (i: number): number => steerMember(game.ground, g, game.M, game.f.row[i], game.f.col[i],
      game.ux[i], game.uy[i], game.spotX[i], game.spotY[i], 90, false);
    expect(steer(5)).toBe(STEER_APART);
    expect(STEER.apart).toBe(true);
    // Its place is ahead: it runs
    expect(STEER.speed).toBe(90);
    game.ux[6] += 300;
    expect(steer(6)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeLessThan(0);
    g.opposedT = 1;
    expect(steer(6)).toBe(STEER_KEEP);
    game.M.pushAhead = 14;
    expect(steer(6)).toBe(STEER_PUSH);
    g.opposedT = 0;
    expect(steer(6)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeLessThan(0);
  });
  it('on its place a member moves as the place does: along the facing on a straight stretch, slower on the inside of a wheel than on the outside', () => {
    // Where member i would go standing exactly on its place
    const onPlace = (game: Game, i: number): number => {
      marchSlot(game.g, game.f.row[i], game.f.col[i]);
      return steerMember(game.ground, game.g, game.M, game.f.row[i], game.f.col[i], SLOT.x, SLOT.y, game.spotX[i], game.spotY[i], 90, false);
    };
    const straight = new Game(plain(N), 40, mid(10), mid(30));
    straight.order(mid(50), mid(30));
    straight.run(200);
    expect(onPlace(straight, 3)).toBe(STEER_KEEP);
    expect(STEER.vx).toBeCloseTo(straight.g.v, 6);
    expect(STEER.vy).toBeCloseTo(0, 6);
    marchSlotAhead(straight.g, straight.M, straight.f.row[3], straight.f.col[3], 10);
    expect([SLOT_AHEAD.x - SLOT.x, SLOT_AHEAD.y - SLOT.y]).toEqual([expect.closeTo(10, 6), expect.closeTo(0, 6)]);

    // Round the end of a wall: at some moment the front rank wheels, its inside end slower and its outside end faster
    // than the rank's point on the trail moves. The column narrows for the bend (`bendShare`), so neither by much
    const wall: number[][] = [];
    for (let x = 1; x <= 30; x++) wall.push([x, 30]);
    const game = new Game(plain(N, wall), 60, mid(10), mid(22));
    const g = game.order(mid(10), mid(40));
    const front: number[] = [];
    for (let i = 0; i < 60; i++) if (game.f.row[i] === 0) front.push(i);
    let wheeled = false;
    game.run(2500, () => {
      if (g.arrived || g.v < 10) return;
      let slow = Infinity, fast = 0;
      for (const i of front) {
        if (onPlace(game, i) !== STEER_KEEP) return;
        const v = Math.hypot(STEER.vx, STEER.vy);
        slow = Math.min(slow, v);
        fast = Math.max(fast, v);
      }
      wheeled ||= slow < g.v * 0.9 && fast > g.v * 1.1;
    });
    expect(wheeled).toBe(true);
  });

  it('a member passing its own spot leaves for it, when the spot is near and in sight', () => {
    const wall: number[][] = [];
    for (let x = 5; x <= 40; x++) wall.push([x, 34]);
    for (const [grid, walled] of [[plain(N), false], [plain(N, wall), true]] as const) {
      const game = new Game(grid, 40, mid(10), mid(30));
      const g = game.order(mid(50), mid(30));
      game.run(120);
      // The member nearest the wall's side of the column
      let i = 0;
      for (let k = 1; k < 40; k++) if (game.f.fl[k] > game.f.fl[i]) i = k;
      marchSlot(g, game.f.row[i], game.f.col[i]);
      const x = SLOT.x, y = SLOT.y;
      const steer = (dx: number, dy: number): number => steerMember(game.ground, g, game.M, game.f.row[i], game.f.col[i], x, y, x + dx, y + dy, 90, false);
      // Still ahead: it keeps its place, however near
      expect(steer(20, 40)).toBe(STEER_KEEP);
      // Further off than the column is wide: it keeps its place
      expect(steer(-20, -(g.width + 10))).toBe(STEER_KEEP);
      // Abeam or behind, near: it leaves, unless the wall hides the spot
      expect(steer(-20, g.width * 0.9)).toBe(walled ? STEER_KEEP : STEER_LEAVE);
      expect(steer(0, -40)).toBe(STEER_LEAVE);
    }
  });
});

describe('winding up with broken ranks', () => {
  it('skips the layout of a large engaged column but still counts down and releases it', () => {
    const count = 1787, game = new Game(plain(N), count, mid(30), mid(30));
    const slow = { ...soldier, speed: 20 };
    for (let i = 0; i < count; i++) {
      game.ux[i] = mid(30) + (13.5 - Math.floor(i / 64)) * 15;
      game.uy[i] = mid(30) + (i % 64 - 31.5) * 15;
    }
    const g = game.order(mid(31), mid(30), true, { aspect: 2.3 }, Array(count).fill(slow));
    const step = () => updateMarches(game.marches, () => game.gr, game.members, M, DT, ++game.tick);
    step();
    expect([g.rows, g.arrived, g.tail]).toEqual([28, true, true]);
    for (let i = 0; i < count; i++) {
      steerMember(game.gr, g, M, game.f.row[i], game.f.col[i], game.ux[i], game.uy[i], game.spotX[i], game.spotY[i], slow.speed, false);
    }
    game.state.fill(MEMBER_ENGAGED | MEMBER_OPPOSED, 0, Math.ceil(count * 0.68));
    while (game.tick < 8) step();
    expect(g.loose).toBe(true);
    // Count the work directly. A layout samples the ground under every place.
    let samples = 0;
    const speedAt = game.ground.speedAt.bind(game.ground);
    game.ground.speedAt = cell => { samples++; return speedAt(cell); };
    const { past, windUp } = g;
    for (let t = 0; t < 300; t++) step();
    expect(samples).toBe(0);
    expect(g.past).toBe(past);
    expect(g.windUp).toBeCloseTo(windUp - 300 * DT, 9);
    expect(g.tail).toBe(true);
    for (let t = 0; t < Math.ceil(windUp / DT) + 8 && g.alive; t++) step();
    expect([g.tail, g.alive, game.left.length]).toEqual([false, false, count]);
  });

  it('keeps leading the rear through a gate when the front engages without a hold order', () => {
    const game = new Game(gate(30, [28, 29, 30]), 40, mid(10), mid(29));
    const g = game.order(mid(32), mid(29));
    game.state.fill(MEMBER_ENGAGED);
    while (!g.tail && game.tick < 1000) game.step();
    expect(g.engaged).toBe(1);
    expect(g.tail).toBe(true);
    expect(Math.min(...game.ux)).toBeLessThan(mid(30));
    const { past } = g;
    game.run(8);
    expect(g.past).toBeGreaterThan(past);
    game.run(600);
    expect(Math.min(...game.ux)).toBeGreaterThan(31 * CELL);
    expect(g.alive).toBe(false);
  });

  it('does not mistake a stopped ground clock for a settled tail', () => {
    const game = new Game(plain(N), 120, mid(30), mid(30));
    const g = game.order(mid(31), game.centre()[1]);
    game.run(7);
    expect(g.past).toBeGreaterThan(0);
    const { past } = g;
    game.ground.speedScale = 0;
    game.run(3);
    expect([g.tail, g.past]).toEqual([true, past]);
    game.ground.speedScale = 1;
    game.step();
    expect(g.past).toBeGreaterThan(past);
  });

  it.each([MEMBER_ENGAGED, MEMBER_FREE])('resumes the unfinished tail after state %i clears', state => {
    const game = new Game(plain(N), 120, mid(30), mid(30));
    const g = game.order(mid(31), game.centre()[1], state === MEMBER_ENGAGED);
    game.run(7);
    expect(g.past).toBeGreaterThan(0);
    const { past } = g;
    game.state.fill(state);
    game.run(8);
    expect([g.loose, g.tail, g.past, g.vMax]).toEqual([true, true, past, 0]);
    expect(new Set(game.modes)).toEqual(new Set([STEER_IDLE]));
    game.state.fill(0);
    game.step();
    expect([g.loose, g.tail]).toEqual([false, true]);
    expect(g.past).toBeGreaterThan(past);
    game.run(300);
    expect(g.alive).toBe(false);
    for (let i = 0; i < game.count; i++) {
      expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
    }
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
      layer: 0, x: mid(8), y: mid(28), destX: mid(50), destY: mid(28), destCell: gr.cellAt(mid(50), mid(28)), hold: false,
      fx: 1, fy: 0, formation: f,
    });
    const members: MarchMembers = {
      n: count, alive: () => true, march: () => 0, leave: () => {}, x: i => (marchSlot(g, f.row[i], f.col[i]), SLOT.x),
      y: i => (marchSlot(g, f.row[i], f.col[i]), SLOT.y), row: i => f.row[i], col: i => f.col[i],
      state: () => 0,
    };
    let bad = 0, all = 0;
    for (let tick = 1; tick <= 900 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      // Members that are always exactly on their places: the column moves at its full pace
      updateMarches(marches, () => gr, members, rules, DT, tick);
      for (let i = 0; i < count; i++) {
        marchSlot(g, f.row[i], f.col[i]);
        all++;
        if (!gr.standable(SLOT.x, SLOT.y) || gr.lineBlocked(SLOT.cx, SLOT.cy, SLOT.x, SLOT.y)) bad++;
      }
    }
    expect(g.arrived).toBe(true);
    const hash = new Hasher();
    hash.typed(g.trail);
    return { cutOff: bad / all, trail: hash.digest() };
  };

  it('keeps every place reachable beside a wall and through a thin-walled corridor', () => {
    const wall = along(M);
    expect(wall.cutOff).toBe(0);
    // The full span also sets how early the rank closes up beside the wall.
    expect(wall.trail).toBe(1565002358);
    expect(along(M, [25, 31], 100).cutOff).toBe(0);
  });
});

describe('a column rounding the end of a wall', () => {
  it.each([false, true])('walks clear of a receding wall without swerving past its next cells (transpose %s)', transpose => {
    // Leaving a tight bend, the probe is still closer to the wall than a full rank can stand. Its straight
    // walk to the waypoint is already taking it clear. A fresh corner along that walk still needs a turn.
    const scan = (across: number, gap = -1, corner = false, sign = 1) => {
      const wall: number[][] = [];
      for (let y = 10; y < 50; y++) {
        const cell = sign > 0 ? y : N - 1 - y;
        if (y !== gap) wall.push(transpose ? [cell, 29] : [29, cell]);
        if (corner && y >= 23) wall.push(transpose ? [cell, 30] : [30, cell]);
      }
      // The trailing edge lies exactly on grid line 18 (or its reflection).
      const along = (sign > 0 ? 20.375 : N - 20.375) * CELL;
      const [x, y] = transpose ? [along, mid(33)] : [mid(33), along];
      const dx = (transpose ? 9 * sign : across) * CELL, dy = (transpose ? across : 9 * sign) * CELL;
      const game = new Game(plain(N, wall), 96, x, y);
      const g = game.order(x + dx, y + dy);
      const len = Math.hypot(dx, dy), clear = 4.75 * CELL;
      g.phx = transpose ? sign * Math.sqrt(0.75) : 0.5;
      g.phy = transpose ? 0.5 : sign * Math.sqrt(0.75);
      besideWalk(game.gr, g, x, y, dx / len, dy / len, len, clear);
      return BESIDE.left + BESIDE.right;
    };
    expect(scan(2)).toBe(0);
    for (const sign of [-1, 1]) {
      expect(scan(2, 17, false, sign)).toBe(0);
      expect(scan(2, 18, false, sign)).toBeGreaterThan(0);
    }
    expect(scan(2, 19)).toBeGreaterThan(0); // Still clearing a jamb behind the probe
    expect(scan(2, 21)).toBeGreaterThan(0); // A new wall ahead
    expect(scan(2, -1, true)).toBeGreaterThan(0); // A corner sticking out of the wall
    expect(scan(0.5)).toBeGreaterThan(0);
    expect(scan(-1)).toBeGreaterThan(0);
  });

  it('stops checking clearance when two isolated posts flank the walk', () => {
    const grid = plain(N, [[10, 28], [10, 32]]);
    const { gr } = new Game(grid, 40, mid(10), mid(30));
    const g = { width: 6 * CELL, phx: 1, phy: 0 } as March;
    const solid = gr.solid.bind(gr);
    let farthest = 0;
    gr.solid = c => {
      farthest = Math.max(farthest, c % N);
      return solid(c);
    };
    const walk = () => besideWalk(gr, g, mid(10), mid(30), 1, 0, 30 * CELL, 3 * CELL);
    walk();
    expect(BESIDE.both).toBe(true);
    expect(farthest).toBeLessThan(20); // No need to sample even the first third of the route.
    grid.setBlocked(10, 32, false);
    walk();
    expect(BESIDE.both).toBe(false);
    expect(farthest).toBeGreaterThanOrEqual(40);
  });

  it('checks a long wall in one pass as the walk draws clear of it', () => {
    const n = 320, grid = plain(n, Array.from({ length: n }, (_, i) => [29, i]));
    const fields = new FlowFields(n, n, [grid]);
    const gr = new GridGround({ w: n, h: n, cellSize: CELL, block: grid.block, fields });
    const game = new Game(plain(N), 96, mid(33), mid(20));
    const g = game.order(mid(34), mid(48));
    const steps = 256, len = Math.hypot(1, steps);
    const walk = () => besideWalk(gr, g, mid(33), mid(20), 1 / len, steps / len, len * CELL, 4.5 * CELL);
    porousWalk(gr, g);
    try {
      walk(); // Warm the separate cache that classifies obstacles as solid or porous.
      const solid = gr.solid.bind(gr);
      let checks = 0;
      gr.solid = c => {
        checks++;
        return solid(c);
      };
      walk();
      expect(BESIDE.left + BESIDE.right).toBe(0);
      // A strip nine cells wide, its end caps and a constant number of checks per wall cell.
      expect(checks).toBeLessThan(steps * 20);
    } finally {
      endPorousWalk();
    }
  });

  it('keeps half its width clear of the wall end: no rank moves over as it passes', () => {
    // A wall from the map's northern edge down to row 30; the column starts west of it and is ordered north-east,
    // round its end
    const wall: number[][] = [];
    for (let y = 1; y <= 30; y++) wall.push([30, y], [31, y]);
    const grid = plain(N, wall);
    const ff = new FlowFields(N, N, [grid]);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
    const count = 96, units = Array<FormationUnit>(count).fill(soldier);
    const f = lineFormation(units, mid(50), mid(14), 0, -1);
    const marches: March[] = [];
    const g = createMarch(marches, gr, M, {
      layer: 0, x: mid(10), y: mid(34), destX: mid(50), destY: mid(14), destCell: gr.cellAt(mid(50), mid(14)), hold: false,
      fx: 0, fy: -1, formation: f,
    });
    const members = onPlaces(g, f, count);
    // The furthest the middle of the front rank's row stands off the trail, in spacings, while the probe is short of
    // the goal (the row moved 2 spacings over where the trail ran close round the wall end)
    let off = 0, passed = false;
    for (let tick = 1; tick <= 3000 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      updateMarches(marches, () => gr, members, M, DT, tick);
      // (not where it still narrows from the formation it set out in)
      if (g.pDone || g.odo - g.mB[g.order[0]] < g.odoWide + (g.wide - g.width) / 2 / M.narrowIn) continue;
      const K = g.blockK[0];
      let sum = 0;
      for (let j = 0; j < K; j++) sum += g.mT[g.order[j]];
      off = Math.max(off, Math.abs(sum / K) / g.rowSp[0]);
      if (g.mX[g.order[0]] > mid(32)) passed = true;
    }
    expect(g.arrived).toBe(true);
    expect(passed).toBe(true);
    expect(off).toBeLessThan(0.5);
  });
});

describe('a column with one end of its rows meeting a short obstacle', () => {
  /**
   * A corridor 8 cells wide (rows 26 to 33) with the column marching east along its middle, 15 files abreast, and a
   * stub of wall reaching `deep` cells into it from the north (its left) over the columns `from` to `to`. Measured
   * while rows are level with the stub, over the full rows of the column, in spacings: the furthest the middle of a
   * row stands off the trail, the furthest a place of the quarter of the row away from the stub stands off its file
   * in the open, the furthest a place of the quarter next to it does, and the least distance between two places;
   * and over the whole march the slowest the front rank goes once it has set off, as a share of the pace.
   */
  const past = (from: number, to: number, deep: number): { mid: number; held: number; gave: number; apart: number; slowest: number; inWall: number } => {
    const wall: number[][] = [];
    for (let x = 1; x < N - 1; x++) for (let y = 1; y < N - 1; y++) if (y < 26 || y > 33 || (x >= from && x <= to && y < 26 + deep)) wall.push([x, y]);
    const grid = plain(N, wall);
    const ff = new FlowFields(N, N, [grid]);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
    const count = 96, units = Array<FormationUnit>(count).fill(soldier);
    const y = 30 * CELL, f = lineFormation(units, mid(52), y, 1, 0);
    const marches: March[] = [];
    const g = createMarch(marches, gr, M, {
      layer: 0, x: mid(10), y, destX: mid(52), destY: y, destCell: gr.cellAt(mid(52), y), hold: false,
      fx: 1, fy: 0, formation: f,
    });
    const members = onPlaces(g, f, count);
    const K = g.blockK[0], sp = g.rowSp[0], x0 = from * CELL, x1 = (to + 1) * CELL, y1 = (26 + deep) * CELL;
    const out = { mid: 0, held: 0, gave: 0, apart: Infinity, slowest: Infinity, inWall: 0 };
    for (let tick = 1; tick <= 3000 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      updateMarches(marches, () => gr, members, M, DT, tick);
      if (tick > 90 && !g.pDone) out.slowest = Math.min(out.slowest, g.v / g.speed);
      for (let j = 0; j + K <= count; j += K) {
        let sum = 0, level = false;
        for (let q = j; q < j + K; q++) {
          const i = g.order[q], c = g.flowFile[q], from = Math.abs(g.mT[i] - (c - (K - 1) / 2) * sp) / sp;
          sum += g.mT[i];
          if (g.mX[i] > x0 && g.mX[i] < x1) level = true;
          // (a member's whole body clear of the stub)
          const nx = Math.max(x0, Math.min(g.mX[i], x1)), ny = Math.min(g.mY[i], y1);
          if (Math.hypot(nx - g.mX[i], ny - g.mY[i]) < soldier.radius - 1e-6) out.inWall++;
          if (c >= K - K / 4) out.held = Math.max(out.held, level ? from : 0);
          if (c < K / 4 && level) out.gave = Math.max(out.gave, from);
        }
        if (!level) continue;
        out.mid = Math.max(out.mid, Math.abs(sum / K) / sp);
        for (let q = j; q < j + K; q++) for (let p = 0; p < count; p++) {
          const a = g.order[q], b = g.order[p];
          if (a !== b) out.apart = Math.min(out.apart, Math.hypot(g.mX[a] - g.mX[b], g.mY[a] - g.mY[b]) / sp);
        }
      }
    }
    expect(g.arrived).toBe(true);
    return out;
  };

  it('only the files that meet it give way, closing up on their neighbours: the far side of the row keeps its line', () => {
    // Two cells deep and two long: 3.3 files' worth of the row's left end
    const stub = past(28, 29, 2);
    expect(stub.inWall).toBe(0);
    expect(stub.gave).toBeGreaterThan(3);
    expect(stub.held).toBeLessThan(0.05);
    // (a row moving over as a whole would stand its middle about two spacings off the trail and slow the front rank to
    // half the pace)
    expect(stub.mid).toBeLessThan(1.4);
    expect(stub.slowest).toBeGreaterThan(0.6);
    // (no closer than where a row moves over as a whole: 0.73 of a spacing beside the wall below)
    expect(stub.apart).toBeGreaterThan(0.65);
  });

  it('beside a wall that goes on, the row moves over as a whole', () => {
    const wall = past(22, 44, 2);
    expect(wall.inWall).toBe(0);
    expect(wall.held).toBeGreaterThan(1);
    expect(wall.mid).toBeGreaterThan(2);
    expect(wall.apart).toBeGreaterThan(0.65);
  });
});

/** The members of march `g`, each always exactly on its place. */
function onPlaces(g: March, f: Formation, count: number): MarchMembers {
  return {
    n: count, alive: () => true, march: () => 0, leave: () => {}, x: i => (marchSlot(g, f.row[i], f.col[i]), SLOT.x),
    y: i => (marchSlot(g, f.row[i], f.col[i]), SLOT.y), row: i => f.row[i], col: i => f.col[i],
    state: () => 0,
  };
}

it('lays out the same long column through a gate when another march uses different trail samples between steps', () => {
  const run = (interleave: boolean): number => {
    // Keep the slope below the 0.5 cap so a missing sample cannot silently give the same pitch.
    const game = new Game(gate(25, [30, 31]), 180, mid(17), mid(30), 1, { trailStep: 2, narrowIn: 0.3, narrowOut: 0.3 });
    const g = game.order(mid(48), mid(30), false, { aspect: 1 });
    const members = onPlaces(g, game.f, game.count);
    const other = new Game(gate(20, [29]), 48, mid(14), mid(29));
    other.order(mid(45), mid(29));
    const hash = new Hasher();
    let deepest = 0;
    for (let tick = 1; tick <= 180; tick++) {
      if (interleave) other.step();
      game.ground.tick = tick;
      game.ff.maintain(tick);
      updateMarches(game.marches, () => game.gr, members, game.M, DT, tick);
      deepest = Math.max(deepest, g.rear - g.lead);
      hash.typed(g.mX, game.count);
      hash.typed(g.mY, game.count);
    }
    expect(g.x).toBeGreaterThan(mid(25));
    // The gate stretches the column beyond the initial 256 half-step samples.
    expect(deepest).toBeGreaterThan(256 * game.M.trailStep / 2);
    return hash.digest();
  };
  const alone = run(false);
  // Reference trajectory with slopes computed on demand. A stale sample after a wider look-ahead
  // can change the places in both runs identically.
  expect(alone).toBe(2380034809);
  expect(run(true)).toBe(alone);
});

describe('the room beside a wall', () => {
  const ground = (grid: TestGrid): GridGround => new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: new FlowFields(N, N, [grid]) });
  const march = (width: number): March => ({ width, open: width + 6 }) as March;

  it('measures the room along any line to the first solid cell, less the clearance, and is open beyond the column width', () => {
    const wall: number[][] = [];
    for (let y = 10; y <= 40; y++) wall.push([30, y]);
    const gr = ground(plain(N, wall)), g = march(200);
    // The room along a line with no wall end near it, either way round
    const room = (m: March, x: number, y: number, dx: number, dy: number): number => {
      endAt(gr, m, M, x, y, dx, dy, 1);
      const right = END.room;
      endAt(gr, m, M, x, y, dx, dy, -1);
      expect([END.room, END.x, END.y]).toEqual([right, dx, dy]);
      return right;
    };
    // Two and a half cells east of the point, square on
    expect(room(g, mid(27), mid(20), 1, 0)).toBeCloseTo(2.5 * CELL - M.chokePad, 6);
    // The same wall along a diagonal is further away by √2
    expect(room(g, mid(27), mid(20), Math.SQRT1_2, Math.SQRT1_2)).toBeCloseTo(2.5 * CELL * Math.SQRT2 - M.chokePad, 6);
    // Away from the wall nothing stands within the column's width
    expect(room(g, mid(27), mid(20), -1, 0)).toBe(g.open);
    expect(room(march(60), mid(27), mid(20), 1, 0)).toBe(66);
    expect([onSolid(gr, mid(30), mid(20)), onSolid(gr, mid(29), mid(20)), onSolid(gr, -1, mid(20))]).toEqual([true, false, true]);
  });

  it('keeps the end of a rank on the end of a wall it has just passed, and on nothing smaller', () => {
    const wall: number[][] = [];
    for (let y = 10; y <= 40; y++) wall.push([30, y]);
    const gr = ground(plain(N, wall)), g = march(200);
    // Heading east below the wall's end, just past it: the line to the left (north) runs up the wall's far face
    const x = 31.3 * CELL, y = 42.5 * CELL;
    endAt(gr, g, M, x, y, 0, -1, -1);
    // The left half is turned back onto that face, and ends on it within a few cells of the wall's end
    expect(END.x).toBeLessThan(0);
    expect(END.room).toBeLessThan(3 * CELL);
    expect(Math.abs(x + END.x * (END.room + M.chokePad) - 31 * CELL)).toBeLessThan(1);
    expect(y + END.y * END.room).toBeLessThan(41 * CELL);
    // The right half, with nothing behind it, is the plain line
    endAt(gr, g, M, x, y, 0, 1, 1);
    expect([END.x, END.y, END.room]).toEqual([0, 1, g.open]);
    // Mirrored, heading west with the wall on the right, it is the right half that turns back, the other way round
    endAt(gr, g, M, 29.7 * CELL, y, 0, -1, 1);
    expect(END.x).toBeGreaterThan(0);
    expect(Math.abs(29.7 * CELL + END.x * (END.room + M.chokePad) - 30 * CELL)).toBeLessThan(1);
    // Further past the end the wall no longer holds the rank
    endAt(gr, g, M, 34 * CELL, y, 0, -1, -1);
    expect([END.x, END.y, END.room]).toEqual([0, -1, g.open]);
    // A rock, which the rank passes on both sides, holds nothing
    const rock = ground(plain(N, [[30, 39], [30, 40]]));
    endAt(rock, g, M, x, y, 0, -1, -1);
    expect([END.x, END.y, END.room]).toEqual([0, -1, g.open]);
    // Nor does a wall straight behind the point, where the trail comes out of it
    endAt(gr, g, M, 31.2 * CELL, mid(25), 0, -1, -1);
    expect([END.x, END.y, END.room]).toEqual([0, -1, g.open]);
  });

  /**
   * A march round the end of a wall with members always exactly on their places. Over the whole march and every
   * recorded trail point under the column: `inWall` counts rank ends standing in a solid cell, `jump` is the largest
   * change of a usable width between neighbouring points, and `gap` is the mean distance a rank end stops short of a
   * wall that stands within the column's width along its line. On the inside of a turn, `past` is the furthest a
   * usable width reaches beyond both the trail's turning radius and the width across the route, and `held` counts
   * the points where the room along the cross-section does reach beyond both. `turn` is the smallest cosine between
   * the cross-sections of neighbouring points, on either side of the trail. The wall runs down to row `end`.
   */
  const round = (count: number, end = 30): { inWall: number; jump: number; gap: number; width: number; past: number; held: number; turn: number } => {
    const wall: number[][] = [];
    for (let y = 1; y <= end; y++) wall.push([30, y], [31, y]);
    const grid = plain(N, wall);
    const ff = new FlowFields(N, N, [grid]);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
    const f = lineFormation(Array<FormationUnit>(count).fill(soldier), mid(42), mid(14), 0, -1);
    const marches: March[] = [];
    const g = createMarch(marches, gr, M, {
      layer: 0, x: mid(18), y: mid(14), destX: mid(42), destY: mid(14), destCell: gr.cellAt(mid(42), mid(14)), hold: false,
      fx: 0, fy: -1, formation: f,
    });
    const members = onPlaces(g, f, count);
    const solid = (x: number, y: number): boolean => grid.block[grid.cell(Math.floor(x / CELL), Math.floor(y / CELL))] === 1;
    const reach = (x: number, y: number, dx: number, dy: number): number => {
      for (let d = 0; d <= g.width; d += 0.5) if (solid(x + dx * d, y + dy * d)) return d;
      return -1;
    };
    let inWall = 0, jump = 0, gap = 0, n = 0, past = 0, held = 0, turn = 1;
    for (let tick = 1; tick <= 3000 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      updateMarches(marches, () => gr, members, M, DT, tick);
      if (tick % 10) continue;
      // Straight from the trail's buffer: heading at 2, widths across the route at 4, room at 14, usable widths at 16
      const t = g.trail, at = (k: number): number => ((g.head + k) % g.cap) * TRAIL;
      for (let k = 1; k < g.cap - 1; k++) {
        const o = at(k), a = at(k + 1), b = at(k - 1);
        const c = t[a + 2] * t[b + 3] - t[a + 3] * t[b + 2];
        if (Math.abs(c) < 1e-6) continue;
        const side = c > 0 ? 1 : 0, most = Math.max((2 * M.trailStep) / Math.abs(c), t[o + 4 + side]);
        past = Math.max(past, t[o + 16 + side] - most);
        if (t[o + 14 + side] > most + 1) held++;
      }
      let pl = -1, pr = -1, plx = 0, ply = 0, pmx = 0, pmy = 0;
      for (let b = Math.min(g.lead, g.rec); b < g.lead + 300; b += M.trailStep) {
        trailAt(g, M, b);
        const { x, y, L, R, lx, ly, llx, lly } = TP;
        if (pl >= 0) {
          jump = Math.max(jump, Math.abs(L - pl), Math.abs(R - pr));
          turn = Math.min(turn, lx * plx + ly * ply, llx * pmx + lly * pmy);
        }
        [pl, pr, plx, ply, pmx, pmy] = [L, R, lx, ly, llx, lly];
        if (solid(x, y)) continue;
        for (const [w, sx, sy] of [[L, -llx, -lly], [R, lx, ly]]) {
          const d = reach(x, y, sx, sy);
          if (d < 0) continue;
          if (w > d) inWall++;
          gap += Math.max(0, d - w);
          n++;
        }
      }
    }
    expect(g.arrived).toBe(true);
    return { inWall, jump, gap: gap / n, width: g.width, past, held, turn };
  };

  it('ranks rounding the end of a wall keep within the room along their own line, without a jump, without standing in it and without reaching past the centre of the turn', () => {
    const r = round(40);
    expect(r.inWall).toBe(0);
    expect(r.jump).toBeLessThanOrEqual(M.narrowOut * M.trailStep + 1e-6);
    // The column narrows for the bend (`bendShare`) rather than fill the room beside the wall end, but it does not
    // keep further from the wall than its marching width leaves
    expect(r.gap).toBeLessThan(r.width);
    expect(r.past).toBeLessThanOrEqual(1e-9);
    // Neither half of a rank swings more than this from one trail point to the next, the half that stays on the wall
    // end included
    expect(r.turn).toBeGreaterThan(Math.cos(0.4));
    // Twice as wide, the column turns round the wall end tighter than the room beside it is wide
    const wide = round(80);
    expect(wide.held).toBeGreaterThan(0);
    expect(wide.past).toBeLessThanOrEqual(1e-9);
  });
  it('a wide column through a gap at the end of a wall never has a rank end for end from the next', () => {
    // 200 abreast through three cells: narrow places follow each other in different directions while the column
    // turns, and one carried back along the trail meets headings it runs along
    expect(round(200, 55).turn).toBeGreaterThan(0);
  });
});

describe('a march among scattered obstacles', () => {
  /**
   * A march with members always exactly on their places, from west to east through a field of single blocked cells
   * three cells apart, every other column of them a cell lower: the route a single unit takes winds between them
   * and never sees more than a few cells ahead. Returns how far the front rank's heading turned in all, in radians,
   * and whether the march arrived.
   */
  const weave = (count: number): { turned: number; arrived: boolean } => {
    const bars: number[][] = [];
    for (let i = 0; i < 11; i++) for (let j = 0; j < 8; j++) bars.push([14 + 3 * i, 23 + 2 * j + (i & 1)]);
    const grid = plain(N, bars);
    const ff = new FlowFields(N, N, [grid]);
    const gr = new GridGround({ w: N, h: N, cellSize: CELL, block: grid.block, fields: ff });
    const f = lineFormation(Array<FormationUnit>(count).fill(soldier), mid(54), mid(30), 1, 0);
    const marches: March[] = [];
    const g = createMarch(marches, gr, M, {
      layer: 0, x: mid(6), y: mid(30), destX: mid(54), destY: mid(30), destCell: gr.cellAt(mid(54), mid(30)), hold: false,
      fx: 1, fy: 0, formation: f,
    });
    const members = onPlaces(g, f, count);
    let turned = 0, was = Math.atan2(g.hy, g.hx);
    for (let tick = 1; tick <= 3000 && !g.arrived; tick++) {
      gr.tick = tick;
      ff.maintain(tick);
      updateMarches(marches, () => gr, members, M, DT, tick);
      const now = Math.atan2(g.hy, g.hx);
      turned += Math.abs(now - was);
      was = now;
    }
    return { turned, arrived: g.arrived };
  };

  it('the ranks face along the route as a whole and do not swing with every bend of it', () => {
    // Facing along each stretch of the route, the heading turns through some ten radians on the way
    for (const count of [40, 120, 300]) {
      const r = weave(count);
      expect(r.arrived).toBe(true);
      expect(r.turned).toBeLessThan(3);
    }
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
    // With everybody free the front rank goes on at the march pace
    game.run(100);
    expect(g.v).toBeCloseTo(90, 2);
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
    expect(pace({})).toBeCloseTo(90, 5);
    expect(pace({ speedScale: 0.5 })).toBeCloseTo(45, 5);
    expect(pace({ speedAt: () => 0.8 })).toBeCloseTo(72, 5);
    // A factor of the heading moves the front rank further each step; its speed is still reported without it
    expect(pace({ headingScale: () => 1.2 })).toBeCloseTo(90, 5);
    // Ground that cannot be walked under the front rank falls back to the cell the probe walked through, then to 1
    expect(pace({ speedAt: () => 0 })).toBeCloseTo(90, 5);
    // Asked once for the front rank's own cell and, that being no ground to walk on, once more for the trail's
    let asked = 0;
    expect(pace({ speedAt: () => (asked++ % 2 ? 0.5 : 0) })).toBeCloseTo(45, 5);
  });

  it('every place moves as far as the front rank, the heading factor included', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const base = game.ground;
    game.gr = new Proxy(base, { get: (o, k) => (k === 'headingScale' ? () => 1.2 : Reflect.get(o, k)) });
    const g = game.order(mid(50), mid(30));
    game.run(300);
    for (let r = 0; r < g.rows; r++) {
      const { slow, fast } = rankSpeeds(g, r);
      expect(slow).toBeCloseTo(g.v * 1.2, 6);
      expect(fast).toBeCloseTo(g.v * 1.2, 6);
    }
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
    const r = marchRules(0.5, { leadTime: 0.2 });
    expect([r.scale, r.turnR, r.trailStep, r.chokeMin, r.lookMin, r.probePad, r.widthMax]).toEqual([0.5, 20, 6, 16, 160, 24, Infinity]);
    expect(marchRules(0.5, { widthMax: 120 }).widthMax).toBe(120);
    expect([r.narrowIn, r.bendShare, r.leadTime, r.axisFrom, r.axisFull, r.pushAhead]).toEqual([M.narrowIn, M.bendShare, 0.2, 0.5, 0.3, Infinity]);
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
  it('brings every member round the right-angle turn within the corridor', () => {
    const cells: number[][] = [];
    // Open: rows 10–14 for columns 2–44, then columns 40–44 down to row 50
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const east = y >= 10 && y <= 14 && x >= 2 && x <= 44, south = x >= 40 && x <= 44 && y >= 10 && y <= 50;
        if (!east && !south) cells.push([x, y]);
      }
    }
    const game = new Game(plain(N, cells), 80, mid(8), mid(12));
    for (let i = 0; i < game.count; i++) game.uy[i] = mid(12) + (Math.floor(i / 8) - 4.5) * 12;
    const g = game.order(mid(42), mid(46));
    const turned = new Set<number>();
    let outside = false;
    game.run(2500, () => {
      if (g.arrived) return;
      for (let i = 0; i < game.count; i++) {
        const x = game.ux[i], y = game.uy[i];
        if (y > mid(15)) {
          outside ||= x < 40 * CELL || x >= 45 * CELL;
          turned.add(i);
        }
      }
    });
    expect(outside).toBe(false);
    expect(turned.size).toBe(game.count);
    expect(g.arrived).toBe(true);
    expect(game.uy.every(y => y > mid(40))).toBe(true);
  });
});

describe('rerouteMarch', () => {
  it('looks past a passage midpoint at the probe when no waypoint has clearance on both sides', () => {
    const game = new Game(plain(N), 80, mid(30), mid(30));
    const g = game.order(mid(50), mid(30)), gr = game.gr;
    const x = mid(30), y = mid(30), goal = mid(5);
    g.x = x;
    g.y = y;
    // The first cell of the return route overlaps a passage centred on the front.
    gr.crossSection = px => px === x - CELL ? { axisX: 1, axisY: 0, negative: CELL, positive: 3 * CELL } : undefined;
    gr.lineBlocked = (_ax, ay, bx) => ay !== y || bx === goal;
    expect(continuesAhead(gr, g, M, goal, y, gr.cellAt(goal, y))).toBe(false);
  });

  it('only checks the sides of the last visible waypoint on a clear approach', () => {
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(40), mid(30)), gr = game.gr;
    const x = mid(10), y = mid(30), goal = mid(50);
    g.x = x;
    g.y = y;
    let sides = 0, furthest = x;
    gr.lineBlocked = (_ax, ay, bx) => {
      if (bx === goal) return true;
      if (ay !== y) sides++;
      else furthest = Math.max(furthest, bx);
      return false;
    };
    expect(continuesAhead(gr, g, M, goal, y, gr.cellAt(goal, y))).toBe(true);
    expect(furthest - x).toBe(M.lookMin);
    expect(sides).toBe(2); // One clear ray per side settles the choice for the full look-ahead.
  });

  /** A column of two ranks of 40, marching east for ten seconds. */
  function marching(): { game: Game; g: March } {
    const game = new Game(plain(N), 80, mid(10), mid(30));
    const units = Array.from({ length: 80 }, (_, i) => ({ ...game.unit, row: i < 40 ? 0 : 1 }));
    const g = game.order(mid(50), mid(30), false, {}, units);
    game.run(300);
    return { game, g };
  }

  it('wheels onto a route that leads on: the front rank stays and the probe starts again from it', () => {
    const { game, g } = marching();
    const x = g.x, y = g.y;
    expect(rerouteMarch(game.gr, g, M, mid(52), mid(40), game.ground.cellAt(mid(52), mid(40)), false, 0, 1)).toBe(false);
    expect([g.destX, g.destY, g.fx, g.fy]).toEqual([mid(52), mid(40), 0, 1]);
    expect(Math.hypot(g.x - x, g.y - y)).toBeLessThan(M.trailStep);
    game.spotX.fill(mid(52));
    game.spotY.fill(mid(40));
    game.run(2000);
    expect(g.arrived).toBe(true);
    expect([g.x, g.y]).toEqual([mid(52), mid(40)]);
  });

  it('turns round for a route behind it: the front rank leads on from where it stands and the column is laid out behind it', () => {
    const { game, g } = marching();
    const last = g.rows - 1, goal = mid(4);
    const rear = (): number => {
      let x = 0;
      for (let i = g.rowStart[last]; i < g.rowStart[last + 1]; i++) x += g.mX[i];
      return x / g.rowN[last];
    };
    const front = g.x, lat = Array.from(g.mLat.subarray(0, g.rowStart[1]));
    expect(rear()).toBeLessThan(front);
    expect(rerouteMarch(game.gr, g, M, goal, mid(30), game.ground.cellAt(goal, mid(30)), false, -1, 0)).toBe(true);
    expect(g.hx).toBeLessThan(-0.99);
    // The front rank stays where it was, and the last rank's places are on the far side of it from the goal now
    expect(Math.abs(g.x - front)).toBeLessThan(1);
    expect(rear()).toBeGreaterThan(front);
    // Every member keeps the side it marches on: the places of a rank are mirrored
    expect(Array.from(g.mLat.subarray(0, g.rowStart[1]))).toEqual(lat.reverse().map(v => -v));
    for (let i = 0; i < game.count; i++) {
      game.f.col[i] = g.rowN[game.f.row[i]] - 1 - game.f.col[i];
      game.f.fl[i] = -game.f.fl[i];
      game.spotX[i] = goal - (game.spotX[i] - mid(50));
    }
    // The front rank sets off at once
    game.run(30);
    expect(g.v).toBeGreaterThan(50);
    game.run(3000);
    expect(g.arrived).toBe(true);
  });

  it('pivots about its middle for a route to the side: it forms up again along the route with the ranks it has', () => {
    const { game, g } = marching();
    const [cx, cy] = game.centre();
    expect(rerouteMarch(game.gr, g, M, cx, mid(55), game.ground.cellAt(cx, mid(55)), false, 0, 1)).toBe(false);
    expect(g.hy).toBeGreaterThan(0.99);
    // The front rank is ahead of the middle of where the members stand by less than the column was long
    expect(g.y).toBeGreaterThan(cy);
    expect(Math.abs(g.x - cx)).toBeLessThan(CELL);
    game.spotX.fill(cx);
    game.spotY.fill(mid(55));
    game.run(2000);
    expect(g.arrived).toBe(true);
  });

  it('a march told where its front rank stands forms up behind that point', () => {
    const game = new Game(plain(N), 80, mid(30), mid(30));
    const units = Array.from({ length: 80 }, (_, i) => ({ ...game.unit, row: i < 40 ? 0 : 1 }));
    game.order(mid(50), mid(30), false, {}, units);
    const order = {
      layer: 0, x: mid(30), y: mid(30), destX: mid(4), destY: mid(30), destCell: game.ground.cellAt(mid(4), mid(30)), hold: false,
      fx: -1, fy: 0, formation: game.f,
    };
    const round = createMarch([], game.gr, M, order), led = createMarch([], game.gr, M, { ...order, lead: true });
    // Formed up round the point, the front rank is half the column ahead of it; led from it, the front rank stands there
    expect(round.x).toBeLessThan(mid(30) - CELL / 2);
    expect(Math.abs(led.x - mid(30))).toBeLessThan(1);
    expect(led.mX[led.rowStart[led.rows] - 1]).toBeGreaterThan(round.mX[round.rowStart[round.rows] - 1] + CELL / 2);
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
    expect([g.pDone, g.pBarred]).toEqual([false, true]);
    expect(g.px).toBeLessThan(x + 0.5);
    expect(g.px).toBeGreaterThanOrEqual(x - 2 * M.scale);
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
    expect(Object.keys(SLOT)).toEqual(['x', 'y', 'hx', 'hy', 'cx', 'cy', 'b', 'l', 'half', 'v', 'vx', 'vy', 'rad', 'd', 'home', 'onLine', 'empty', 'stands']);
    expect(Object.keys(STEER)).toEqual(['vx', 'vy', 'speed', 'apart']);
    expect(Object.keys(TP)).toEqual(['x', 'y', 'hx', 'hy', 'L', 'R', 'lx', 'ly', 'llx', 'lly', 'EL', 'ER']);
    expect([FOLLOW_SLOT, FOLLOW_SQUEEZE, FOLLOW_APART]).toEqual([0, 1, 2]);
    const game = new Game(plain(N), 40, mid(10), mid(30));
    const g = game.order(mid(50), mid(30));
    marchSlot(g, game.f.row[0], game.f.col[0]);
    const first = { ...SLOT };
    marchSlot(g, game.f.row[39], game.f.col[39]);
    expect({ ...SLOT }).not.toEqual(first);
  });
});

describe('forming up', () => {
  it('faces the first visible stretch on a blocked route and the goal in the open', () => {
    const game = new Game(gate(30, [5, 6, 7]), 40, mid(12), mid(40));
    const march = game.order(mid(50), mid(40));
    trailAt(march, game.M, march.lead + 100);
    const { hx, hy } = TP;
    expect(hy).toBeLessThan(-0.7);
    expect(Math.hypot(hx, hy)).toBeCloseTo(1, 9);
    // In the open there is nothing to look along: the column faces the goal
    const open = new Game(plain(N), 40, mid(12), mid(40));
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
      marchSlot(game.g, game.f.row[i], game.f.col[i]);
      if (!game.ground.standable(SLOT.x, SLOT.y) || game.ground.lineBlocked(SLOT.cx, SLOT.cy, SLOT.x, SLOT.y)) n++;
    }
    return n;
  };

  it('every place can be walked to, where a straight column would stand across a wall', () => {
    // A deep column (aspect 0.3: twenty ranks of four, 300 deep) forms up three cells from the edge of the map,
    // heading away from it: laid out straight round the centre, its rear ranks would stand in the edge
    const along = new Game(plain(N), 80, mid(3), mid(30));
    along.order(mid(40), mid(30), false, { aspect: 0.3 });
    expect(cutOff(along)).toBe(0);
    // The ranks are neither stretched nor closed up, and the rear of the last one is behind the centre, as far back
    // as there was room for: clear of the edge, which is one cell wide
    const g = along.g, last = g.rows - 1;
    expect(rankSpan(g, last).mid - rankSpan(g, 0).mid).toBeCloseTo(g.depth - 15, 6);
    trailAt(g, along.M, rankSpan(g, last).rear + g.rowD[last] / 2);
    expect(TP.x).toBeGreaterThan(CELL);
    expect(TP.x).toBeLessThan(mid(3) - CELL);
    // And the column marches off and arrives
    along.run(3000);
    expect(along.g.arrived).toBe(true);
  });

  it('a goal nearer than the column is deep is reached at once', () => {
    const game = new Game(plain(N), 80, mid(20), mid(30));
    const g = game.order(mid(22), mid(30), false, { aspect: 0.3 });
    expect(g.depth).toBeGreaterThan(2 * CELL);
    expect([g.pDone, g.lead]).toEqual([true, 0]);
    game.run(600);
    expect(g.arrived).toBe(true);
    for (let i = 0; i < 80; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
  });
});

describe('wheeling round a bend', () => {
  // Measure along a trail on open ground so that a change of pace cannot hide a second contraction.
  function bendTrail(parts: [number, number][], count = 180) {
    const game = new Game(plain(N), count, mid(16), mid(16));
    const g = game.order(mid(50), mid(50));
    let x = mid(16), y = mid(16), angle = 0;
    layTrail(g, M, x, y, 1, 0, false);
    const front: number[] = [];
    for (const [steps, turn] of parts) {
      for (let i = 0; i < steps; i++) {
        angle += turn;
        g.phx = Math.cos(angle);
        g.phy = Math.sin(angle);
        x += M.trailStep * g.phx;
        y += M.trailStep * g.phy;
        addPoint(game.gr, g, M, x, y, -1, false);
        usable(g, M);
        front.push(widthAt(g, M, g.ahead));
      }
    }
    const total = front.length;
    const width = (step: number) => widthAt(g, M, g.rec + (total - step) * M.trailStep);
    return { g, width, total, front };
  }

  it.each([-1, 1])('draws in without reopening on the short straight before a hairpin (direction %s)', dir => {
    const straight = 36, gentle = 10, gap = 12, entry = straight + gentle + gap;
    const { g, width, front } = bendTrail([[straight, 0], [gentle, 0.05 * dir], [gap, 0], [28, 0.1 * dir], [straight, 0]], 96);
    expect(width(0)).toBeCloseTo(g.width + 2 * soldier.radius);
    // Check the front as the probe discovers the turn as well as later ranks on the completed trail.
    // Here the probe sees less than two widths ahead, so the first ranks have only part of the arc to go by.
    expect(g.ahead).toBeLessThan(2 * g.width);
    const lead = Math.round(g.ahead / M.trailStep);
    for (let step = straight; step < entry; step++) {
      expect(front[lead + step]).toBeLessThanOrEqual(front[lead + step - 1] + 1e-6);
      expect(width(step + 1)).toBeLessThanOrEqual(width(step) + 1e-6);
    }
    expect(width(straight + gentle)).toBeGreaterThan(width(entry) + 2 * soldier.radius);
  });

  it.each([0, 0.05])('keeps its files together between tight arcs (turn %s per step) and opens out afterwards', middle => {
    const leg = 16, between = 8, straight = 36;
    const { g, width, total } = bendTrail([[leg, 0.1], [between, middle], [leg, 0.1], [straight, 0]]);
    const tight = width(leg / 2);
    expect(tight).toBeLessThan(g.width / 2);
    // Less than one extra file before the second arc, then back to marching width.
    for (let step = leg; step <= leg + between; step++) expect(width(step) - tight).toBeLessThan(2 * soldier.radius);
    expect(width(total)).toBeCloseTo(g.width + 2 * soldier.radius);
  });

  it('rounds the end of the wall while members keep up with their places', () => {
    const wall: number[][] = [];
    for (let x = 1; x <= 30; x++) wall.push([x, 30]);
    const game = new Game(plain(N, wall), 60, mid(10), mid(22));
    const g = game.order(mid(10), mid(40));
    let worst = 0, ticks = 0;
    // Counted once the column has formed up and marches
    game.run(2500, () => {
      if (g.arrived) return;
      ticks++;
      if (ticks < 150) return;
      for (let i = 0; i < 60; i++) {
        // A member that has left for its spot keeps no place, nor does one stepping aside past the wall end
        if (game.grp[i] < 0 || game.apart[i]) continue;
        marchSlot(g, game.f.row[i], game.f.col[i]);
        worst = Math.max(worst, Math.hypot(SLOT.x - game.ux[i], SLOT.y - game.uy[i]));
      }
    });
    expect(g.arrived).toBe(true);
    // Folded round the wall end, a rank keeps as narrow as the room folded it while it opens out again: its outer
    // places draw in a little faster than the members there can step sideways, the ranks catching up at no more than
    // `catchUp` times the march pace
    expect(worst).toBeLessThan(CELL * 0.66);
    expect(ticks).toBeLessThan(1800);
  });
});

describe('arriving across the facing of the formation at the goal', () => {
  it('the places take their members round to their spots, and everybody gets there', () => {
    // Round the end of the wall and back along it: the column arrives heading west, the formation at the goal faces south
    const wall: number[][] = [];
    for (let x = 1; x <= 30; x++) wall.push([x, 30]);
    const game = new Game(plain(N, wall), 60, mid(10), mid(22));
    const g = game.order(mid(10), mid(40));
    let inWall = 0;
    game.run(2500, () => {
      if (g.arrived) return;
      // Members keeping their places whose body reaches into the wall
      for (let i = 0; i < 60; i++) if (game.grp[i] >= 0 && game.ux[i] < 31 * CELL + 5.5 && game.uy[i] > 30 * CELL - 5.5 && game.uy[i] < 31 * CELL + 5.5) inWall++;
    });
    expect(g.arrived).toBe(true);
    // The member aims at its place, not along the chord of the place's path, which would cut the corner of the wall
    // end and reach into it more often
    expect(inWall).toBeLessThan(75);
    for (let i = 0; i < 60; i++) expect(Math.hypot(game.ux[i] - game.spotX[i], game.uy[i] - game.spotY[i])).toBeLessThan(1);
  });
});

describe('straightening a route that keeps its distance from walls', () => {
  it('keeps the probe clear of the wall end on a route with clearance costs', () => {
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
    const game = new Game(grid, 100, mid(20), mid(40));
    const g = game.order(mid(40), mid(40));
    let near = Infinity;
    game.run(4000, () => {
      // The end of the wall is the south side of cell (30, 54)
      near = Math.min(near, Math.hypot(g.px - Math.max(30 * CELL, Math.min(31 * CELL, g.px)), g.py - 55 * CELL));
    });
    expect(g.arrived).toBe(true);
    expect(near).toBeGreaterThan(24);
  });
});

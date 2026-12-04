import {
  BucketGrid, cornerFree, createMarch, FlowFields, GridGround, lineFormation, MARCH_SLOT as SLOT, marchRules, STEER, STEER_APART, STEER_KEEP,
  STEER_LEAVE, steerMember, updateMarches, type Formation, type FormationUnit, type GridGroundOptions, type March, type MarchCrossSection,
  type MarchMembers, type MarchRules,
} from '../src/index.js';

export const CELL = 32, DT = 1 / 30;
/** The map: a river `RIVER` cells across running north to south down the middle, with one bridge `BRIDGE` cells wide. */
export const W = 130, H = 116;
/** The bridge, in cells: its middle, half its width and half its length. It may run at any angle to the grid. */
const CX = W / 2 + 0.4023, CY = H / 2 + 0.302, HALF_W = 1.55, HALF_L = 6.25;

/** The ground of a river crossed by one oblique bridge: the deck's edges are exact, not cell borders. */
class BridgeGround extends GridGround {
  constructor(options: GridGroundOptions, readonly dx: number, readonly dy: number) {
    super(options);
  }

  along(x: number, y: number): number {
    return (x / CELL - CX) * this.dx + (y / CELL - CY) * this.dy;
  }

  across(x: number, y: number): number {
    return -(x / CELL - CX) * this.dy + (y / CELL - CY) * this.dx;
  }

  crossSection(x: number, y: number): MarchCrossSection | undefined {
    const u = this.across(x, y);
    if (Math.abs(this.along(x, y)) > HALF_L || Math.abs(u) > HALF_W) return undefined;
    return { axisX: -this.dy, axisY: this.dx, negative: (HALF_W + u) * CELL, positive: (HALF_W - u) * CELL };
  }

  override standable(x: number, y: number): boolean {
    return this.lineReach(x, y, x, y) === 1;
  }

  /** How much of the walk a body of `radius` can make before it touches water or the map's rim. */
  override lineReach(ax: number, ay: number, bx: number, by: number, radius = 0): number {
    const r = radius / CELL, length = HALF_L + r, width = HALF_W - r;
    const edge = (a: number, b: number, lo: number, hi: number): number =>
      a < lo || a > hi ? 0 : b < lo ? (lo - a) / (b - a) : b > hi ? (hi - a) / (b - a) : 1;
    const rim = Math.min(edge(ax / CELL, bx / CELL, 1 + r, W - 1 - r), edge(ay / CELL, by / CELL, 1 + r, H - 1 - r));
    const a = this.along(ax, ay), b = this.along(bx, by), u = this.across(ax, ay), v = this.across(bx, by);
    const da = b - a, du = v - u;
    let enter = 0, leave = 1;
    if (da === 0) {
      if (Math.abs(a) >= length) return rim;
    } else {
      const t0 = (-length - a) / da, t1 = (length - a) / da;
      enter = Math.max(0, Math.min(t0, t1));
      leave = Math.min(1, Math.max(t0, t1));
      if (leave <= enter) return rim;
    }
    if (Math.abs(u + du * enter) > width) return Math.min(rim, enter);
    const end = u + du * leave;
    return Math.min(rim, Math.abs(end) <= width ? 1 : (Math.sign(end) * width - u) / du);
  }

  probeBlocked(ax: number, ay: number, bx: number, by: number): boolean {
    return this.lineBlocked(ax, ay, bx, by);
  }
}

/** Four classes, 549 members: about 16 ranks some 660 wide, the slowest setting the pace. */
const CLASSES: FormationUnit[] = [
  { row: 0, radius: 7.5, speed: 60 },
  { row: 1, radius: 7, speed: 40 },
  { row: 2, radius: 7, speed: 36 },
  { row: 3, radius: 8.5, speed: 33 },
];
const ARMY = [100, 250, 150, 49];
/** The column marches at this share of the slowest member's speed. */
const PACE = 0.85;
/** A member gathers and loses speed at this many times its own speed per second. */
const ACCEL = 4;

export interface BridgeSample {
  /** Seconds since the order. */
  t: number;
  /** The front rank's speed. */
  v: number;
  /** Mean and largest distance of the members keeping their places from those places, and the members off their places. */
  lag: number;
  lagMax: number;
  apart: number;
  /** Members keeping their places whose place is more than 5 behind them, and those of them moving forward faster than 6 all the same. */
  behind: number;
  slid: number;
  /** Members keeping their places that mean to walk backwards (against their rank's direction, faster than 2). */
  back: number;
  /** Members that moved faster than 6 over the last half second at more than 120° from where they meant to go. */
  reversed: number;
  /** Largest fold (stretch ÷ depth) of any rank. */
  fold: number;
}

/**
 * A small game around the march system for one big column crossing a bridge far narrower than itself: the members
 * move as `steerMember` says, with inertia, never into a blocked cell, and overlapping members push apart.
 */
export class BridgeGame {
  readonly block = new Uint8Array(W * H);
  readonly ff: FlowFields;
  readonly ground: BridgeGround;
  readonly M: MarchRules;
  readonly n = ARMY.reduce((a, b) => a + b, 0);
  readonly units: FormationUnit[] = [];
  readonly ux = new Float64Array(this.n);
  readonly uy = new Float64Array(this.n);
  readonly vx = new Float64Array(this.n);
  readonly vy = new Float64Array(this.n);
  /** Where each member last meant to go (a unit vector). */
  readonly ix = new Float64Array(this.n);
  readonly iy = new Float64Array(this.n);
  readonly grp = new Int16Array(this.n).fill(-1);
  readonly home = new Uint8Array(this.n);
  readonly apart = new Uint8Array(this.n);
  readonly kept = new Uint8Array(this.n);
  private readonly buckets = new BucketGrid(W, H, CELL, this.n);
  private readonly alive = new Uint8Array(this.n).fill(1);
  readonly marches: March[] = [];
  readonly members: MarchMembers;
  f!: Formation;
  g!: March;
  tick = 0;
  /** Seconds until every member stood on its spot (−1: not yet), and until the last one left the bridge. */
  done = -1;
  crossed = -1;
  readonly samples: BridgeSample[] = [];

  /**
   * @param angle The bridge's direction, in degrees from east.
   * @param lat0, lat1 How far the start and the goal are off the bridge's middle line, in cells.
   * @param pushAll Whether members keeping their places push each other apart too.
   */
  constructor(readonly angle = 0, readonly lat0 = 0, readonly lat1 = 0, readonly pushAll = false, rules: Partial<MarchRules> = {},
    classes = CLASSES) {
    const { block } = this;
    const dx = Math.cos(angle * Math.PI / 180), dy = Math.sin(angle * Math.PI / 180);
    const dry = (x: number, y: number): boolean =>
      Math.abs((x - CX) * dx + (y - CY) * dy) >= HALF_L || Math.abs(-(x - CX) * dy + (y - CY) * dx) <= HALF_W;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const edge = x === 0 || y === 0 || x === W - 1 || y === H - 1;
        block[y * W + x] = edge || !dry(x, y) || !dry(x + 1, y) || !dry(x, y + 1) || !dry(x + 1, y + 1) ? 1 : 0;
      }
    }
    const cost = Uint16Array.from(block, b => b ? 0 : 10);
    this.ff = new FlowFields(W, H, [{ cost, canStep: () => true, canStepDiag: (a, b) => cornerFree(block, W, a, b) }]);
    this.ground = new BridgeGround({ w: W, h: H, cellSize: CELL, block, fields: this.ff }, dx, dy);
    this.M = marchRules(1, rules);
    ARMY.forEach((count, k) => {
      for (let j = 0; j < count; j++) this.units.push(classes[k]);
    });
    const sx = (CX - 40 * dx - lat0 * dy) * CELL, sy = (CY - 40 * dy + lat0 * dx) * CELL;
    const tx = (CX + 40 * dx - lat1 * dy) * CELL, ty = (CY + 40 * dy + lat1 * dx) * CELL;
    const start = lineFormation(this.units, sx, sy, tx - sx, ty - sy);
    this.ux.set(start.sx);
    this.uy.set(start.sy);
    this.members = {
      n: this.n,
      alive: () => true,
      march: i => this.grp[i],
      leave: i => {
        this.grp[i] = -1;
      },
      x: i => this.ux[i],
      y: i => this.uy[i],
      row: i => this.f.row[i],
      col: i => this.f.col[i],
      lateral: i => this.f.fl[i],
      apart: i => this.apart[i] !== 0,
      state: () => 0,
    };
    const l = Math.hypot(tx - sx, ty - sy), fx = (tx - sx) / l, fy = (ty - sy) / l;
    this.f = lineFormation(this.units, tx, ty, fx, fy, this.units.map((_, i) => ({ x: this.ux[i], y: this.uy[i] })));
    const slow = Math.min(...classes.map(c => c.speed));
    this.g = createMarch(this.marches, this.ground, this.M, {
      layer: 0, x: sx, y: sy, destX: tx, destY: ty, destCell: this.ground.cellAt(tx, ty), speed: slow * PACE, run: slow, hold: false, fx, fy,
      formation: this.f,
    });
    this.grp.fill(this.g.id);
    this.ix.fill(1);
    this.px = this.ux.slice();
    this.py = this.uy.slice();
  }

  private backSum = 0;
  private px: Float64Array;
  private py: Float64Array;

  private can(i: number, x: number, y: number): boolean {
    return this.ground.lineReach(this.ux[i], this.uy[i], x, y, this.units[i].radius) === 1;
  }

  /** Move member i to (nx, ny), or as far along the bridge or across it as its body can go. */
  private move(i: number, nx: number, ny: number): void {
    if (this.can(i, nx, ny)) {
      this.ux[i] = nx;
      this.uy[i] = ny;
      return;
    }
    const { dx, dy } = this.ground, x = this.ux[i], y = this.uy[i];
    const al = (nx - x) * dx + (ny - y) * dy, ac = -(nx - x) * dy + (ny - y) * dx;
    if (this.can(i, x + al * dx, y + al * dy)) {
      this.ux[i] = x + al * dx;
      this.uy[i] = y + al * dy;
    } else if (this.can(i, x - ac * dy, y + ac * dx)) {
      this.ux[i] = x - ac * dy;
      this.uy[i] = y + ac * dx;
    }
  }

  /** One step of member i towards the velocity (dvx, dvy), as far as its acceleration allows. */
  private drive(i: number, dvx: number, dvy: number): void {
    const dl = Math.hypot(dvx, dvy);
    if (dl > 1) {
      this.ix[i] = dvx / dl;
      this.iy[i] = dvy / dl;
    }
    const a = ACCEL * this.units[i].speed * DT;
    let ax = dvx - this.vx[i], ay = dvy - this.vy[i];
    const al = Math.hypot(ax, ay);
    if (al > a) {
      ax *= a / al;
      ay *= a / al;
    }
    const x0 = this.ux[i], y0 = this.uy[i];
    this.move(i, x0 + (this.vx[i] + ax) * DT, y0 + (this.vy[i] + ay) * DT);
    this.vx[i] = (this.ux[i] - x0) / DT;
    this.vy[i] = (this.uy[i] - y0) / DT;
  }

  /** One step of member i towards (x, y) at speed `sp`: straight where the line is clear, else along the goal's flow field. */
  private seek(i: number, x: number, y: number, sp: number): void {
    let dx = x - this.ux[i], dy = y - this.uy[i];
    if (this.ground.lineReach(this.ux[i], this.uy[i], x, y, this.units[i].radius) < 1) {
      // Out of sight: for the near end of the bridge, then along it
      const { dx: bx, dy: by } = this.ground, a = this.ground.along(this.ux[i], this.uy[i]);
      const to = a < -HALF_L - 0.5 ? -HALF_L - 0.25 : HALF_L + 1;
      dx = (CX + to * bx) * CELL - this.ux[i];
      dy = (CY + to * by) * CELL - this.uy[i];
    }
    const d = Math.hypot(dx, dy);
    const v = Math.min(sp, d / 0.3 + 8);
    if (d < 1e-3) this.drive(i, 0, 0);
    else this.drive(i, (dx / d) * v, (dy / d) * v);
  }

  step(): void {
    const { g, M, ground } = this;
    this.tick++;
    ground.tick = this.tick;
    this.ff.maintain(this.tick);
    updateMarches(this.marches, () => ground, this.members, M, DT, this.tick);
    this.kept.fill(0);
    let behind = 0, slid = 0, back = 0, lagSum = 0, lagMax = 0, kept = 0, apart = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.home[i]) continue;
      const u = this.units[i];
      if (this.grp[i] < 0) {
        const sx = this.f.sx[i], sy = this.f.sy[i];
        if (Math.hypot(sx - this.ux[i], sy - this.uy[i]) < 0.5) {
          this.ux[i] = sx;
          this.uy[i] = sy;
          this.vx[i] = this.vy[i] = 0;
          this.home[i] = 1;
        } else this.seek(i, sx, sy, g.speed);
        continue;
      }
      const what = steerMember(ground, g, M, this.f.row[i], this.f.col[i], this.f.fl[i], this.ux[i], this.uy[i], this.f.sx[i], this.f.sy[i],
        u.speed, u.speed, false);
      this.apart[i] = STEER.apart ? 1 : 0;
      if (what === STEER_LEAVE) this.grp[i] = -1;
      else if (what === STEER_KEEP) {
        this.kept[i] = STEER.apart ? 0 : 1;
        const ox = SLOT.x - this.ux[i], oy = SLOT.y - this.uy[i], d = Math.hypot(ox, oy);
        kept++;
        lagSum += d;
        if (d > lagMax) lagMax = d;
        if (STEER.apart) apart++;
        if (ox * SLOT.hx + oy * SLOT.hy < -5) {
          behind++;
          if (this.vx[i] * SLOT.hx + this.vy[i] * SLOT.hy > 6) slid++;
        }
        if (STEER.vx * SLOT.hx + STEER.vy * SLOT.hy < -2) back++;
        this.drive(i, STEER.vx, STEER.vy);
      } else if (what === STEER_APART) {
        apart++;
        if (ground.standable(SLOT.x, SLOT.y)) this.seek(i, SLOT.x, SLOT.y, STEER.speed);
        else this.seek(i, SLOT.cx, SLOT.cy, STEER.speed);
      }
    }
    this.buckets.build(this.n, this.ux, this.uy, this.alive);
    for (let i = 0; i < this.n; i++) {
      if (this.home[i]) continue;
      const ri = this.units[i].radius;
      let px = 0, py = 0, deepest = 0;
      this.buckets.forEachNear(this.ux[i], this.uy[i], ri + 10, j => {
        if (j === i || (!this.pushAll && this.kept[i] && this.kept[j])) return;
        const rr = ri + this.units[j].radius;
        const ox = this.ux[i] - this.ux[j], oy = this.uy[i] - this.uy[j], d2 = ox * ox + oy * oy;
        if (d2 >= rr * rr || d2 === 0) return;
        const dd = Math.sqrt(d2), share = (rr - dd) * (this.home[j] ? 1 : 0.5);
        px += (ox / dd) * share;
        py += (oy / dd) * share;
        if (share > deepest) deepest = share;
      });
      const l = Math.hypot(px, py);
      if (!l) continue;
      const push = (Math.min(l, deepest) / l) * (this.pushAll ? 0.5 : 0.15);
      this.move(i, this.ux[i] + px * push, this.uy[i] + py * push);
    }
    this.backSum += back;
    const t = this.tick * DT;
    if (this.crossed < 0) {
      let all = true;
      for (let i = 0; i < this.n && all; i++) all = this.ground.along(this.ux[i], this.uy[i]) > HALF_L;
      if (all) this.crossed = t;
    }
    if (this.done < 0 && this.home.every(h => h)) this.done = t;
    if (this.tick % 15 === 0) {
      let reversed = 0, fold = 1;
      for (let i = 0; i < this.n; i++) {
        const mx = this.ux[i] - this.px[i], my = this.uy[i] - this.py[i], d = Math.hypot(mx, my);
        this.px[i] = this.ux[i];
        this.py[i] = this.uy[i];
        if (this.grp[i] >= 0 && d * 2 > 6 && (this.ix[i] * mx + this.iy[i] * my) / d < -0.5) reversed++;
      }
      for (let r = 0; r < g.rows; r++) fold = Math.max(fold, g.rowLen[r] / g.rowD[r]);
      const live = g.alive && (!g.arrived || g.tail);
      this.samples.push({ t, v: live ? g.v : -1, lag: kept ? lagSum / kept : 0, lagMax, apart, behind, slid, back: this.backSum, reversed, fold });
      this.backSum = 0;
    }
  }

  /** Run until every member stands on its spot, at most `seconds`. */
  run(seconds = 400): this {
    while (this.done < 0 && this.tick * DT < seconds) this.step();
    return this;
  }

  /** Totals over the run, from the first step the front rank moved to its arrival. */
  summary() {
    const s = this.samples, from = s.findIndex(a => a.v > 0);
    let to = s.length - 1;
    while (to > from && s[to].v < 0) to--;
    const on = s.slice(from, to + 1);
    let crawl = 0, longest = 0, run = 0;
    for (const a of on) {
      if (a.v < 6) {
        crawl++;
        run++;
        if (run > longest) longest = run;
      } else run = 0;
    }
    const sum = (k: keyof BridgeSample): number => on.reduce((a, b) => a + b[k], 0);
    const r1 = (x: number): number => Math.round(x * 10) / 10;
    return {
      done: r1(this.done), crossed: r1(this.crossed), marchT: r1(on.length / 2),
      vMean: r1(sum('v') / on.length), vMin: r1(Math.min(...on.map(a => a.v))),
      crawlT: crawl / 2, crawlLongest: longest / 2,
      lagMean: r1(sum('lag') / on.length), lagPeak: r1(Math.max(...on.map(a => a.lag))), lagMax: r1(Math.max(...on.map(a => a.lagMax))),
      apartMean: r1(sum('apart') / on.length), apartPeak: Math.max(...on.map(a => a.apart)),
      behind: sum('behind'), slid: sum('slid'), back: Math.round(sum('back') / 15), reversed: sum('reversed'), foldMax: r1(Math.max(...on.map(a => a.fold))),
      rows: this.g.rows, width: Math.round(this.g.width), depth: Math.round(this.g.depth),
    };
  }
}

/**
 * Runs one scenario: builds its map and army on the grid demo's unit simulation, gives the scripted orders, steps it
 * to the end and measures the motion every step (`Metrics`). It can also record every step for the replay page.
 * No DOM here: the tests run it headless, the page in a worker.
 */
import { Hasher, RNG } from '@pocketrts/determinism';
import { formationShape, nearestCell, MARCH_PARTS as PARTS, MARCH_POINT as TP, MARCH_SLOT as SLOT, marchPartsAt, marchSlot, marchTrailAt, STEER_APART, STEER_KEEP, type March } from '@pocketrts/grid';
import { ARMY, type Army } from '@pocketrts/grid-demo/armies';
import { CELL, GridMap } from '@pocketrts/grid-demo/map';
import { ARRIVE, createSim, DT, HOME, IDLE, MARCH, RULES, type Sim } from '@pocketrts/grid-demo/sim';
import { between, blockedAt, bodyClear, bodyOver, fileDensity, wayFrom } from './geometry.js';
import {
  BACK, BEND_R, BEND_SPAN, CLASS_SAMPLES, CUT_OFF_S, EARLY, ENTRY, FORM_S, FRONT_GO, FUNNEL, GATE_FAST, HELD_FAR, HELD_FROM, HELD_STAY, HOLE, HOLE_MIN, JITTER_MIN_S, JUMP, LANE_PAD, LOOSE_APART, LOOSE_EVERY, LOOSE_FAR, LOOSE_NEAR, MILL_EVERY, MILL_NET, MILL_SPAN, MILL_WALK, MIX_EVERY, MIX_FROM_S, MIX_OFF, MUD, ON_PLACE, ORDER_APART, ORDER_SWAP, ORDER_TURN_S, PACE_OVER, RANK_ORDER_MIN, RANK_ORDER_S, REST_ALIGNED, REST_IN, REST_LINK, ROW_BENT, SHAPE_EVERY, SIDE_MIN, SIDE_RING, SIDE_W, SPREAD_FAR, SPREAD_OFF, STALL, STOP_HI, STOP_LO, SWING, WAIT_V, WALK_MIN,
  type ClassAtOpenings, type Metrics, type OpeningMetrics,
} from './metrics.js';
import { Recorder, replayFits } from './record.js';
import { walkLength } from './route.js';
import type { Body, Scenario } from './scenarios.js';

/** After the last order the run ends at the latest after this many times its ideal time, plus `LIMIT_PAD` seconds. */
const LIMIT_K = 3, LIMIT_PAD = 90;

/** The army of a scenario: the grid demo's, each class scaled by `share` (at least one unit of each). */
export function armyOf(share = 1): Army {
  return share >= 1 ? ARMY : { ...ARMY, counts: ARMY.counts.map(c => Math.max(1, Math.round(c * share))) };
}

export class Run {
  readonly map: GridMap;
  readonly sim: Sim;
  readonly N: number;
  tick = 0;
  done = false;
  /** The recording for the replay page, with `record`; null without. */
  readonly recording: Recorder | null = null;
  private readonly hasher = new Hasher();
  private nextOrder = 0;
  private nextEvent = 0;
  private overNow = 0;
  private paceOver = 0;
  private paceOverTicks = 0;
  private drawnMax = 0;
  private drawnTicks = 0;
  private closeFrom = -1;
  private closeUp = 0;
  private wasSlow = false;
  private gapMin = Infinity;
  private firstOrderTick = -1;
  private lastOrderTick = -1;
  private limitTick = Infinity;
  private idealLastS = 0;
  private stepMs = 0;
  /** Milliseconds the unit simulation took, step by step (this machine). */
  readonly tickMs: number[] = [];
  private tickMsMax = 0;
  /** Per cell a unit stood in at the last order: the shortest ways from it (`wayFrom`). */
  private readonly ways = new Map<number, Float32Array>();
  private finished = false;

  // Per unit
  private readonly prevX: Float32Array;
  private readonly prevY: Float32Array;
  private readonly placeX: Float32Array;
  private readonly placeY: Float32Array;
  private readonly placeOk: Uint8Array;
  private readonly cutRun: Int32Array;
  private readonly entered: Int32Array[];
  /** Per unit class at the openings: the speeds of its units inside them (sum over steps ÷ pace, steps, the top, steps above `GATE_FAST`), and the looseness in the funnels (sum and samples). */
  private readonly gateV: Float64Array;
  private readonly gateN: Float64Array;
  private readonly gateTop: Float64Array;
  private readonly gateFast: Float64Array;
  private readonly funnelSum: Float64Array;
  private readonly funnelN: Float64Array;
  /** Per unit class the same looseness of its units on their places before they come to an opening; per unit, whether it has been in a funnel. */
  private readonly openSum: Float64Array;
  private readonly openN: Float64Array;
  private readonly funnelSeen: Uint8Array;
  /** Per opening and unit: the steps it has stood waiting at the entry; and per opening the longest. */
  private readonly waitRun: Int32Array[];
  private readonly waitMax: number[];
  private readonly heldRun: Int32Array;
  private readonly heldX: Float32Array;
  private readonly heldY: Float32Array;
  private heldMax = 0;
  private heldTicks = 0;
  /** Per unit: its last `MILL_SPAN` + 1 sampled positions (a ring), whether it ever milled, and the samples in which some unit milled. */
  private readonly millX: Float32Array;
  private readonly millY: Float32Array;
  private readonly milled: Uint8Array;
  private millHave = 0;
  private millSamples = 0;
  /** The marching width of the last column seen. */
  private laneW = 0;
  private readonly radius: Float32Array;
  private readonly speed: Float32Array;
  /** Since the last order: where each unit stood when it was given, and how far it has walked. */
  private readonly orderX: Float32Array;
  private readonly orderY: Float32Array;
  private readonly trod: Float32Array;

  // Accumulators
  private orderEpoch = -1;
  private started = false;
  private startDelay = 0;
  private stall = 0;
  private stallMax = 0;
  /** The straight way to the goal when the last order was given, where the front rank stood right after it, and when it had set off (-1: not yet). */
  private orderDx = 0;
  private orderDy = 0;
  private frontX = NaN;
  private frontY = NaN;
  private frontGo = -1;
  private heavyPairs = 0;
  /** The front rank's recent headings and the distance it had walked at each, and whether it is on a bend. */
  private heading: number[] = [];
  private walked: number[] = [];
  private onBend = false;
  private bendSum = 0;
  private bendN = 0;
  private straightSum = 0;
  private straightN = 0;
  private earlyMax = 0;
  private earlyN = 0;
  private cutUnits = 0;
  private cutMax = 0;
  private leftSum = 0;
  private leftN = 0;
  private leftMax = 0;
  private leftFast = 0;
  private distSum = 0;
  private distN = 0;
  private distPeak = 0;
  private farSideN = 0;
  private readonly sidePath: Float32Array;
  private readonly sideKeep: Uint8Array;
  private readonly sideRun: Int32Array;
  private readonly sideLast: Int32Array;
  private readonly sideDev: Float32Array;
  private readonly sideAmp: Float32Array;
  private readonly sideRise: Uint8Array;
  private sideN = 0;
  private sideSum = 0;
  private backTicks = 0;
  private backMembers = 0;
  private endBack = 0;
  private overN = 0;
  private overMax = 0;
  private sideMax = 0;
  private wallN = 0;
  private heavyTicks = 0;
  private heavyMax = 0;
  private marchHeavyMax = 0;
  private outsideMax = 0;
  private probeOff = 0;
  private unitMax = 0;
  private unitOver = 0;
  private jitterN = 0;
  private jitterT = 0;
  private readonly jitterOf: Int32Array;
  private readonly marchedOf: Int32Array;
  private readonly lastDx: Float32Array;
  private readonly lastDy: Float32Array;
  private readonly lastMode: Uint8Array;
  private gapMax = 0;
  private paceMax = 0;
  private stopGo = 0;
  private frontDv = 0;
  private frontN = 0;
  private leaveLat = 0;
  private leaveDist = 0;
  private deployMax = 0;
  private readonly homeTick: Int32Array;
  private readonly rankOf: Int32Array;
  /** Units by cell, for finding overlapping pairs: the first unit of each cell and the next unit in the same cell. */
  private cellHead = new Int32Array(0);
  private cellNext = new Int32Array(0);
  private arrivalTick = -1;
  private laneOut = 0;
  private slantMax = 0;
  private slantAll = 0;
  private holeMax = 0;
  private midSwing = 0;
  private midSwingTicks = 0;
  private holdSwing = 0;
  private holdSwingTicks = 0;
  private deployFar = 0;
  private hadMarch = false;
  private doneTick = -1;
  /** Per unit: its unit class, whether it has stood on its place since the last order, and the steps it has been off it since. */
  private readonly classOf: Int32Array;
  private readonly onceOn: Uint8Array;
  private readonly offRun: Int32Array;
  private mixMax = 0;
  private laneWall = 0;
  private placeWall = 0;
  private placeCross = 0;
  private placeBody = 0;
  /** Per unit: the step its place was last looked at for obstacles, and whether it lay on a solid cell then. */
  private placeSeen: Int32Array | null = null;
  private placeOn: Uint8Array | null = null;
  private unitMix = 0;
  private rowBent = 0;
  private spreadEarly = 0;
  private looseMax = 0;
  private looseSum = 0;
  private rowHolder = new Int32Array(0);
  /** The column `unitMixShare` is being measured for, and for how many steps. */
  private mixMarch: March | null = null;
  private mixSteps = 0;
  /** Per cell: the last look at the lane that counted it. */
  private readonly laneSeen: Int32Array;
  private laneStamp = 0;
  private formUp = 0;
  private offMax = 0;
  private columnsMax = 0;
  private alone = 0;
  private gatherTick = -1;
  private gatherN = 0;
  private walkBack = 0;
  private leftBehindN = 0;
  /** Per march: whether its front rank has been going (see `frontStopGo`), and its speed on the last step (-1: none). */
  private readonly frontUpOf: boolean[] = [];
  private readonly frontVOf: number[] = [];
  /** Per unit: its distance to its spot right after the last order (-1: not taken yet). */
  private readonly spotFar: Float32Array;
  /** Per unit: whether it was in a column on its way, short of the goal, on the last step. */
  private readonly leftOf: Uint8Array;

  constructor(readonly sc: Scenario, options: { record?: boolean } = {}) {
    if (options.record && !replayFits(sc.w, sc.h)) throw new RangeError(`${sc.id}: the map is too large for the replay's positions`);
    this.map = new GridMap(sc.w, sc.h);
    this.laneSeen = new Int32Array(sc.w * sc.h);
    const rules = sc.frontage === undefined ? RULES : { ...RULES, widthMax: sc.frontage * CELL };
    this.sim = createSim(this.map, armyOf(sc.army), rules, !sc.bodies);
    const N = (this.N = this.sim.N);
    this.sim.loadMap({ id: sc.id, name: sc.name, paint: sc.paint, start: sc.start });
    if (sc.formation) this.sim.setFormation(sc.formation);
    if (sc.scatter) this.scatter(sc.scatter.rect, sc.scatter.seed);
    if (sc.bodies) this.standApart(sc.bodies);
    this.prevX = this.sim.ux.slice();
    this.prevY = this.sim.uy.slice();
    this.jitterOf = new Int32Array(N);
    this.marchedOf = new Int32Array(N);
    this.lastDx = new Float32Array(N);
    this.lastDy = new Float32Array(N);
    this.lastMode = new Uint8Array(N);
    this.homeTick = new Int32Array(N).fill(-1);
    this.rankOf = new Int32Array(N).fill(-1);
    const classes = ARMY.classes;
    this.classOf = Int32Array.from(this.sim.inside.units, u => classes.indexOf(u));
    this.onceOn = new Uint8Array(N);
    this.offRun = new Int32Array(N);
    this.placeX = new Float32Array(N);
    this.sidePath = new Float32Array(N * SIDE_RING * 2);
    this.sideKeep = new Uint8Array(N * SIDE_RING);
    this.sideRun = new Int32Array(N);
    this.sideLast = new Int32Array(N).fill(-SIDE_RING);
    this.sideDev = new Float32Array(N);
    this.sideAmp = new Float32Array(N);
    this.sideRise = new Uint8Array(N);
    this.placeY = new Float32Array(N);
    this.placeOk = new Uint8Array(N);
    this.cutRun = new Int32Array(N);
    this.entered = (sc.openings ?? []).map(() => new Int32Array(N).fill(-1));
    const kinds = this.sim.army.classes.length;
    this.gateV = new Float64Array(kinds);
    this.gateN = new Float64Array(kinds);
    this.gateTop = new Float64Array(kinds);
    this.gateFast = new Float64Array(kinds);
    this.funnelSum = new Float64Array(kinds);
    this.funnelN = new Float64Array(kinds);
    this.openSum = new Float64Array(kinds);
    this.openN = new Float64Array(kinds);
    this.funnelSeen = new Uint8Array(N);
    this.waitRun = (sc.openings ?? []).map(() => new Int32Array(N));
    this.waitMax = (sc.openings ?? []).map(() => 0);
    this.heldRun = new Int32Array(N);
    this.heldX = new Float32Array(N);
    this.heldY = new Float32Array(N);
    this.millX = new Float32Array(N * (MILL_SPAN + 1));
    this.millY = new Float32Array(N * (MILL_SPAN + 1));
    this.milled = new Uint8Array(N);
    const units = this.sim.inside.units;
    this.radius = Float32Array.from(units, u => u.radius);
    this.speed = Float32Array.from(units, u => u.speed);
    if (options.record) this.recording = new Recorder(N);
    this.orderX = this.sim.ux.slice();
    this.orderY = this.sim.uy.slice();
    this.trod = new Float32Array(N);
    this.spotFar = new Float32Array(N).fill(-1);
    this.leftOf = new Uint8Array(N);
    this.recording?.capture(this.sim, this.tick, this.placeX, this.placeY, this.placeOk);
  }

  /** Stand the units (those of `only`, where given) on random open cells of the rectangle, one per cell, at rest. */
  private scatter(rect: readonly [number, number, number, number], seed: number, only?: readonly number[]): void {
    const rng = new RNG(seed);
    const { w, block } = this.map;
    const used = new Uint8Array(block.length);
    for (const i of only ?? Array.from({ length: this.N }, (_, k) => k)) {
      for (let tries = 0; tries < 1000; tries++) {
        const x = rng.int(rect[0], rect[2]), y = rng.int(rect[1], rect[3]), c = y * w + x;
        if (block[c] || used[c]) continue;
        used[c] = 1;
        this.sim.ux[i] = (x + rng.range(0.3, 0.7)) * CELL;
        this.sim.uy[i] = (y + rng.range(0.3, 0.7)) * CELL;
        break;
      }
    }
  }

  /** Stand the units of each body of the scenario scattered over its cells (see `Scenario.bodies`); the others stay in the formation. */
  private standApart(bodies: readonly Body[]): void {
    const units = this.sim.inside.units, of: number[][] = bodies.map(() => []);
    for (const cls of ARMY.classes) {
      const mine = units.flatMap((u, i) => (u === cls ? [i] : [])), takes = bodies.flatMap((b, k) => (!b.units || b.units.includes(cls.name) ? [k] : []));
      // The class's units in order, a stretch of them to each body that takes the class
      let from = 0;
      for (const k of takes) {
        const to = Math.min(mine.length, from + Math.round(mine.length * (bodies[k].share ?? 1 / takes.length)));
        of[k].push(...mine.slice(from, to));
        from = to;
      }
    }
    bodies.forEach((b, k) => this.scatter(b.rect, b.seed, of[k]));
  }

  /** The mean position of the units. */
  private centre(): [number, number] {
    let x = 0, y = 0;
    for (let i = 0; i < this.N; i++) {
      x += this.sim.ux[i];
      y += this.sim.uy[i];
    }
    return [x / this.N, y / this.N];
  }

  /** The game's speed changes that are due: the map's factor (weather) and the units' own. */
  private applyEvents(): void {
    const events = this.sc.events ?? [], sim = this.sim;
    while (this.nextEvent < events.length && this.tick >= Math.round(events[this.nextEvent].at / DT)) {
      const e = events[this.nextEvent++];
      if (e.weather !== undefined) sim.inside.ground.speedScale = e.weather;
      if (e.slow) for (let i = 0; i < this.N; i++) if (sim.inside.units[i].name === e.slow.unit) sim.inside.motion.speedFactor[i] = e.slow.factor;
    }
  }

  /** Unit i's full speed now, on the ground at (x, y): as declared × the game's factor on it × the ground × the weather. */
  private fullNow(i: number, x: number, y: number): number {
    const sim = this.sim;
    return this.speed[i] * sim.inside.motion.speedFactor[i] * (this.map.mud[this.map.cellAt(x, y)] ? MUD : 1) * sim.inside.ground.speedScale;
  }

  private giveOrders(): void {
    const orders = this.sc.orders;
    while (this.nextOrder < orders.length && this.tick >= Math.round(orders[this.nextOrder].at / DT)) {
      const o = orders[this.nextOrder++];
      const [cx, cy] = this.centre();
      const x = o.rel ? cx + o.to[0] * CELL : (o.to[0] + 0.5) * CELL;
      const y = o.rel ? cy + o.to[1] * CELL : (o.to[1] + 0.5) * CELL;
      if (o.formation) this.sim.setFormation(o.formation);
      this.sim.order(x, y, o.face?.[0] ?? 0, o.face?.[1] ?? 0);
      if (this.firstOrderTick < 0) this.firstOrderTick = this.tick;
      this.lastOrderTick = this.tick;
      this.orderEpoch = this.tick;
      this.homeTick.fill(-1);
      this.rankOf.fill(-1);
      this.onceOn.fill(0);
      this.offRun.fill(0);
      this.started = false;
      this.stall = 0;
      this.heading = [];
      this.walked = [];
      this.onBend = false;
      this.arrivalTick = -1;
      this.hadMarch = false;
      this.columnsMax = this.alone = this.gatherN = this.walkBack = this.leftBehindN = 0;
      this.gatherTick = -1;
      this.spotFar.fill(-1);
      this.ways.clear();
      this.orderX.set(this.sim.ux);
      this.orderY.set(this.sim.uy);
      this.trod.fill(0);
      const far = Math.hypot(x - cx, y - cy) || 1;
      this.orderDx = (x - cx) / far;
      this.orderDy = (y - cy) / far;
      this.frontX = this.frontY = NaN;
      this.frontGo = -1;
      this.millHave = 0;
      const goal = this.sim.goalCell;
      // (from the open cell nearest the army's centre: the centre may stand on an obstacle the army stands round)
      const { w, h, block } = this.map, from = nearestCell(w, h, this.map.cellAt(cx, cy), Math.max(w, h), c => !block[c]);
      let cells = goal >= 0 ? walkLength(this.map, from, goal) : 0;
      if (!Number.isFinite(cells)) cells = 0;
      this.idealLastS = (cells * CELL) / this.sim.inside.pace;
      if (this.nextOrder === orders.length) this.limitTick = this.tick + Math.ceil((LIMIT_K * this.idealLastS + LIMIT_PAD) / DT);
    }
  }

  /** Advance one step and measure it. */
  step(): void {
    if (this.done) return;
    this.giveOrders();
    this.applyEvents();
    const t0 = performance.now();
    this.sim.step();
    const ms = performance.now() - t0;
    this.stepMs += ms;
    this.tickMs.push(ms);
    if (ms > this.tickMsMax) this.tickMsMax = ms;
    this.tick++;
    this.hasher.typed(this.sim.ux);
    this.hasher.typed(this.sim.uy);
    this.measure();
    this.recording?.capture(this.sim, this.tick, this.placeX, this.placeY, this.placeOk);
    const sim = this.sim;
    if (this.nextOrder === this.sc.orders.length && this.tick > this.lastOrderTick + 1) {
      let rest = !sim.marching();
      for (let i = 0; rest && i < this.N; i++) if (sim.inside.motion.state[i] !== HOME && sim.inside.motion.state[i] !== IDLE) rest = false;
      if (rest) {
        this.finished = true;
        this.done = true;
        this.doneTick = this.tick;
      } else if (this.tick >= this.limitTick) {
        this.done = true;
        this.doneTick = this.tick;
      }
    }
  }

  /** Step to the end. */
  runToEnd(): Metrics {
    while (!this.done) this.step();
    return this.metrics();
  }

  private measure(): void {
    const sim = this.sim, N = this.N;
    const { state: mode, marchOf: grp, row: rowOf, col: colOf, steered, marches } = sim.inside.motion, pace = sim.inside.pace;
    const { ux, uy } = sim;
    const g = sim.march;
    const marching = sim.marching();
    const fresh = this.tick - this.orderEpoch <= 2;
    // Places, and per rank the members at its two ends
    let rows = 0;
    for (let i = 0; i < N; i++) if (mode[i] === MARCH && grp[i] >= 0 && rowOf[i] + 1 > rows) rows = rowOf[i] + 1;
    const lo = new Int32Array(rows).fill(-1), hi = new Int32Array(rows).fill(-1);
    let distSum = 0, distN = 0, back = 0;
    for (let i = 0; i < N; i++) {
      const has = mode[i] === MARCH && grp[i] >= 0;
      if (!has) {
        this.placeOk[i] = 0;
        continue;
      }
      const r = rowOf[i];
      if (lo[r] < 0 || colOf[i] < colOf[lo[r]]) lo[r] = i;
      if (hi[r] < 0 || colOf[i] > colOf[hi[r]]) hi[r] = i;
    }
    for (let i = 0; i < N; i++) {
      if (!(mode[i] === MARCH && grp[i] >= 0)) continue;
      marchSlot(marches[grp[i]], rowOf[i], colOf[i]);
      const x = SLOT.x, y = SLOT.y;
      const off = Math.hypot(ux[i] - x, uy[i] - y);
      distSum += off;
      distN++;
      if (!fresh && !marches[grp[i]].arrived) {
        if (off > 2 * this.radius[i] && !blockedAt(this.map, x, y) && between(this.map, ux[i], uy[i], x, y)) this.farSideN++;
      }
      if (this.placeOk[i] && !fresh) {
        const vx = (x - this.placeX[i]) / DT, vy = (y - this.placeY[i]) / DT;
        const v = Math.hypot(vx, vy);
        if (v * DT < JUMP) {
          // (a place on its rank's line at the goal steps onto its member's spot, wherever that is from it)
          if (vx * SLOT.hx + vy * SLOT.hy < -BACK * pace && !SLOT.onLine) {
            back++;
            const r = rowOf[i];
            if (lo[r] === i || hi[r] === i) this.endBack++;
          }
          const top = this.fullNow(i, ux[i], uy[i]) || 1;
          const ratio = v / top;
          const side = Math.abs(vy * SLOT.hx - vx * SLOT.hy) / top;
          if (side > this.sideMax) this.sideMax = side;
          if (ratio > 1.001) {
            this.overN++;
            if (ratio > this.overMax) this.overMax = ratio;
          }
        }
      }
      this.placeX[i] = x;
      this.placeY[i] = y;
      this.placeOk[i] = 1;
    }
    this.measureSideSteps(fresh);
    if (distN) {
      const m = distSum / distN / CELL;
      this.distSum += m;
      this.distN++;
      if (m > this.distPeak) this.distPeak = m;
    }
    if (back) {
      this.backTicks++;
      this.backMembers += back;
    }
    // Gaps between ranks, and places outside the room across the way, while the front rank moves
    if (g && g.alive && marching && !g.arrived && g.v > STALL * pace) {
      let rear = -Infinity;
      for (let r = 0; r < g.rows; r++) {
        let head = Infinity, last = -Infinity;
        for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) {
          if (g.mB[i] < head) head = g.mB[i];
          if (g.mB[i] > last) last = g.mB[i];
        }
        if (r > 0) {
          const gap = (head - rear - (g.rowD[r - 1] + g.rowD[r]) / 2) / CELL;
          if (gap > this.gapMax) this.gapMax = gap;
        }
        rear = last;
      }
      if (this.tick % SHAPE_EVERY === 0) {
        for (let r = 0; r < g.rows; r++) {
          const pad = g.rowRad[r] + (g.rowSp[r] - 2 * g.rowRad[r]) / 2;
          for (let i = g.rowStart[r]; i < g.rowStart[r + 1]; i++) {
            marchTrailAt(g, this.sim.inside.motion.rules, g.mB[i]);
            let L = TP.L - pad, R = TP.R - pad;
            const x = g.mT[i];
            // (where the ranks part round something, the parts beyond it have the room up to what bounds the way there)
            marchPartsAt(g, this.sim.inside.motion.rules, g.mB[i]);
            if (PARTS.n && PARTS.far[0] < 0 && -PARTS.far[0] - pad > L) L = -PARTS.far[0] - pad;
            if (PARTS.n && PARTS.far[PARTS.n - 1] > 0 && PARTS.far[PARTS.n - 1] - pad > R) R = PARTS.far[PARTS.n - 1] - pad;
            // (where there is less than no room, the place stands in the middle of what there is)
            const out = L + R < 0 ? Math.abs(x - (R - L) / 2) : x < -L ? -L - x : x > R ? x - R : 0;
            if (out / CELL > this.outsideMax) this.outsideMax = out / CELL;
          }
        }
      }
    }
    // The pace against the slowest member's full speed as it is now, and the column drawn out behind what is slow
    if (g && g.alive && marching && !fresh) {
      const mo = sim.inside.motion, n = g.rowStart[g.rows];
      let slowest = Infinity, slow = false;
      for (let i = 0; i < this.N; i++) {
        if (mo.state[i] !== MARCH) continue;
        const v = this.speed[i] * mo.speedFactor[i];
        if (v < slowest) slowest = v;
        if (mo.speedFactor[i] < 1) slow = true;
      }
      for (let i = 0; i < n && !slow; i++) slow = g.mSlow[i] < 1;
      const top = slowest * sim.inside.ground.speedScale;
      if (!g.arrived && top > 0 && top < Infinity) {
        const over = g.v / top;
        if (over > this.paceOver) this.paceOver = over;
        if (over > PACE_OVER) this.paceOverTicks++;
      }
      const d = g.rowD[0];
      if (g.drawn / CELL > this.drawnMax) this.drawnMax = g.drawn / CELL;
      if (g.drawn > d) this.drawnTicks++;
      // (closing up: from the step nothing is slow any more until no place is further behind than a row spacing, or
      // the column arrives)
      if (this.wasSlow && !slow && g.drawn > d) this.closeFrom = this.tick;
      if (slow) this.closeFrom = -1;
      if (this.closeFrom >= 0 && (g.drawn <= d || g.arrived)) this.closeEpisode();
      this.wasSlow = slow;
    } else {
      // (no column measured this step, or a fresh order: what was slow belonged to the column before)
      this.closeEpisode();
      this.wasSlow = false;
    }
    // Blocks wider than the marching lane, sheared blocks, holes in a block, and places going over to their spots far
    // from the goal
    if (g && g.alive && marching && !g.pDone && g.v > STALL * pace) {
      const lane = (g.width + g.open - g.wide) / 2 + LANE_PAD, n = g.rowStart[g.rows];
      let out = false;
      for (let i = 0; i < n && !out; i++) {
        if (Math.abs(g.mT[i]) <= lane) continue;
        // (not where the ranks part round something: the parts pass it beside the lane)
        marchPartsAt(g, this.sim.inside.motion.rules, g.mB[i]);
        out = PARTS.n === 0;
      }
      if (out) this.laneOut++;
    }
    if (g && g.alive && marching && !fresh && g.v > STALL * pace) {
      let pairs = 0, slant = 0, all = 0, holes = 0;
      const sample = this.tick % SHAPE_EVERY === 0;
      for (let r = 0; r < g.rows; r++) {
        const sp = g.rowSp[r], d = g.rowD[r], from = g.rowStart[r], to = g.rowStart[r + 1];
        for (let i = from; i < to; i++) {
          if (g.mNear[i] > 0) {
            const far = Math.hypot(g.mX[i] - g.destX, g.mY[i] - g.destY) / (g.wide > g.deploy ? g.wide : g.deploy);
            if (g.mB[i] < g.narrowB && far > this.deployFar) this.deployFar = far;
            continue;
          }
          if (i > from && g.mNear[i - 1] <= 0) {
            const across = Math.abs(g.mT[i] - g.mT[i - 1]) / sp, along = Math.abs(g.mB[i] - g.mB[i - 1]) / d;
            pairs++;
            if (across > 0.2 && across < 0.8 && along > 1 / 3) slant++;
          }
          if (!sample || to - from < 2) continue;
          // (the nearest other place of its rank still in the column)
          let near = Infinity;
          for (let j = from; j < to; j++) {
            if (j === i || g.mNear[j] > 0) continue;
            const dx = g.mX[j] - g.mX[i], dy = g.mY[j] - g.mY[i], d2 = dx * dx + dy * dy;
            if (d2 < near) near = d2;
          }
          all++;
          if (near > HOLE * HOLE * (sp > d ? sp * sp : d * d)) holes++;
          const gap = Math.sqrt(near) / (sp < d ? sp : d);
          if (gap < this.gapMin) this.gapMin = gap;
        }
      }
      if (pairs) {
        const share = slant / pairs;
        if (share > this.slantAll) this.slantAll = share;
        if ((this.tick - this.orderEpoch) * DT <= FORM_S && !g.arrived && !g.pDone && share > this.slantMax) this.slantMax = share;
      }
      if (all >= HOLE_MIN && holes / all > this.holeMax) this.holeMax = holes / all;
    }
    // Rows whose middle stands off the trail
    if (g && g.alive && marching && !fresh && !g.arrived && !g.pDone && !g.gather && g.odoWide === -Infinity && g.v > STALL * pace && this.tick % SHAPE_EVERY === 0) {
      let worst = 0, hold = 0;
      for (let bk = 0; bk < g.blocks; bk++) {
        const K = g.blockK[bk], start = g.blockAt[bk], end = g.blockAt[bk + 1], sp = g.rowSp[g.mRank[g.runAt[g.blockRun[bk]]]];
        if (K < 2) continue;
        for (let j = start; j + K <= end;) {
          // (the K places from j are one row where the last of them is in the row of the first: only the last row is short)
          const row = Math.floor(g.flowAt[j] / K);
          if (Math.floor(g.flowAt[j + K - 1] / K) !== row) break;
          let mid = 0, n = 0, b = 0, out = false, left = 0, right = 0, lo = Infinity, hi = -Infinity;
          for (let q = j; q < j + K; q++) {
            const i = g.order[q], c = g.flowFile[q];
            if (g.mNear[i] > 0) out = true;
            b += g.mB[i];
            if (g.mT[i] < lo) lo = g.mT[i];
            if (g.mT[i] > hi) hi = g.mT[i];
            // (how far the place stands from its file in the open, the row's middle on the trail)
            const from = Math.abs(g.mT[i] - (c - (K - 1) / 2) * sp);
            if (2 * c < K - 1 && from > left) left = from;
            if (2 * c > K - 1 && from > right) right = from;
            if (c === (K - 1) >> 1 || c === K >> 1) {
              mid += g.mT[i];
              n++;
            }
          }
          j += K;
          if (out || !n) continue;
          marchPartsAt(g, this.sim.inside.motion.rules, b / K);
          // (a row with files on both sides of an obstacle stands in parts; one that passes it on one side is whole)
          let parted = false;
          for (let k = 0; k < PARTS.n; k++) if (lo < PARTS.a[k] && hi > PARTS.b[k]) parted = true;
          if (parted) continue;
          const off = Math.abs(mid / n) / sp;
          if (off > worst) worst = off;
          const held = (left < right ? left : right) / sp;
          if (held > hold) hold = held;
        }
      }
      if (worst > this.midSwing) this.midSwing = worst;
      if (worst > SWING) this.midSwingTicks += SHAPE_EVERY;
      if (hold > this.holdSwing) this.holdSwing = hold;
      if (hold > SWING) this.holdSwingTicks += SHAPE_EVERY;
    }
    // Unit classes mixing in the column, and members off their places
    if (g && g.alive && marching && !fresh && !g.arrived && g.v > STALL * pace) {
      const n = g.rowStart[g.rows], kinds = ARMY.classes.length;
      if (this.tick % SHAPE_EVERY === 0 && g.odoWide === -Infinity) {
        const cls = new Int32Array(n).fill(-1), lo = new Float64Array(kinds).fill(Infinity), hi = new Float64Array(kinds).fill(-Infinity);
        for (let i = 0; i < N; i++) {
          if (mode[i] !== MARCH || grp[i] !== g.id) continue;
          const k = g.rowStart[rowOf[i]] + colOf[i];
          if (g.mNear[k] > 0) continue;
          const c = (cls[k] = this.classOf[i]);
          if (g.mB[k] < lo[c]) lo[c] = g.mB[k];
          if (g.mB[k] > hi[c]) hi[c] = g.mB[k];
        }
        let all = 0, mixed = 0;
        for (let k = 0; k < n; k++) {
          if (cls[k] < 0) continue;
          all++;
          const half = g.rowD[g.mRank[k]] / 2;
          for (let c = 0; c < kinds; c++) {
            if (c !== cls[k] && g.mB[k] > lo[c] + half && g.mB[k] < hi[c] - half) {
              mixed++;
              break;
            }
          }
        }
        if (all >= HOLE_MIN && mixed / all > this.mixMax) this.mixMax = mixed / all;
      }
    }
    if (g && g.alive && marching && !fresh && !g.arrived && !g.gather) this.measureObstacles(g);
    if (this.lastOrderTick >= 0 && this.nextOrder === this.sc.orders.length && this.tick - this.lastOrderTick >= MIX_FROM_S / DT && this.tick % MIX_EVERY === 0) this.measureLoose();
    // Members off their places, in whichever column each marches (not while it stands gathering: see `gatherS`)
    if (!fresh) {
      let forming = false;
      for (let i = 0; i < N; i++) {
        const c = mode[i] === MARCH && grp[i] >= 0 ? marches[grp[i]] : null;
        if (c && (!c.alive || c.arrived || c.gather || !(c.v > STALL * pace))) continue;
        if (!c || steered[i] !== STEER_KEEP || c.mNear[c.rowStart[rowOf[i]] + colOf[i]] > 0) {
          this.offRun[i] = 0;
          continue;
        }
        if (Math.hypot(ux[i] - this.placeX[i], uy[i] - this.placeY[i]) <= this.radius[i]) {
          this.onceOn[i] = 1;
          this.offRun[i] = 0;
        } else if (!this.onceOn[i]) forming = true;
        else if (++this.offRun[i] * DT > this.offMax) this.offMax = this.offRun[i] * DT;
      }
      if (forming && (this.tick - this.lastOrderTick) * DT > this.formUp) this.formUp = (this.tick - this.lastOrderTick) * DT;
    }
    // The columns of the order, the units that walk alone, and the columns that gather
    if (this.lastOrderTick >= 0) {
      const on = sim.columns();
      if (on.length > this.columnsMax) this.columnsMax = on.length;
      if (this.tick === this.lastOrderTick + 1) {
        for (let i = 0; i < N; i++) {
          if (mode[i] === ARRIVE) this.alone++;
          else if (mode[i] === MARCH && grp[i] >= 0 && marches[grp[i]].gather) this.gatherN++;
        }
      }
      if (on.some(c => c.gather)) this.gatherTick = this.tick;
      for (let i = 0; i < N; i++) {
        const far = Math.hypot(sim.spotX[i] - ux[i], sim.spotY[i] - uy[i]);
        if (this.spotFar[i] < 0) this.spotFar[i] = far;
        else if ((far - this.spotFar[i]) / CELL > this.walkBack) this.walkBack = (far - this.spotFar[i]) / CELL;
      }
    }
    // Cut off from places
    for (let i = 0; i < N; i++) {
      if (mode[i] === MARCH && grp[i] >= 0 && steered[i] === STEER_APART) {
        this.cutRun[i]++;
        if (this.cutRun[i] === Math.round(CUT_OFF_S / DT)) this.cutUnits++;
        if (this.cutRun[i] * DT > this.cutMax) this.cutMax = this.cutRun[i] * DT;
      } else this.cutRun[i] = 0;
    }
    // The front rank
    if (g && g.alive) this.hadMarch = true;
    if (g && marching && !g.arrived && this.frontGo < 0) {
      if (Number.isNaN(this.frontX)) {
        this.frontX = g.x;
        this.frontY = g.y;
      } else if (Math.hypot(g.x - this.frontX, g.y - this.frontY) > FRONT_GO) this.frontGo = (this.tick - this.lastOrderTick) * DT;
    }
    if (g && marching && !g.arrived) {
      if (!this.started && g.v > STALL * pace) {
        this.started = true;
        this.startDelay = Math.max(this.startDelay, (this.tick - this.lastOrderTick) * DT);
      }
      if (this.started) {
        if (g.v < STALL * pace) {
          this.stall++;
          if (this.stall * DT > this.stallMax) this.stallMax = this.stall * DT;
        } else this.stall = 0;
        const s = (this.walked.length ? this.walked[this.walked.length - 1] : 0) + g.v * DT;
        this.heading.push(Math.atan2(g.hy, g.hx));
        this.walked.push(s);
        while (this.walked.length > 2 && s - this.walked[1] >= BEND_SPAN) {
          this.walked.shift();
          this.heading.shift();
        }
        const ds = s - this.walked[0];
        if (ds >= BEND_SPAN) {
          let d = Math.abs(this.heading[this.heading.length - 1] - this.heading[0]);
          if (d > Math.PI) d = 2 * Math.PI - d;
          this.onBend = d / ds > 1 / BEND_R;
        }
        if (!g.pDone) {
          if (this.onBend) {
            this.bendSum += g.v / pace;
            this.bendN++;
          } else {
            this.straightSum += g.v / pace;
            this.straightN++;
          }
        }
      }
    }
    if (this.arrivalTick < 0 && this.lastOrderTick >= 0 && this.nextOrder === this.sc.orders.length) {
      if ((g && g.arrived) || (!marching && (this.hadMarch || !g))) this.arrivalTick = this.tick;
    }
    // Units at their spots while the column is still far from the goal
    if (g && marching) {
      const far = Math.hypot(g.x - g.destX, g.y - g.destY) > Math.max(EARLY, g.depth);
      if (far) {
        let home = 0;
        for (let i = 0; i < N; i++) if (mode[i] === HOME) home++;
        if (home > this.earlyMax) this.earlyMax = home;
        this.earlyN += home;
      }
    }
    // Units walking on their own, and discs over walls
    const { w, block } = this.map;
    for (let i = 0; i < N; i++) {
      if (mode[i] === ARRIVE && Number.isFinite(pace)) {
        const v = Math.hypot(ux[i] - this.prevX[i], uy[i] - this.prevY[i]) / DT / pace;
        if (v > 0.02) {
          this.leftSum += v;
          this.leftN++;
          if (v > this.leftMax) this.leftMax = v;
          if (v > 1.1) this.leftFast++;
        }
      }
      const r = this.radius[i] - 0.01;
      const x0 = ((ux[i] - r) / CELL) | 0, x1 = ((ux[i] + r) / CELL) | 0, y0 = ((uy[i] - r) / CELL) | 0, y1 = ((uy[i] + r) / CELL) | 0;
      let over = false;
      for (let cy = y0; cy <= y1 && !over; cy++) {
        for (let cx = x0; cx <= x1; cx++) {
          if (!block[cy * w + cx]) continue;
          const nx = Math.max(cx * CELL, Math.min(ux[i], (cx + 1) * CELL)), ny = Math.max(cy * CELL, Math.min(uy[i], (cy + 1) * CELL));
          if ((nx - ux[i]) ** 2 + (ny - uy[i]) ** 2 < r * r) {
            over = true;
            break;
          }
        }
      }
      if (over) this.wallN++;
      if (this.entered.length && (mode[i] === MARCH || mode[i] === ARRIVE) && Number.isFinite(pace)) this.atOpenings(i, pace);
      if (mode[i] === ARRIVE && Math.hypot(sim.spotX[i] - ux[i], sim.spotY[i] - uy[i]) > HELD_FAR * CELL
        && this.heldRun[i] >= 0 && Math.hypot(ux[i] - this.heldX[i], uy[i] - this.heldY[i]) < HELD_STAY * CELL) {
        if (++this.heldRun[i] > this.heldMax) this.heldMax = this.heldRun[i];
        if (this.heldRun[i] > HELD_FROM / DT) this.heldTicks++;
      } else {
        this.heldRun[i] = mode[i] === ARRIVE ? 0 : -1;
        this.heldX[i] = ux[i];
        this.heldY[i] = uy[i];
      }
      for (let k = 0; k < this.entered.length; k++) {
        if (this.entered[k][i] >= 0) continue;
        const [ox0, oy0, ox1, oy1] = this.sc.openings![k].rect;
        const cx = (ux[i] / CELL) | 0, cy = (uy[i] / CELL) | 0;
        if (cx >= ox0 && cx <= ox1 && cy >= oy0 && cy <= oy1) this.entered[k][i] = this.tick;
        // (waiting at its entry: near it, on its way, and hardly moving)
        // (not on its place in a column that stands gathering: that is the column's wait, see `gatherS`)
        else if ((mode[i] === ARRIVE || (mode[i] === MARCH && !(grp[i] >= 0 && marches[grp[i]].gather))) && cx >= ox0 - ENTRY && cx <= ox1 + ENTRY && cy >= oy0 - ENTRY && cy <= oy1 + ENTRY
          && Number.isFinite(pace) && Math.hypot(ux[i] - this.prevX[i], uy[i] - this.prevY[i]) < WAIT_V * pace * DT) {
          if (++this.waitRun[k][i] > this.waitMax[k]) this.waitMax[k] = this.waitRun[k][i];
          continue;
        }
        this.waitRun[k][i] = 0;
      }
    }
    if (g && g.alive) this.laneW = g.width;
    this.measureMilling();
    this.measureOverlap();
    this.measureUnits();
    if (g && marching && (g.px < 0 || g.py < 0 || g.px >= this.map.w * CELL || g.py >= this.map.h * CELL)) this.probeOff++;
    this.prevX.set(ux);
    this.prevY.set(uy);
  }

  /** A column closing up (see `Metrics.closeUpS`) has done so, or no longer marches: the episode ends now. */
  private closeEpisode(): void {
    if (this.closeFrom < 0) return;
    if ((this.tick - this.closeFrom) * DT > this.closeUp) this.closeUp = (this.tick - this.closeFrom) * DT;
    this.closeFrom = -1;
  }

  /** `looseEarlyMax`, `looseEarlyUnitS`: the units on their way, far from their spots, with nobody of their class near. */
  private measureLoose(): void {
    const { sim, N } = this, { ux, uy } = sim, mo = sim.inside.motion;
    let loose = 0;
    for (let i = 0; i < N; i++) {
      if (mo.state[i] !== MARCH && mo.state[i] !== ARRIVE) continue;
      if (Math.hypot(mo.spotX[i] - ux[i], mo.spotY[i] - uy[i]) <= LOOSE_FAR * CELL) continue;
      let near = 0;
      for (let j = 0; j < N && near < LOOSE_NEAR; j++) {
        if (j === i || mo.kind[j] !== mo.kind[i]) continue;
        const far = (mo.radius[i] + mo.radius[j]) * LOOSE_APART, dx = ux[j] - ux[i];
        if (dx < far && dx > -far && Math.hypot(dx, uy[j] - uy[i]) < far) near++;
      }
      if (near < LOOSE_NEAR) loose++;
    }
    if (loose > this.looseMax) this.looseMax = loose;
    this.looseSum += loose * MIX_EVERY * DT;
  }

  /** The lane over obstacles, places on obstacles, and unit classes mixed where the units stand, for the column `g` on its way. */
  private measureObstacles(g: March): void {
    const sim = this.sim, N = this.N, { w, h, block } = this.map;
    const { state: mode, marchOf: grp, row: rowOf, col: colOf } = sim.inside.motion, { ux, uy } = sim;
    const mine: number[] = [];
    if (this.rowHolder.length < g.rowStart[g.rows]) this.rowHolder = new Int32Array(g.rowStart[g.rows]);
    for (let i = 0; i < N; i++) {
      if (mode[i] !== MARCH || grp[i] !== g.id) continue;
      const k = g.rowStart[rowOf[i]] + colOf[i];
      if (g.mNear[k] > 0) continue;
      mine.push(i);
      const on = block[this.map.cellAt(g.mX[k], g.mY[k])] ? 1 : 0;
      if (on) this.placeWall++;
      this.placeSeen ??= new Int32Array(N).fill(-2);
      this.placeOn ??= new Uint8Array(N);
      if (on && this.placeSeen[i] === this.tick - 1 && !this.placeOn[i]) this.placeCross++;
      this.placeSeen[i] = this.tick;
      this.placeOn[i] = on;
      if (on || bodyOver(this.map, g.mX[k], g.mY[k], g.rowRad[rowOf[i]])) this.placeBody++;
    }
    if (this.tick % SHAPE_EVERY === 0) {
      const stamp = ++this.laneStamp;
      let cells = 0;
      for (let b = g.lead; b <= g.rear; b += CELL / 2) {
        marchTrailAt(g, this.sim.inside.motion.rules, b);
        const L = TP.L, R = TP.R, half = Math.min(g.width, L + R) / 2, lo = half - L, hi = R - half;
        const mid = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
        for (let d = mid - half; d <= mid + half; d += CELL / 2) {
          const x = TP.x + (d < 0 ? TP.llx : TP.lx) * d, y = TP.y + (d < 0 ? TP.lly : TP.ly) * d;
          if (!(x >= 0 && y >= 0 && x < w * CELL && y < h * CELL)) continue;
          const c = this.map.cellAt(x, y);
          if (!block[c] || this.laneSeen[c] === stamp) continue;
          this.laneSeen[c] = stamp;
          cells++;
        }
      }
      if (cells > this.laneWall) this.laneWall = cells;
    }
    if (this.mixMarch !== g) {
      this.mixMarch = g;
      this.mixSteps = 0;
    }
    // Spread early: units off the lane while still far from their spots
    if (this.mixSteps >= MIX_FROM_S / DT && this.tick % SHAPE_EVERY === 0) {
      const { spotX, spotY } = sim.inside.motion;
      const far = (g.wide > g.deploy ? g.wide : g.deploy) / 2 + SPREAD_FAR * CELL;
      const tx: number[] = [], ty: number[] = [], th: number[] = [];
      for (let b = 0; b <= g.rear + CELL; b += CELL) {
        marchTrailAt(g, this.sim.inside.motion.rules, b);
        tx.push(TP.x);
        ty.push(TP.y);
        th.push((TP.L > TP.R ? TP.L : TP.R) + SPREAD_OFF * CELL);
      }
      let out = 0;
      for (let i = 0; i < N; i++) {
        if (Math.hypot(spotX[i] - ux[i], spotY[i] - uy[i]) <= far) continue;
        let off = true;
        for (let k = 0; k < tx.length && off; k++) off = Math.hypot(tx[k] - ux[i], ty[k] - uy[i]) > th[k];
        if (off) out++;
      }
      if (out > this.spreadEarly) this.spreadEarly = out;
    }
    // Rows out of line: neighbours in a rank, both keeping their places, one further behind its place than the other
    if (this.mixSteps >= MIX_FROM_S / DT && this.tick % SHAPE_EVERY === 0 && mine.length >= HOLE_MIN) {
      const holder = this.rowHolder.fill(-1, 0, g.rowStart[g.rows]);
      for (const i of mine) holder[g.rowStart[rowOf[i]] + colOf[i]] = i;
      let pairs = 0, bent = 0;
      for (let r = 0; r < g.rows; r++) {
        for (let k = g.rowStart[r] + 1; k < g.rowStart[r + 1]; k++) {
          const a = holder[k - 1], b = holder[k];
          if (a < 0 || b < 0) continue;
          const ea = (ux[a] - g.mX[k - 1]) * g.mHx[k - 1] + (uy[a] - g.mY[k - 1]) * g.mHy[k - 1];
          const eb = (ux[b] - g.mX[k]) * g.mHx[k] + (uy[b] - g.mY[k]) * g.mHy[k];
          pairs++;
          if (Math.abs(ea - eb) > g.rowD[r] * ROW_BENT) bent++;
        }
      }
      if (pairs >= HOLE_MIN && bent / pairs > this.rowBent) this.rowBent = bent / pairs;
    }
    if (++this.mixSteps > MIX_FROM_S / DT && this.tick % MIX_EVERY === 0) {
      mine.length = 0;
      const { spotX, spotY } = sim.inside.motion;
      for (let i = 0; i < N; i++) if (Math.hypot(spotX[i] - ux[i], spotY[i] - uy[i]) > MIX_OFF * CELL) mine.push(i);
    } else mine.length = 0;
    if (mine.length >= HOLE_MIN) {
      let mixed = 0;
      const best = new Float64Array(4), cls = new Int32Array(4);
      for (const i of mine) {
        best.fill(Infinity);
        for (const j of mine) {
          if (j === i) continue;
          const dx = ux[j] - ux[i], dy = uy[j] - uy[i];
          let d = dx * dx + dy * dy, c = this.classOf[j];
          for (let q = 0; q < 4; q++) {
            if (d >= best[q]) continue;
            const bd = best[q], bc = cls[q];
            best[q] = d;
            cls[q] = c;
            d = bd;
            c = bc;
          }
        }
        let other = 0;
        for (let q = 0; q < 4; q++) if (cls[q] !== this.classOf[i]) other++;
        if (other >= 3) mixed++;
      }
      if (mixed / mine.length > this.unitMix) this.unitMix = mixed / mine.length;
    }
  }

  /** Units standing with their disc over a solid cell now (see `Metrics.restInWall`). */
  private inWalls(): number {
    const { ux, uy } = this.sim, { w, block } = this.map;
    let n = 0;
    for (let i = 0; i < this.N; i++) {
      const r = this.radius[i] - REST_IN;
      const x0 = ((ux[i] - r) / CELL) | 0, x1 = ((ux[i] + r) / CELL) | 0, y0 = ((uy[i] - r) / CELL) | 0, y1 = ((uy[i] + r) / CELL) | 0;
      let over = false;
      for (let cy = y0; cy <= y1 && !over; cy++) {
        for (let cx = x0; cx <= x1 && !over; cx++) {
          if (!block[cy * w + cx]) continue;
          const nx = Math.max(cx * CELL, Math.min(ux[i], (cx + 1) * CELL)), ny = Math.max(cy * CELL, Math.min(uy[i], (cy + 1) * CELL));
          over = (nx - ux[i]) ** 2 + (ny - uy[i]) ** 2 < r * r;
        }
      }
      if (over) n++;
    }
    return n;
  }

  /** The units' own speed and jitter, the gaps between ranks, and how far members are from their spots as they leave. */
  private measureUnits(): void {
    const sim = this.sim, N = this.N, { ux, uy } = sim, mode = sim.inside.motion.state, g = sim.march, marching = sim.marching();
    for (let i = 0; i < N; i++) {
      const dx = ux[i] - this.prevX[i], dy = uy[i] - this.prevY[i], full = this.speed[i] * DT;
      const r = Math.hypot(dx, dy) / full;
      // A fresh order or a new map may stand a unit elsewhere: not a step it walked
      if (r < JUMP / full) {
        // (against its full speed as it is now, on the faster of the ground it left and the ground it stands on)
        const a = this.fullNow(i, this.prevX[i], this.prevY[i]), b = this.fullNow(i, ux[i], uy[i]), now = (a > b ? a : b) * DT;
        if (now > 0 && Math.hypot(dx, dy) / now > this.overNow) this.overNow = Math.hypot(dx, dy) / now;
        this.trod[i] += Math.hypot(dx, dy);
        if (r > this.unitMax) this.unitMax = r;
        if (r > 1.01) this.unitOver++;
      }
      if (marching && mode[i] === MARCH) {
        this.marchedOf[i]++;
        this.jitterT++;
        const lim = 0.05 * full, lx = this.lastDx[i], ly = this.lastDy[i];
        // (turning about right after an order is the order's doing, not jitter)
        if (this.tick - this.lastOrderTick > Math.round(ORDER_TURN_S / DT) && dx * lx + dy * ly < 0 && dx * dx + dy * dy > lim * lim && lx * lx + ly * ly > lim * lim) {
          this.jitterOf[i]++;
          this.jitterN++;
        }
      }
      if (this.lastMode[i] === MARCH && mode[i] === ARRIVE && this.leftOf[i]) this.leftBehindN++;
      // (whether leaving its column now would be leaving it behind: the column on its way, its probe short of the goal)
      const own = mode[i] === MARCH && sim.inside.motion.marchOf[i] >= 0 ? sim.inside.motion.marches[sim.inside.motion.marchOf[i]] : null;
      this.leftOf[i] = own && own.alive && !own.arrived && !own.pDone ? 1 : 0;
      if (g && this.lastMode[i] === MARCH && mode[i] === ARRIVE) {
        const sx = sim.spotX[i] - ux[i], sy = sim.spotY[i] - uy[i], fl = Math.hypot(g.fx, g.fy) || 1;
        const lat = Math.abs(sx * g.fy - sy * g.fx) / fl / CELL, dist = Math.hypot(sx, sy) / CELL;
        if (lat > this.leaveLat) this.leaveLat = lat;
        if (dist > this.leaveDist) this.leaveDist = dist;
      }
      if (mode[i] === MARCH) this.rankOf[i] = sim.inside.motion.row[i];
      if (mode[i] === HOME && this.homeTick[i] < 0) this.homeTick[i] = this.tick;
      this.lastDx[i] = dx;
      this.lastDy[i] = dy;
      this.lastMode[i] = mode[i];
    }
    const pace = sim.inside.pace;
    if (Number.isFinite(pace) && pace > 0) {
      for (let i = 0; i < N; i++) {
        if (mode[i] !== MARCH && mode[i] !== ARRIVE) continue;
        const v = Math.hypot(ux[i] - this.prevX[i], uy[i] - this.prevY[i]) / DT / pace;
        if (v * pace * DT < JUMP && v > this.paceMax) this.paceMax = v;
        // (only a place going over to its spot: the ranks still in the column behind the front rank march as before;
        // where the order has several columns, a member against its own column's pace)
        const c = mode[i] === MARCH ? sim.inside.motion.marches[sim.inside.motion.marchOf[i]] : null;
        const dv = c && this.columnsMax > 1 ? (v * pace) / c.speed : v;
        if (c && c.alive && c.arrived && this.placeOk[i] && v * pace * DT < JUMP && dv > this.deployMax
          && this.goingOver(c, c.rowStart[sim.inside.motion.row[i]] + sim.inside.motion.col[i])
          && Math.hypot(ux[i] - this.placeX[i], uy[i] - this.placeY[i]) <= ON_PLACE * this.radius[i]) this.deployMax = dv;
      }
      // (every column of the order: the front rank of each, against the order's pace)
      const on = sim.columns();
      for (const c of sim.inside.motion.marches) {
        if (!on.includes(c) || c.arrived) {
          this.frontVOf[c.id] = -1;
          this.frontUpOf[c.id] = false;
          continue;
        }
        const v = c.v / pace;
        // A commanded halt to form new ranks ends the previous march. Keep
        // measuring its speed, but do not count that order as a traffic jam.
        if (c.gather) this.frontUpOf[c.id] = false;
        else if (v > STOP_HI) this.frontUpOf[c.id] = true;
        else if (v < STOP_LO && this.frontUpOf[c.id]) {
          this.frontUpOf[c.id] = false;
          this.stopGo++;
        }
        if (this.frontVOf[c.id] >= 0) {
          this.frontDv += Math.abs(v - this.frontVOf[c.id]);
          this.frontN++;
        }
        this.frontVOf[c.id] = v;
      }
    }
  }

  /** Units walking to and fro or round in a circle (see `Metrics.millUnits`). */
  private measureMilling(): void {
    if (this.tick % MILL_EVERY !== 0) return;
    const { ux, uy } = this.sim, mode = this.sim.inside.motion.state, S = MILL_SPAN + 1, N = this.N;
    const at = this.millHave % S;
    for (let i = 0; i < N; i++) {
      this.millX[i * S + at] = ux[i];
      this.millY[i * S + at] = uy[i];
    }
    this.millHave++;
    if (this.millHave < S) return;
    let any = 0;
    for (let i = 0; i < N; i++) {
      if (mode[i] !== MARCH && mode[i] !== ARRIVE) continue;
      let walk = 0;
      for (let q = 1; q < S; q++) {
        const a = i * S + ((at + q) % S), b = i * S + ((at + q + 1) % S);
        walk += Math.hypot(this.millX[b] - this.millX[a], this.millY[b] - this.millY[a]);
      }
      const old = i * S + ((at + 1) % S);
      if (walk > MILL_WALK && Math.hypot(ux[i] - this.millX[old], uy[i] - this.millY[old]) < MILL_NET * walk) {
        this.milled[i] = 1;
        any++;
      }
    }
    this.millSamples += any;
  }

  /** Whether place k of the march is going over to its member's spot: near its rank's line and through the last narrow place. */
  private goingOver(g: March, k: number): boolean {
    return g.mNear[k] > 0 && g.mB[k] < g.narrowB;
  }

  /** The ranks that stood on their spots before the one ahead of them (see `Metrics.rankHomeInversions`). */
  private rankInversions(): number {
    // When each rank's members came to their spots, and each unit class's members of each rank
    const ranks: number[][] = [], by: number[][][] = [];
    for (let i = 0; i < this.N; i++) {
      const r = this.rankOf[i];
      if (r < 0 || this.homeTick[i] < 0) continue;
      (ranks[r] ??= []).push(this.homeTick[i]);
      ((by[r] ??= [])[this.classOf[i]] ??= []).push(this.homeTick[i]);
    }
    const asc = (a: number, b: number): number => a - b;
    for (const t of ranks) t?.sort(asc);
    let n = 0;
    for (let r = 1; r < by.length; r++) {
      for (const [c, rear] of (by[r] ?? []).entries()) {
        // Ahead of it: its own unit class in the rank ahead, or that whole rank where the unit class begins here
        const ahead = by[r - 1]?.[c]?.sort(asc) ?? ranks[r - 1];
        if (!rear || !ahead || rear.length < RANK_ORDER_MIN || ahead.length < RANK_ORDER_MIN) continue;
        if ((ahead[ahead.length >> 2] - rear.sort(asc)[rear.length >> 1]) * DT > RANK_ORDER_S) n++;
      }
    }
    return n;
  }

  /** Count the pairs of units overlapping by more than half their radii added (units are binned by cell; the largest radius is below one cell). */
  private measureOverlap(): void {
    const { ux, uy } = this.sim, N = this.N, w = this.map.w, h = this.map.h;
    if (this.cellHead.length !== w * h) this.cellHead = new Int32Array(w * h);
    if (this.cellNext.length !== N) this.cellNext = new Int32Array(N);
    const head = this.cellHead.fill(-1), next = this.cellNext;
    const cellOf = (i: number): number => {
      const cx = Math.min(w - 1, Math.max(0, (ux[i] / CELL) | 0)), cy = Math.min(h - 1, Math.max(0, (uy[i] / CELL) | 0));
      return cy * w + cx;
    };
    for (let i = 0; i < N; i++) {
      const c = cellOf(i);
      next[i] = head[c];
      head[c] = i;
    }
    let pairs = 0, marchPairs = 0;
    const g = this.sim.march, { state: mode, marchOf: grp } = this.sim.inside.motion, pace = this.sim.inside.pace;
    const moving = !!g && g.alive && this.sim.marching() && !g.arrived && g.v > STALL * pace;
    // (a member on its place: within its radius of it, as members marching in ranks are, not one still walking into it)
    const onPlace = (i: number): boolean => mode[i] === MARCH && grp[i] >= 0 && this.placeOk[i] === 1
      && Math.hypot(ux[i] - this.placeX[i], uy[i] - this.placeY[i]) < this.radius[i];
    for (let i = 0; i < N; i++) {
      const c = cellOf(i), cx = c % w, cy = (c / w) | 0;
      for (let y = cy - 1; y <= cy + 1; y++) {
        if (y < 0 || y >= h) continue;
        for (let x = cx - 1; x <= cx + 1; x++) {
          if (x < 0 || x >= w) continue;
          for (let j = head[y * w + x]; j >= 0; j = next[j]) {
            if (j <= i) continue;
            const rr = this.radius[i] + this.radius[j], dx = ux[i] - ux[j], dy = uy[i] - uy[j];
            if (dx * dx + dy * dy < rr * rr * 0.25) {
              pairs++;
              if (moving && onPlace(i) && onPlace(j)) marchPairs++;
            }
          }
        }
      }
    }
    this.heavyPairs += pairs;
    if (pairs) this.heavyTicks++;
    if (pairs > this.heavyMax) this.heavyMax = pairs;
    if (marchPairs > this.marchHeavyMax) this.marchHeavyMax = marchPairs;
  }

  /** Unit i, on its way, against the openings: its speed where it is inside one, and how loosely its class stands about it where it is in a funnel. */
  private atOpenings(i: number, pace: number): void {
    const { ux, uy, ucls, N } = this.sim, cx = (ux[i] / CELL) | 0, cy = (uy[i] / CELL) | 0, c = ucls[i];
    let far = Infinity;
    for (const o of this.sc.openings!) {
      const [x0, y0, x1, y1] = o.rect, d = Math.max(x0 - cx, cx - x1, y0 - cy, cy - y1, 0);
      if (d < far) far = d;
    }
    // (in the open: on its place in the column, on the way to its first opening)
    const open = far > FUNNEL;
    if (open && (this.funnelSeen[i] || this.sim.inside.motion.state[i] !== MARCH || !this.placeOk[i] || Math.hypot(ux[i] - this.placeX[i], uy[i] - this.placeY[i]) > this.radius[i])) return;
    if (!open) this.funnelSeen[i] = 1;
    if (far === 0) {
      const v = Math.hypot(ux[i] - this.prevX[i], uy[i] - this.prevY[i]) / DT / pace;
      this.gateV[c] += v;
      this.gateN[c]++;
      if (v > this.gateTop[c]) this.gateTop[c] = v;
      if (v > GATE_FAST) this.gateFast[c]++;
    }
    if (this.tick % LOOSE_EVERY) return;
    const near = [Infinity, Infinity, Infinity, Infinity];
    for (let j = 0; j < N; j++) {
      if (j === i || ucls[j] !== c) continue;
      const d = Math.hypot(ux[j] - ux[i], uy[j] - uy[i]);
      if (d >= near[3]) continue;
      let k = 3;
      for (; k > 0 && near[k - 1] > d; k--) near[k] = near[k - 1];
      near[k] = d;
    }
    if (near[3] === Infinity) return;
    const loose = (near[0] + near[1] + near[2] + near[3]) / 4 / (2 * this.radius[i] + formationShape(this.sim.inside.shape, this.sim.army.scale).gap);
    if (open) {
      this.openSum[c] += loose;
      this.openN[c]++;
    } else {
      this.funnelSum[c] += loose;
      this.funnelN[c]++;
    }
  }

  private classMetrics(): ClassAtOpenings[] {
    return this.sim.army.classes.map((u, c) => ({
      name: u.name,
      loose: this.funnelN[c] >= CLASS_SAMPLES ? round(this.funnelSum[c] / this.funnelN[c], 3) : 0,
      open: this.openN[c] >= CLASS_SAMPLES ? round(this.openSum[c] / this.openN[c], 3) : 0,
      paceMean: this.gateN[c] >= CLASS_SAMPLES ? round(this.gateV[c] / this.gateN[c], 3) : 0,
      paceMax: round(this.gateTop[c], 3),
      fastShare: this.gateN[c] ? round(this.gateFast[c] / this.gateN[c], 3) : 0,
    }));
  }

  private openingMetrics(): OpeningMetrics[] {
    const pace = this.sim.inside.pace, units = this.sim.inside.units, gap = formationShape(this.sim.inside.shape, this.sim.army.scale).gap;
    const classes = [...new Set(units)];
    let rmax = 0;
    for (const c of classes) if (c.radius > rmax) rmax = c.radius;
    const lane = this.laneW + 2 * rmax;
    return (this.sc.openings ?? []).map((o, k) => {
      const ticks = Array.from(this.entered[k]).filter(t => t >= 0).sort((a, b) => a - b);
      const n = ticks.length;
      let rate = 0;
      if (n >= 5) {
        const a = ticks[Math.floor(n * 0.1)], b = ticks[Math.min(n - 1, Math.ceil(n * 0.9))];
        rate = b > a ? (0.8 * n) / ((b - a) * DT) : 0;
      }
      // Unit class by unit class: the time its units take through the opening, or in the column where that carries fewer
      let time = 0;
      for (const c of classes) {
        const count = units.filter(u => u === c).length, d = 2 * c.radius + gap;
        const through = c.speed * fileDensity(o.width * CELL - 2 * this.sim.inside.motion.rules.chokePad - d, d);
        // (the files of its block at the marching width: a count that halves evenly, as the march takes)
        let files = 1;
        const fit = Math.floor((lane - d) / d + 1 + 1e-9);
        while (files << 1 <= fit) files <<= 1;
        if (files >= 2 && files + (files >> 1) <= fit) files += files >> 1;
        const column = this.laneW > 0 ? (pace * files) / d : Infinity;
        time += count / Math.min(through, column);
      }
      const capacity = time > 0 ? this.N / time : 0;
      return { name: o.name, width: o.width, units: n, rate: round(rate, 2), capacity: round(capacity, 2), share: round(capacity ? rate / capacity : 0, 3), waitMaxS: round(this.waitMax[k] * DT, 2) };
    });
  }

  /**
   * `pathRatioMax` and `pathRatioP95`: per unit, its walked distance ÷ the shortest way over the open cells from where
   * it stood at the last order to where it stands now (`wayFrom`).
   */
  private pathRatios(): [number, number] {
    const { ux, uy } = this.sim, N = this.N;
    const ratios: number[] = [];
    for (let i = 0; i < N; i++) {
      if (Math.hypot(ux[i] - this.orderX[i], uy[i] - this.orderY[i]) < WALK_MIN) continue;
      const found = this.wayFrom(this.map.cellAt(this.orderX[i], this.orderY[i]))[this.map.cellAt(ux[i], uy[i])];
      if (found > 0 && found < Infinity) ratios.push(this.trod[i] / Math.max(found, Math.hypot(ux[i] - this.orderX[i], uy[i] - this.orderY[i])));
    }
    ratios.sort((a, b) => a - b);
    const n = ratios.length;
    return [n ? ratios[n - 1] : 0, n ? ratios[Math.floor(0.95 * (n - 1))] : 0];
  }

  /** Since the last order: the highest and the 95th percentile of the units' walked distance ÷ the straight line to where they stand now, and the share of pairs that changed order along the way to the goal. */
  private sinceOrder(): [number, number, number] {
    const { ux, uy } = this.sim, N = this.N;
    const ratios: number[] = [];
    const was = new Float64Array(N), now = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const straight = Math.hypot(ux[i] - this.orderX[i], uy[i] - this.orderY[i]);
      if (straight >= WALK_MIN) ratios.push(this.trod[i] / straight);
      was[i] = this.orderX[i] * this.orderDx + this.orderY[i] * this.orderDy;
      now[i] = ux[i] * this.orderDx + uy[i] * this.orderDy;
    }
    ratios.sort((a, b) => a - b);
    let pairs = 0, swapped = 0;
    for (let i = 0; i < N; i++) {
      for (let j = i + 1; j < N; j++) {
        const d = was[i] - was[j];
        if (d > ORDER_APART) {
          pairs++;
          if (now[j] - now[i] > ORDER_SWAP) swapped++;
        } else if (d < -ORDER_APART) {
          pairs++;
          if (now[i] - now[j] > ORDER_SWAP) swapped++;
        }
      }
    }
    const n = ratios.length;
    return [n ? ratios[n - 1] : 0, n ? ratios[Math.floor(0.95 * (n - 1))] : 0, pairs ? swapped / pairs : 0];
  }

  /** The most motion reversals per second of one unit, over units that marched at least `JITTER_MIN_S`. */
  private jitterWorst(): number {
    let worst = 0;
    for (let i = 0; i < this.N; i++) {
      const t = this.marchedOf[i] * DT;
      if (t >= JITTER_MIN_S && this.jitterOf[i] / t > worst) worst = this.jitterOf[i] / t;
    }
    return worst;
  }

  /** How the army stands now (see `Metrics.restOffRowUnits`, `restClassPieces`, `restFarCells`). */
  private atRest(): Pick<Metrics, 'restOffRowUnits' | 'restClassPieces' | 'restFarCells'> {
    const { ux, uy, ucls, N } = this.sim, units = this.sim.inside.units, facing = this.sim.inside.facing;
    if (!facing) return { restOffRowUnits: 0, restClassPieces: 0, restFarCells: 0 };
    const [fx, fy] = facing, gap = formationShape(this.sim.inside.shape, this.sim.army.scale).gap;
    const gx = (this.sim.goalCell % this.map.w + 0.5) * CELL, gy = (Math.floor(this.sim.goalCell / this.map.w) + 0.5) * CELL;
    const piece = new Int32Array(N).fill(-1), seen = new Set<number>();
    let off = 0, pieces = 0, far = 0;
    for (let i = 0; i < N; i++) {
      const s = units[i].radius * 2 + gap;
      let inRow = false;
      for (let j = 0; j < N && !inRow; j++) {
        if (j === i || ucls[j] !== ucls[i]) continue;
        const rx = ux[j] - ux[i], ry = uy[j] - uy[i], along = Math.abs(rx * fx + ry * fy), across = Math.abs(ry * fx - rx * fy);
        inRow = Math.min(along, across) <= s * REST_ALIGNED && Math.abs(Math.max(along, across) - s) <= s * REST_ALIGNED;
      }
      if (!inRow) off++;
      far = Math.max(far, Math.hypot(ux[i] - gx, uy[i] - gy) / CELL);
      seen.add(ucls[i]);
      if (piece[i] >= 0) continue;
      // (a new piece: every member of the class within reach of it, and of those, ...)
      pieces++;
      piece[i] = i;
      for (const todo = [i]; todo.length;) {
        const a = todo.pop()!;
        for (let j = 0; j < N; j++) {
          if (piece[j] >= 0 || ucls[j] !== ucls[i] || Math.hypot(ux[j] - ux[a], uy[j] - uy[a]) > s * REST_LINK) continue;
          piece[j] = i;
          todo.push(j);
        }
      }
    }
    return { restOffRowUnits: off, restClassPieces: pieces - seen.size, restFarCells: round(far, 1) };
  }

  /** Side steps (see `Metrics.sideSteps`): each unit's path over the last two seconds, looked at a second back. */
  private measureSideSteps(fresh: boolean): void {
    const { state: mode, marchOf: grp, marches } = this.sim.inside.motion, { ux, uy } = this.sim;
    const P = this.sidePath, slot = this.tick % SIDE_RING, H = SIDE_W >> 1;
    const at = (i: number, back: number): number => (i * SIDE_RING + ((slot - back) % SIDE_RING + SIDE_RING) % SIDE_RING) * 2;
    for (let i = 0; i < this.N; i++) {
      // (a fresh order or a new map may stand a unit elsewhere: its path begins again)
      if (fresh) this.sideRun[i] = 0;
      const o = at(i, 0);
      P[o] = ux[i];
      P[o + 1] = uy[i];
      this.sideKeep[o >> 1] = !fresh && mode[i] === MARCH && grp[i] >= 0 && !marches[grp[i]].arrived ? 1 : 0;
      if (++this.sideRun[i] < SIDE_RING) {
        this.sideDev[i] = this.sideAmp[i] = this.sideRise[i] = 0;
        continue;
      }
      const c = at(i, SIDE_W), a = at(i, SIDE_W + H), b = at(i, SIDE_W - H), a2 = at(i, 2 * SIDE_W);
      const off = (p: number, q: number): number => {
        const dx = P[q] - P[p], dy = P[q + 1] - P[p + 1], l = Math.sqrt(dx * dx + dy * dy);
        return l < SIDE_MIN * CELL ? 0 : Math.abs((P[c] - P[p]) * dy - (P[c + 1] - P[p + 1]) * dx) / l;
      };
      const dev = off(a, b);
      let amp = 0;
      if (dev >= SIDE_MIN * CELL && this.sideKeep[c >> 1] && off(a2, o) < 2 * dev && bodyClear(this.map, P[a], P[a + 1], P[b], P[b + 1], this.radius[i])) amp = dev;
      // Counted at its furthest out: the step before was further off its line than the one before it and than this one
      if (this.sideAmp[i] > 0 && this.sideRise[i] && dev < this.sideDev[i] && this.tick - this.sideLast[i] > H) {
        this.sideN++;
        this.sideSum += this.sideAmp[i] / CELL;
        this.sideLast[i] = this.tick;
      }
      this.sideRise[i] = dev >= this.sideDev[i] ? 1 : 0;
      this.sideDev[i] = dev;
      this.sideAmp[i] = amp;
    }
  }

  /**
   * `wayFrom` from cell `from`, searched once per cell a unit stood in at the last order and kept until the next
   * order: the walls do not change during a run. The metrics are asked for many times during a run by the replay
   * page; a search per unit each time, over a long winding map, came to seconds a time and left the page's run far
   * behind its replay.
   */
  private wayFrom(from: number): Float32Array {
    let cost = this.ways.get(from);
    if (!cost) this.ways.set(from, (cost = wayFrom(this.map, from)));
    return cost;
  }

  /** The metrics so far (final once `done`). */
  metrics(): Metrics {
    const end = this.doneTick >= 0 ? this.doneTick : this.tick;
    const first = Math.max(0, this.firstOrderTick);
    const idealS = (this.lastOrderTick - first) * DT + this.idealLastS;
    const finishS = (end - first) * DT;
    let gaveUp = 0;
    for (let i = 0; i < this.N; i++) if (this.sim.inside.motion.state[i] === IDLE && this.sim.planned) gaveUp++;
    const opens = this.openingMetrics();
    const atOpen = this.classMetrics(), gateSteps = this.gateN.reduce((a, b) => a + b, 0);
    const [walkMax, walkP95, inverted] = this.sinceOrder();
    const [pathMax, pathP95] = this.pathRatios();
    return {
      units: this.N,
      ticks: this.tick,
      finished: this.finished,
      gaveUp,
      finishS: round(finishS, 2),
      idealS: round(idealS, 2),
      finishRatio: round(idealS > 0 ? finishS / idealS : 0, 3),
      startDelayS: round(this.startDelay, 2),
      frontGoS: round(Math.max(0, this.frontGo), 2),
      walkRatioMax: round(walkMax, 3),
      walkRatioP95: round(walkP95, 3),
      pathRatioMax: round(pathMax, 3),
      pathRatioP95: round(pathP95, 3),
      orderInvertShare: round(inverted, 4),
      frontStallMaxS: round(this.stallMax, 2),
      earlyHomeMax: this.earlyMax,
      earlyHomeUnitS: round(this.earlyN * DT, 1),
      cutOffUnits: this.cutUnits,
      cutOffMaxS: round(this.cutMax, 2),
      leftSpeedMean: round(this.leftN ? this.leftSum / this.leftN : 0, 3),
      leftSpeedMax: round(this.leftMax, 3),
      leftFastShare: round(this.leftN ? this.leftFast / this.leftN : 0, 4),
      placeDistMean: round(this.distN ? this.distSum / this.distN : 0, 3),
      placeDistPeak: round(this.distPeak, 3),
      farSideUnitS: round(this.farSideN * DT, 1),
      sideSteps: this.sideN,
      sideStepCells: round(this.sideSum, 1),
      placeBackTicks: this.backTicks,
      placeBackMemberTicks: this.backMembers,
      rankEndBackTicks: this.endBack,
      overSpeedMemberTicks: this.overN,
      overSpeedMax: round(this.overMax, 3),
      placeSideSpeedMax: round(this.sideMax, 3),
      bendPaceShare: round(this.bendN ? this.bendSum / this.bendN : 0, 3),
      straightPaceShare: round(this.straightN ? this.straightSum / this.straightN : 0, 3),
      bendS: round(this.bendN * DT, 2),
      wallOverlapMemberTicks: this.wallN,
      heavyOverlapTicks: this.heavyTicks,
      heavyOverlapPairsMax: this.heavyMax,
      heavyOverlapPairS: round(this.heavyPairs * DT, 1),
      marchOverlapPairsMax: this.marchHeavyMax,
      placeOutsideMax: round(this.outsideMax, 2),
      probeOffMapTicks: this.probeOff,
      unitSpeedMax: round(this.unitMax, 3),
      unitOverSpeedTicks: this.unitOver,
      jitterRate: round(this.jitterT ? this.jitterN / (this.jitterT * DT) : 0, 4),
      jitterWorst: round(this.jitterWorst(), 3),
      rankGapMax: round(this.gapMax, 2),
      leaveLateralMax: round(this.leaveLat, 2),
      leaveDistMax: round(this.leaveDist, 2),
      unitPaceMax: round(this.paceMax, 3),
      deployPaceMax: round(this.deployMax, 3),
      rankHomeInversions: this.rankInversions(),
      frontStopGo: this.stopGo,
      frontSpeedChange: round(this.frontN ? this.frontDv / (this.frontN * DT) : 0, 3),
      formationS: round(this.arrivalTick >= 0 ? Math.max(0, end - this.arrivalTick) * DT : 0, 2),
      laneOutS: round(this.laneOut * DT, 2),
      formSlantShare: round(this.slantMax, 3),
      slantShareMax: round(this.slantAll, 3),
      holeShareMax: round(this.holeMax, 3),
      rankMidSwing: round(this.midSwing, 3),
      rankMidSwingS: round(this.midSwingTicks * DT, 2),
      rankHoldSwing: round(this.holdSwing, 3),
      rankHoldSwingS: round(this.holdSwingTicks * DT, 2),
      deployFarMax: round(this.deployFar, 2),
      unitOverNowMax: round(this.overNow, 3),
      paceOverMax: round(this.paceOver, 3),
      paceOverS: round(this.paceOverTicks * DT, 2),
      drawnOutMax: round(this.drawnMax, 2),
      drawnOutS: round(this.drawnTicks * DT, 2),
      closeUpS: round(Math.max(this.closeUp, this.closeFrom >= 0 ? (this.tick - this.closeFrom) * DT : 0), 2),
      placeGapMin: round(this.gapMin < Infinity ? this.gapMin : 1, 3),
      classMixShare: round(this.mixMax, 3),
      laneWallCells: this.laneWall,
      placeInWallS: round(this.placeWall * DT, 1),
      placeCrossings: this.placeCross,
      placeBodyS: round(this.placeBody * DT, 1),
      unitMixShare: round(this.unitMix, 3),
      rowBentShare: round(this.rowBent, 3),
      earlySpreadUnits: this.spreadEarly,
      looseEarlyMax: this.looseMax,
      looseEarlyUnitS: round(this.looseSum, 1),
      restInWall: this.inWalls(),
      ...this.atRest(),
      formUpS: round(this.formUp, 2),
      offPlaceMaxS: round(this.offMax, 2),
      columns: this.columnsMax,
      aloneUnits: this.alone,
      gatherS: round(this.gatherTick >= 0 ? (this.gatherTick - this.lastOrderTick) * DT : 0, 2),
      gatherUnits: this.gatherN,
      walkBackMax: round(this.walkBack, 2),
      leftBehind: this.leftBehindN,
      entryWaitMaxS: round(Math.max(0, ...this.waitMax) * DT, 2),
      heldMaxS: round(this.heldMax * DT, 2),
      heldUnitS: round(this.heldTicks * DT, 1),
      millUnits: this.milled.reduce((a, b) => a + b, 0),
      millUnitS: round(this.millSamples * MILL_EVERY * DT, 1),
      openShareMin: opens.reduce((a, o) => (2 * o.units >= this.N && o.share < a ? o.share : a), 1),
      openingsUsed: opens.filter(o => o.units >= 0.05 * this.N).length,
      openSideShare: round(opens.length ? (opens.reduce((a, o) => a + o.units, 0) - Math.max(...opens.map(o => o.units))) / this.N : 0, 3),
      openings: opens,
      funnelLoose: Math.max(0, ...atOpen.map(c => c.loose)),
      gatePaceMean: Math.max(0, ...atOpen.map(c => c.paceMean)),
      gatePaceMax: Math.max(0, ...atOpen.map(c => c.paceMax)),
      gateFastShare: round(gateSteps ? this.gateFast.reduce((a, b) => a + b, 0) / gateSteps : 0, 3),
      classesAtOpenings: atOpen,
      msPerTick: round(this.tick ? this.stepMs / this.tick : 0, 3),
      msPerTickMax: round(this.tickMsMax, 3),
      checksum: this.hasher.digest() >>> 0,
    };
  }
}

const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;

export { CELL, DT };

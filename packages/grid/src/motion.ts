/**
 * Unit motion: the game declares its units (full speed, body radius, rank class, position and velocity) and gives
 * orders; each step this moves every unit and leaves its new position and velocity in the motion's arrays, which the
 * game applies (draws, or copies into its own state).
 *
 * A group ordered somewhere marches as a column (the march system: `createMarch`, `updateMarches`, `steerMember`) at
 * the pace of its slowest unit, or, for a goal within the ground it stands on, has every unit walk straight to its
 * spot. By default, neighbours gather and march as one column, separate bodies march independently and isolated
 * units walk alone. They form one formation at the goal. MoveOrder.assembly keeps them together from the start
 * and can require everyone to take their places before the column sets off.
 *
 * Everything about how a unit moves is decided here: keeping its place, coming up with it at its own full speed,
 * walking to its spot on its own (straight, by the ground's detour, or along the flow field), leaving a
 * column it cannot keep up with, giving up on a spot it cannot reach, gathering and shedding speed, and friendly
 * units overlapping softly: they pass through each other where their ways cross and settle apart where they stand.
 * Obstacles of the ground stay hard. What is specific to a game (which units give way to which, which may not be
 * walked through) comes in through `MotionContacts`.
 *
 * Results are deterministic: the same calls with the same inputs give the same bits.
 */
import { dmath } from '@pocketrts/determinism';
import type { Body } from './body.js';
import { BucketGrid } from './buckets.js';
import { DIR_NONE } from './dirs.js';
import { flowDirection, type FlowField } from './flowfield.js';
import type { FormationOptions, FormationUnit } from './formation.js';
import { leadsOn, occupies, onwardPassage, type Passage } from './motionPassage.js';
import { readSections, sections, travel } from './motionCohesion.js';
import { wings } from './marchTrail.js';
import { updateMarches, type occupiedTrail } from './march.js';
import { FOLLOW, SLOT, STEER, STEER_APART, STEER_KEEP, STEER_LEAVE, STEER_PUSH, steerMember } from './marchFollow.js';
import { MEMBER_FREE, type March, type MarchGround, type MarchMembers, type MarchRules } from './marchTypes.js';
import { clearDetour, dropFromGroup, halt, live, walk } from './motionOrder.js';
import { MOVE_HOME, MOVE_IDLE, MOVE_WALK, canMoveFrom, drive, fullSpeed, seek, separate, tryMove, walkSpeed } from './motionWalk.js';

export { MOVE_HOME, MOVE_IDLE, MOVE_MARCH, MOVE_WALK } from './motionWalk.js';
export { orderMove, rerouteGroup, walkToSpots } from './motionOrder.js';
export { bodyClear } from './motionWalk.js';

/** Rule values of unit motion; distances are world units, times seconds. */
export interface MotionRules {
  /** The size of the world relative to the one the defaults were made for (see `motionRules`): "there" means within half of it. Default 1. */
  scale: number;
  /**
   * A unit gathers and sheds speed at this many times its own full speed per second, so it swings onto a new course
   * instead of snapping to it and reaches full speed in 1 ÷ `accel` seconds, whatever its speed. Default 4.
   */
  accel: number;
  /** A unit walking to a point on its own eases into it over this many seconds. Default 0.3. */
  ease: number;
  /**
   * A unit walking to its spot on its own that has come no nearer to it for this many seconds stays where it is (its
   * spot cannot be reached); a new order, or `walkToSpots`, sets it walking again. Default 5.
   */
  giveUp: number;
  /**
   * Overlapping friendly units move apart no faster than this share of their full speed: enough to settle apart
   * where they stand, never enough to hold up a unit that walks. Default 0.5.
   */
  push: number;
  /**
   * On a default order a member farther than `detach` from its place walks on alone if, over `stuck` seconds,
   * it neither gains on its place nor moves beyond its own radius. Explicit assembly orders keep the member.
   * Defaults 256 world units and 2 seconds.
   */
  detach: number;
  stuck: number;
  /** A unit that cannot see the point it walks to looks for a way round every this many seconds, within this many cells (`MarchGround.detour`). Defaults 0.2, 60. */
  repath: number;
  detour: number;
  /**
   * Units ordered together march together when they stand near each other: two units no further apart than this,
   * with nothing between them, belong together, and so does everybody joined to them by such neighbours. Units that
   * are joined to nobody else of their order go their own way (see `orderMove`). Default 256.
   */
  near: number;
}

export const DEFAULT_MOTION_RULES: Readonly<MotionRules> = Object.freeze({
  scale: 1, accel: 4, ease: 0.3, giveUp: 5, push: 0.5, detach: 256, stuck: 2, repath: 0.2, detour: 60, near: 256,
});

/**
 * The default motion rules for a world `scale` times the size of the one they were made for (cells of about 32
 * units), as `marchRules` does for the march: the rules that are distances are multiplied by it.
 * @param overrides Rule values to use instead, as given (not scaled).
 */
export function motionRules(scale: number, overrides: Partial<Omit<MotionRules, 'scale'>> = {}): MotionRules {
  return { ...DEFAULT_MOTION_RULES, scale, detach: DEFAULT_MOTION_RULES.detach * scale, near: DEFAULT_MOTION_RULES.near * scale, ...overrides };
}

/**
 * What a game decides about two of its units whose bodies overlap. Without these every unit is friendly to every
 * other: they overlap softly.
 */
export interface MotionContacts {
  /** Optional unit contact shapes. Each declared unit radius must enclose its shape at every heading.
   * Ground, spacing and broad phase still use the declared discs. */
  body?(i: number): Body;
  /**
   * How much of their overlap unit i gives way to unit j, as a share: called for overlapping pairs, with the share
   * the motion would use (`share`). The motion ranks units by how firmly they stand: a unit on its spot most, then
   * one keeping its place in a column, then any other. A unit gives way to nobody less firm than itself, all of the
   * overlap to anyone firmer, and to an equal by size, the smaller giving way more; a unit on its spot gives way to
   * nobody, not even another on its spot. Return 0 to let i stand in j (a shooter others may stand in, say), more to
   * have it give way.
   */
  yield?(i: number, j: number, share: number): number;
  /**
   * Whether unit i may not walk through unit j (an opponent, say). The push between them then also holds against
   * the way i walks and is not limited to a share of its speed; friendly units only ever push each other sideways
   * while they walk.
   */
  solid?(i: number, j: number): boolean;
}

export interface MotionOptions {
  /** The most units there will be at once: the index of a removed unit is reused (`addUnit`). */
  capacity: number;
  /** The ground of a movement layer. Every layer's ground has the same size. */
  grounds: (layer: number) => MarchGround;
  /** The march rules and the motion rules, for the same world scale. */
  rules: MarchRules;
  moves?: MotionRules;
  contacts?: MotionContacts;
  /** A unit's condition as the march system reads it (`MEMBER_…` flags); none by default. */
  memberState?(i: number): number;
  /**
   * The game's own position and velocity arrays (at least `capacity` long), where it keeps them itself: the motion
   * reads and writes these instead of arrays of its own.
   */
  x?: Float32Array;
  y?: Float32Array;
  vx?: Float32Array;
  vy?: Float32Array;
}

/** A unit as the game declares it: its rank class, unit class (default 0), body radius and full speed (world units per second), where it stands, and its movement layer (default 0). */
export interface MotionUnit extends FormationUnit {
  x: number;
  y: number;
  layer?: number;
}

/** An order to a group of units. */
export interface MoveOrder {
  /** The goal. Where nobody can stand there, the middle of the nearest free cell within 12 cells is taken. */
  x: number;
  y: number;
  /**
   * The facing at the goal; zero or left out: the direction the units arrive in there (the last stretch of their way to
   * the goal, or the straight line from where they stand where they see it).
   */
  fx?: number;
  fy?: number;
  /** The formation at the goal and on the way, as `lineFormation` options (see `formationShape`). */
  shape?: Partial<FormationOptions>;
  /** The movement layer the group moves on. Default 0. */
  layer?: number;
  /** Whether a column halts while enough of its members are engaged. Default false. */
  hold?: boolean;
  /**
   * Keep the selection together as one column. Formed ranks can set off straight ahead.
   * On a sharp change of bearing members take their new places at their own speed before advancing.
   * Ask scattered members to gather first. A change of formation always gathers the new ranks.
   * Omit to let separate bodies march independently.
   */
  assembly?: 'formed' | 'gather';
}

/**
 * The units given one order together. By default, units that stand apart march as several columns (`columns`); `Motion.marchOf`
 * tells each unit's, `march` is the group's main one.
 */
export interface MoveGroup {
  /** Its index in `Motion.groups`. */
  id: number;
  alive: boolean;
  /** The units of the group, in the order they were given. */
  units: Int32Array;
  layer: number;
  /** The column the group marches as, the one of most units among those still on their way where there are several; null when its units walk to their spots on their own. */
  march: March | null;
  /** The group's columns on their way, in the order of their first units in `units`: one if kept together, otherwise one per body of neighbouring units. One that has ended is taken out on the next step. */
  columns: March[];
  /** Whether the order keeps the units in one column. */
  together: boolean;
  /** The facing as requested (zero for automatic), before solving the route. */
  requestX: number;
  requestY: number;
  /** The goal, the cell it is in, and the goal's flow field (kept in use while the group is alive). */
  destX: number;
  destY: number;
  destCell: number;
  field: FlowField | null;
  /** The facing at the goal (a unit vector), and the width and depth of the formation there. */
  fx: number;
  fy: number;
  width: number;
  depth: number;
  /**
   * Per unit of `units`: its spot in the formation as laid out round the goal. `Motion.spotX`, `spotY` start as
   * these; a game that fits the spots to its map writes the fitted ones there.
   */
  rawX: Float32Array;
  rawY: Float32Array;
  /** The pace of the group: its slowest unit's full speed. */
  pace: number;
  /** The formation options of the order. */
  shape: Partial<FormationOptions>;
  hold: boolean;
  /** The group's column ended for want of a way to the goal, and its units stay where they are. */
  stranded: boolean;
}

/** The units and their motion. The game reads everything and writes what is marked so; the rest is written by the functions here. */
export interface Motion {
  readonly options: MotionOptions;
  readonly rules: MarchRules;
  readonly moves: MotionRules;
  /** Indices in use: 0 … n − 1, those of removed units among them (`alive` 0) until `addUnit` reuses them. */
  n: number;
  /** Position and velocity. The game may write them between steps (to set a unit down elsewhere). */
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  /** As declared: body radius, full speed, rank class, unit class, movement layer, and whether the unit is in use. */
  readonly radius: Float32Array;
  readonly speed: Float32Array;
  /**
   * Per unit, a factor on its full speed, 1 when declared: the game writes it at any time (a slow, a haste), and the
   * unit's speed, its acceleration and its column's pace follow. Ground and weather come on top
   * (`MarchGround.speedAt`, `speedScale`).
   */
  readonly speedFactor: Float32Array;
  readonly rank: Int16Array;
  readonly kind: Int32Array;
  readonly layer: Uint8Array;
  readonly alive: Uint8Array;
  /** `MOVE_IDLE`, `MOVE_MARCH`, `MOVE_WALK` or `MOVE_HOME`. */
  readonly state: Uint8Array;
  /** Each unit's spot at the goal of its order. The game may write them (to fit them to its map), then calls `walkToSpots`. */
  readonly spotX: Float32Array;
  readonly spotY: Float32Array;
  /** Per unit: its group (index into `groups`, −1: none) and the march it is in (index into `marches`, −1: none). */
  readonly group: Int16Array;
  readonly marchOf: Int16Array;
  /** Per unit, from the formation of its order: rank, place in the rank, and its offsets across and along the formation. */
  readonly row: Int16Array;
  readonly col: Int16Array;
  readonly lat: Float32Array;
  readonly fwd: Float32Array;
  /** Per unit: what `steerMember` answered the last step it was steered, and how firmly it stands this step (1: on its place in the column, 2: within its own radius of its spot). */
  readonly steered: Uint8Array;
  readonly inRank: Uint8Array;
  readonly marches: March[];
  readonly groups: MoveGroup[];
  /** Working state. */
  readonly work: {
    members: Omit<MarchMembers, 'n'> & { n: number };
    sections: ReturnType<typeof sections>;
    buckets: BucketGrid;
    reach: number;
    best: Float32Array; since: Int32Array; lagX: Float32Array; lagY: Float32Array; lagRef: Float32Array; lagSince: Int32Array; stalled: Uint8Array;
    /** Per march: the group it was made for, and whether a member of it is still coming to its place while it gathers. */
    owner: number[]; waited: number[];
    /** At most one pending fallback search per column. */
    assemblySearch: (FlowField | undefined)[];
    /** Per member, a route to the last reachable stretch of a moving rank. */
    regroup: (FlowField | undefined)[];
    /** Travelling places to resume after the terrain-constrained ranks assemble. */
    resume: ({ x: Float64Array; y: Float64Array; trail: ReturnType<typeof occupiedTrail> } | undefined)[];
    /** Members whose new places cannot be reached on this side of a wall. */
    rejoin: Uint8Array;
    /** Per march, passages occupied on a forward change of goal. */
    passages: (Passage[] | undefined)[];
    /** Per member, the passage it is committed to until it can rejoin ahead. */
    passage: (Passage | undefined)[];
    /** A clear local adjustment ends at the assembly positions. */
    local: ('shift' | 'form' | 'arrive' | undefined)[];
    /** The ground the ranks are forming on stays put while orders change. */
    rallyX: number[]; rallyY: number[];
    /** Displacement for this shape and direction only, relative to the fixed rally point. */
    rallyOffset: ({ x: number; y: number } | undefined)[];
    wayX: Float32Array; wayY: Float32Array; wayAt: Int32Array; hasWay: Uint8Array;
    /** The most a unit walking to its spot moves at, before the ground's factors: the pace of the column it arrived with, Infinity for its own full speed. */
    walkTop: Float32Array;
    fromX: Float32Array; fromY: Float32Array; wantX: Float32Array; wantY: Float32Array; pushX: Float32Array; pushY: Float32Array; easeX: Float32Array; easeY: Float32Array;
    /** The eased push can still carry pressure from the previous file. */
    filePush: Uint8Array;
    firm: Uint8Array; path: Int32Array;
    tick: number; dt: number;
  };
}

export function createMotion(options: MotionOptions): Motion {
  const N = options.capacity, gr = options.grounds(0);
  const f = (): Float32Array => new Float32Array(N);
  const grp = new Int16Array(N).fill(-1), row = new Int16Array(N), col = new Int16Array(N), lat = f();
  const alive = new Uint8Array(N), x = options.x ?? f(), y = options.y ?? f();
  const speed = f(), factor = f().fill(1);
  const mo: Motion = {
    options, rules: options.rules, moves: options.moves ?? motionRules(options.rules.scale),
    n: 0, x, y, vx: options.vx ?? f(), vy: options.vy ?? f(), radius: f(), speed, speedFactor: factor, rank: new Int16Array(N), kind: new Int32Array(N), layer: new Uint8Array(N), alive,
    state: new Uint8Array(N), spotX: f(), spotY: f(), group: new Int16Array(N).fill(-1), marchOf: grp, row, col, lat, fwd: f(),
    steered: new Uint8Array(N), inRank: new Uint8Array(N), marches: [], groups: [],
    work: {
      members: {
        n: 0,
        alive: i => alive[i] !== 0,
        march: i => grp[i],
        leave: i => walk(mo, i),
        x: i => x[i],
        y: i => y[i],
        row: i => row[i],
        col: i => col[i],
        state: options.memberState ?? (() => 0),
        speed: i => speed[i] * factor[i],
      },
      sections: sections(N),
      // Buckets two cells across: a unit's neighbours are within its radius and the largest one's
      buckets: new BucketGrid(Math.ceil(gr.w / 2), Math.ceil(gr.h / 2), gr.cellSize * 2, N),
      reach: 0,
      best: f(), since: new Int32Array(N), lagX: f(), lagY: f(), lagRef: f(), lagSince: new Int32Array(N), stalled: new Uint8Array(N), owner: [], waited: [], assemblySearch: [], regroup: [], resume: [], rejoin: new Uint8Array(N), passage: [], passages: [], local: [], rallyX: [], rallyY: [], rallyOffset: [],
      wayX: f(), wayY: f(), wayAt: new Int32Array(N), hasWay: new Uint8Array(N), walkTop: new Float32Array(N).fill(Infinity),
      fromX: f(), fromY: f(), wantX: f(), wantY: f(), pushX: f(), pushY: f(), easeX: f(), easeY: f(), filePush: new Uint8Array(N),
      firm: new Uint8Array(N), path: new Int32Array(4096),
      tick: 0, dt: 1 / 30,
    },
  };
  return mo;
}

/**
 * Declare a unit; returns its index. It stands where it is put, with no order. It takes the lowest index a removed
 * unit has freed (`removeUnit`), else the next one after all in use, so the indices are the same for the same calls;
 * a reused index carries nothing of the unit removed from it.
 */
export function addUnit(mo: Motion, unit: MotionUnit): number {
  // (the slots past `n` have never been used: the first free one is a freed slot below `n`, or `n` itself)
  const i = mo.alive.indexOf(0);
  if (i < 0) throw new RangeError('addUnit: more units than the motion\'s capacity');
  if (i === mo.n) mo.n++;
  mo.work.members.n = mo.n;
  freshSlot(mo, i);
  mo.x[i] = mo.spotX[i] = unit.x;
  mo.y[i] = mo.spotY[i] = unit.y;
  mo.vx[i] = mo.vy[i] = 0;
  mo.radius[i] = unit.radius;
  mo.speed[i] = unit.speed;
  mo.speedFactor[i] = 1;
  mo.rank[i] = unit.row;
  mo.kind[i] = unit.kind ?? 0;
  mo.layer[i] = unit.layer ?? 0;
  mo.alive[i] = 1;
  mo.state[i] = MOVE_IDLE;
  mo.group[i] = mo.marchOf[i] = -1;
  if (unit.radius > mo.work.reach) mo.work.reach = unit.radius;
  return i;
}

/**
 * Everything of slot i as `createMotion` left it: a unit added there carries no state of one removed from it. The
 * game's own arrays (`MotionOptions.x` and the others) are written by `addUnit` itself.
 */
function freshSlot(mo: Motion, i: number): void {
  const w = mo.work;
  mo.row[i] = mo.col[i] = 0;
  mo.lat[i] = mo.fwd[i] = 0;
  mo.steered[i] = mo.inRank[i] = 0;
  w.best[i] = w.since[i] = w.lagX[i] = w.lagY[i] = w.lagRef[i] = w.lagSince[i] = w.stalled[i] = 0;
  w.wayX[i] = w.wayY[i] = w.wayAt[i] = w.hasWay[i] = 0;
  w.walkTop[i] = Infinity;
  w.fromX[i] = w.fromY[i] = w.wantX[i] = w.wantY[i] = w.pushX[i] = w.pushY[i] = w.easeX[i] = w.easeY[i] = w.filePush[i] = 0;
  w.firm[i] = 0;
  w.passage[i] = undefined;
  w.regroup[i] = undefined;
  w.rejoin[i] = 0;
}

/**
 * Take a unit out for good (it died, say): it leaves its group and column and no longer moves or overlaps anybody.
 * Its index is free for the next `addUnit`: the game drops whatever it keeps under that index.
 */
export function removeUnit(mo: Motion, i: number): void {
  mo.work.regroup[i] = undefined;
  mo.alive[i] = 0;
  mo.state[i] = MOVE_IDLE;
  mo.marchOf[i] = -1;
  dropFromGroup(mo, i);
}

/** Have units stop where they are, with no order: they leave their group and column. */
export function haltUnits(mo: Motion, units: ArrayLike<number>): void {
  for (let k = 0; k < units.length; k++) {
    const i = units[k];
    halt(mo, i);
    dropFromGroup(mo, i);
  }
}

/**
 * Whether there is no way to the goal of field `f` from (x, y): an open cell the settled field gives no direction. A
 * blocked cell has none either, but whoever stands on one can walk out of it, so that does not count.
 */
function noWay(gr: MarchGround, f: FlowField | null, x: number, y: number): boolean {
  if (!f || f.pending || f.dead || gr.stale?.(f)) return false;
  const c = gr.cellAt(x, y);
  return !gr.blocked(c) && flowDirection(f, c) === DIR_NONE;
}

/** One step of unit i as a member of its march: the march system says whether it keeps its place, finds its own way, or leaves. */
function marchStep(mo: Motion, gr: MarchGround, i: number): void {
  const w = mo.work, G = mo.groups[mo.group[i]], g = mo.marches[mo.marchOf[i]], x = mo.x[i], y = mo.y[i];
  // No way to the goal from where the unit stands (the way was closed between it and the column): it leaves the
  // march and stays, and the column does not wait for it
  if (noWay(gr, G.field, x, y)) {
    halt(mo, i);
    return;
  }
  const top = fullSpeed(mo, gr, i), free = ((mo.options.memberState?.(i) ?? 0) & MEMBER_FREE) !== 0;
  if (g.gather && G.together && !free && !g.blocked && !g.loose) {
    const slot = g.rowStart[mo.row[i]] + mo.col[i];
    g.mSpotX[slot] = mo.spotX[i];
    g.mSpotY[slot] = mo.spotY[i];
    if (w.local[g.id] === 'arrive') {
      g.mX[slot] = mo.spotX[i];
      g.mY[slot] = mo.spotY[i];
    }
    const tx = g.mX[slot], ty = g.mY[slot];
    const off = dmath.hypot(tx - x, ty - y);
    if (off > mo.radius[i]) w.waited[g.id] = 1;
    else mo.inRank[i] = w.resume[g.id] ? 2 : 1;
    mo.steered[i] = STEER_KEEP;
    const shift = w.local[g.id] === 'shift';
    if (shift) w.walkTop[i] = g.speed;
    seek(mo, gr, i, shift ? walkSpeed(mo, gr, i) : top, tx, ty);
    return;
  }
  const travelling = G.together && !free && g.alive && !g.arrived && !g.tail && !g.blocked && !g.loose && g.opposedT <= 0;
  const what = travelling ? travel(mo, gr, g, i, top)
    : steerMember(gr, g, mo.rules, mo.row[i], mo.col[i], x, y, mo.spotX[i], mo.spotY[i], top, free);
  if (!travelling || what !== STEER_APART) w.regroup[i] = undefined;
  mo.steered[i] = what;
  if (what === STEER_LEAVE) {
    walk(mo, i);
    // Let go by its column, it walks to its spot at no more than the pace it marched at, like the places that go over
    // to their spots: the army arrives at the pace, and a fast unit class let go behind a slower one does not run
    // through it to its spot
    w.walkTop[i] = g.speed;
    walkStep(mo, gr, i);
    return;
  }
  if (what === STEER_KEEP || what === STEER_APART) {
    let passage = w.passage[i];
    const passages = w.passages[g.id];
    if (!passage && passages && G.field && !g.tail) {
      const cell = gr.cellAt(x, y);
      for (const p of passages) if (occupies(gr, p, cell) && leadsOn(gr, p, G.field, cell)) {
        passage = w.passage[i] = p;
        break;
      }
    }
    // A wing can enter a different street on the very first order.
    // If its moving place crosses the wall, check the route from the
    // member's cell before letting it detour back to the entrance.
    // A visible place can also fall behind a file already in the
    // street. Check the same exit before steering back out of it.
    // Test the eligible street axes separately, just as passageAt
    // does. A lateral step can hide a retreat on the occupied axis.
    const backing = g.split && ((Math.abs(g.hx) >= 0.5 && STEER.vx * g.hx < 0)
      || (Math.abs(g.hy) >= 0.5 && STEER.vy * g.hy < 0));
    if (!passage && !w.rejoin[i] && travelling && G.field && (what === STEER_APART || backing)) {
      passage = w.passage[i] = onwardPassage(gr, g, G.field, x, y);
    }
    // At an elbow the straight heading would run into the far wall.
    // Discard any detour to the old rank and follow the route around
    // the corner until the moving file is reachable on this side.
    if (passage?.bend && !g.tail && x * passage.dx + y * passage.dy >= passage.exit) {
      w.passage[i] = passage = undefined;
      clearDetour(mo, i);
      w.rejoin[i] = 1;
    }
    if (passage && g.tail) {
      // The front has stopped, but the last files may still be inside.
      // Let them reach their spots at marching pace rather than backing
      // up to an approaching rank at the entrance.
      const { dx, dy, exit } = passage;
      if (x * dx + y * dy < exit && mo.spotX[i] * dx + mo.spotY[i] * dy >= exit) {
        seek(mo, gr, i, walkSpeed(mo, gr, i, g.speed), mo.spotX[i], mo.spotY[i]);
        return;
      }
    }
    if (passage && !g.tail) {
      const { dx, dy, exit } = passage;
      const ahead = (SLOT.x - x) * dx + (SLOT.y - y) * dy;
      const visible = !gr.lineBlocked(x, y, SLOT.x, SLOT.y);
      const remaining = exit - (x * dx + y * dy);
      const inside = remaining > -mo.radius[i];
      const clearTo = Math.max(gr.cellSize, remaining);
      // A step in a bank or a side opening can put the old exit behind
      // rock. Do not alternate a blind step forward with a detour back.
      if (gr.lineBlocked(x, y, x + dx * clearTo, y + dy * clearTo)
        || (!inside && visible && ahead >= -mo.radius[i])) w.passage[i] = undefined;
      else if ((!visible || ahead < -mo.radius[i] || what === STEER_APART || STEER.vx * dx + STEER.vy * dy < 0)
        && (mo.spotX[i] - x) * dx + (mo.spotY[i] - y) * dy > 0) {
        // Follow the stream until the moving rank can be reached on this
        // side. Ease off beyond the exit so the rank can catch up.
        // The front can slow to deploy while the rear ranks still advance.
        // Close only the gap along this passage, at most at marching speed.
        const close = inside && g.v > 0 && ahead > 0
          ? Math.min(walkSpeed(mo, gr, i, g.speed), ahead / mo.rules.leadTime) : 0;
        const pace = Math.min(top, Math.max(close, g.v * (inside ? 1 : 0.5)));
        w.lagSince[i] = w.tick;
        drive(mo, gr, i, dx * pace, dy * pace);
        return;
      }
    }
    if (w.rejoin[i] && !g.tail) {
      // The moving rank is a rendezvous, not a destination across a
      // wall. Follow the route to the goal until the two paths meet.
      const ahead = (SLOT.x - x) * SLOT.hx + (SLOT.y - y) * SLOT.hy;
      const visible = !gr.lineBlocked(x, y, SLOT.x, SLOT.y);
      if (!visible || ahead < -mo.radius[i]) {
        w.lagSince[i] = w.tick;
        if (visible) drive(mo, gr, i, 0, 0);
        else {
          // The head may slow to turn while the rear is still filing
          // through. Close a real gap at up to ordinary marching pace.
          const close = g.v > 0 && ahead > 0
            ? Math.min(walkSpeed(mo, gr, i, g.speed), ahead / mo.rules.leadTime) : 0;
          seek(mo, gr, i, Math.min(top, Math.max(g.v, close)), mo.spotX[i], mo.spotY[i]);
        }
        return;
      }
      w.rejoin[i] = 0;
    }
    if (travelling && what === STEER_APART) {
      // Seek the occupied trail even when the detour takes several seconds.
      const open = gr.standable(SLOT.x, SLOT.y);
      // An extrapolated rear can have both its file and centre outside
      // the map. Hold the last fitted place until the trail reaches it.
      // An off-map cell index can alias a different aisle or the goal.
      if (!open && !gr.standable(SLOT.cx, SLOT.cy)) {
        w.hasWay[i] = 0;
        w.regroup[i] = undefined;
        drive(mo, gr, i, 0, 0);
      } else seek(mo, gr, i, top, open ? SLOT.x : SLOT.cx, open ? SLOT.y : SLOT.cy, true);
      return;
    }
    if (!G.together) {
      // A member can be moving alongside its file or around an obstacle without gaining on its moving place.
      // Compare actual positions over the same interval so pushes that cancel out do not count as progress.
      const d = dmath.hypot(SLOT.x - x, SLOT.y - y);
      const gaining = d < w.lagRef[i] - mo.moves.scale;
      if (gaining || (w.tick - w.lagSince[i]) * w.dt > mo.moves.stuck) {
        if (!gaining && d > mo.moves.detach && dmath.hypot(x - w.lagX[i], y - w.lagY[i]) <= mo.radius[i]) {
          walk(mo, i);
          walkStep(mo, gr, i);
          return;
        }
        w.lagX[i] = x;
        w.lagY[i] = y;
        w.lagRef[i] = d;
        w.lagSince[i] = w.tick;
        w.stalled[i] = gaining ? 0 : 1;
      }
      // A column that gathers stands for as long as a member is still coming to its place: off it by more than its
      // radius, and nearer to it than `stuck` seconds ago
      if (g.gather && d > mo.radius[i] && !w.stalled[i]) w.waited[g.id] = 1;
    }
    if (what === STEER_KEEP) {
      mo.inRank[i] = dmath.hypot(FOLLOW.x - x, FOLLOW.y - y) <= mo.radius[i] ? 1 : 0;
      let vx = STEER.vx, vy = STEER.vy;
      // A file merging on a wing shifts all the places behind it in one step. A member on its place
      // takes up the change of forward pace over a share of its following time. Keep the sidestep
      // immediate, and let anyone off the place, gathering or coming home steer directly.
      const span = wings(g, mo.rules);
      if (span > 0 && !g.gather && !g.tail && !SLOT.onLine && !STEER.apart && mo.inRank[i]) {
        const t = mo.rules.leadTime * (span / g.width);
        const delta = ((mo.vx[i] - vx) * SLOT.hx + (mo.vy[i] - vy) * SLOT.hy) * t / (t + w.dt);
        vx += delta * SLOT.hx;
        vy += delta * SLOT.hy;
      }
      drive(mo, gr, i, vx, vy);
    } else if (gr.standable(SLOT.x, SLOT.y)) seek(mo, gr, i, top, SLOT.x, SLOT.y);
    // Cut off from its place and its rank, it makes for its place by a way round, or for the middle of its rank when
    // the place itself is in an obstacle, and only where neither can be stood on for its spot at the goal
    else if (gr.standable(SLOT.cx, SLOT.cy)) seek(mo, gr, i, top, SLOT.cx, SLOT.cy);
    // (a place behind the unit comes to it: it waits there, and does not go on ahead of its rank)
    else if ((x - SLOT.x) * SLOT.hx + (y - SLOT.y) * SLOT.hy > 0) drive(mo, gr, i, 0, 0);
    else seek(mo, gr, i, top, mo.spotX[i], mo.spotY[i]);
  } else if (what === STEER_PUSH) seek(mo, gr, i, top, mo.spotX[i], mo.spotY[i]);
  else drive(mo, gr, i, 0, 0);
}

/** A unit walking round an obstacle to its spot (it has a way round, see `seek`) gives up after this many times `MotionRules.giveUp` without coming nearer in a straight line. */
const WAY_PATIENCE = 6;

/** One step of unit i towards its spot on its own. */
function walkStep(mo: Motion, gr: MarchGround, i: number): void {
  const w = mo.work, s = mo.moves.scale, d = dmath.hypot(mo.spotX[i] - mo.x[i], mo.spotY[i] - mo.y[i]);
  const top = walkSpeed(mo, gr, i);
  // (on its spot within the step it may take: the last bit is not a jump faster than its full speed, on slow ground either)
  if (d < 0.5 * s && d <= top * w.dt) {
    mo.x[i] = mo.spotX[i];
    mo.y[i] = mo.spotY[i];
    mo.vx[i] = mo.vy[i] = w.wantX[i] = w.wantY[i] = 0;
    mo.state[i] = MOVE_HOME;
    return;
  }
  if (d < w.best[i] - s) {
    w.best[i] = d;
    w.since[i] = w.tick;
    // (on a way round an obstacle it comes no nearer its spot in a straight line for a while: `WAY_PATIENCE` times
    // as long before it gives up)
  } else if ((w.tick - w.since[i]) * w.dt > mo.moves.giveUp * (w.hasWay[i] ? WAY_PATIENCE : 1)) {
    halt(mo, i);
    return;
  }
  // About to step onto its spot, it gives way to nobody any more: held off by a neighbour still settling, it would
  // never arrive
  if (d <= mo.radius[i]) mo.inRank[i] = 2;
  seek(mo, gr, i, top, mo.spotX[i], mo.spotY[i]);
}

/**
 * Advance every unit by one step of `dt` seconds: the columns first, then each unit's own walk, then overlapping
 * units move apart. Nobody moves further in a step than its full speed takes it, whatever moves it. The new positions
 * and velocities are in `Motion.x`, `y`, `vx`, `vy`.
 * @param tick The simulation step (see `updateMarches`).
 */
export function stepMotion(mo: Motion, dt: number, tick: number): void {
  const w = mo.work, { x, y, vx, vy, state } = mo, grounds = mo.options.grounds, N = mo.n;
  w.tick = tick;
  w.dt = dt;
  for (const G of mo.groups) {
    if (!G.alive) continue;
    const gr = grounds(G.layer);
    // Asked for every step, the goal's field stays in use (refreshed after the map changes, never dropped)
    G.field = gr.field(G.destCell);
    // The columns that have ended are the group's no longer; while others march on, the largest of them is its main one
    let kept = 0;
    for (let k = 0; k < G.columns.length; k++) if (w.owner[G.columns[k].id] === G.id && G.columns[k].alive) G.columns[kept++] = G.columns[k];
    G.columns.length = kept;
    // (with none left it has no column: an ended march may be handed out to another group)
    if (!kept) G.march = null;
    else if (!G.columns.includes(G.march!)) G.march = G.columns.reduce((a, g) => (g.n > a.n ? g : a));
    for (const g of G.columns) {
      // No way to the goal from where the column's probe stands (the goal is walled in): the march is over, and the
      // units stay where they are
      if (w.owner[g.id] !== G.id || !live(g) || g.tail || !noWay(gr, g.destCell === G.destCell ? G.field : g.field, g.px, g.py)) continue;
      g.alive = false;
      G.stranded = true;
      for (const i of G.units) if (mo.marchOf[i] === g.id) halt(mo, i);
    }
  }
  for (const g of mo.marches) {
    const moving = w.resume[g.id];
    if (moving && !g.gather) {
      g.mX.set(moving.x);
      g.mY.set(moving.y);
      w.resume[g.id] = undefined;
    }
  }
  updateMarches(mo.marches, grounds, w.members, mo.rules, dt, tick);
  readSections(mo);
  w.fromX.set(x);
  w.fromY.set(y);
  mo.inRank.fill(0);
  for (let i = 0; i < N; i++) {
    w.wantX[i] = w.wantY[i] = 0;
    if (!mo.alive[i]) continue;
    const gr = grounds(mo.layer[i]);
    if (mo.marchOf[i] >= 0) marchStep(mo, gr, i);
    else if (state[i] === MOVE_WALK) walkStep(mo, gr, i);
    else if (state[i] === MOVE_IDLE && (vx[i] || vy[i])) drive(mo, gr, i, 0, 0);
  }
  for (let i = 0; i < N; i++) w.firm[i] = state[i] === MOVE_HOME ? 2 : mo.inRank[i];
  w.buckets.build(N, x, y, mo.alive);
  separate(mo, dt);
  for (let i = 0; i < N; i++) {
    if (!mo.alive[i]) continue;
    const gr = grounds(mo.layer[i]);
    if (w.pushX[i] || w.pushY[i]) {
      // Not with its body into an obstacle: friends push a unit aside only where there is room for it
      const pl = dmath.hypot(w.pushX[i], w.pushY[i]), k = 1 + mo.radius[i] / pl;
      if (!gr.blocked(gr.cellAt(x[i] + w.pushX[i] * k, y[i] + w.pushY[i] * k)) || gr.blocked(gr.cellAt(x[i], y[i]))) {
        tryMove(mo, gr, i, x[i] + w.pushX[i], y[i] + w.pushY[i]);
      } else w.easeX[i] = w.easeY[i] = w.filePush[i] = 0;
    }
    // Nobody moves further in a step than its full speed takes it, pushes included: what is beyond that is left for
    // the next steps. The step is cut short along its line, which stays clear: both ends were
    const dx = x[i] - w.fromX[i], dy = y[i] - w.fromY[i], d = dmath.hypot(dx, dy);
    if (d > 0) {
      const top = fullSpeed(mo, gr, i) * gr.headingScale(dx, dy) * dt;
      if (d > top && state[i] !== MOVE_HOME) {
        const k = top / d, nx = Math.fround(w.fromX[i] + dx * k), ny = Math.fround(w.fromY[i] + dy * k);
        // Where the unit cannot stand at that point (the step slid round a corner), it stays where it stood
        const ok = canMoveFrom(mo, gr, i, w.fromX[i], w.fromY[i], nx, ny);
        x[i] = ok ? nx : w.fromX[i];
        y[i] = ok ? ny : w.fromY[i];
        if (vx[i] * dx + vy[i] * dy > 0) {
          const v = dmath.hypot(vx[i], vy[i]), vt = top / dt;
          if (v > vt) {
            vx[i] *= vt / v;
            vy[i] *= vt / v;
          }
        }
      }
    }
    // A push or a clipped step can leave a member outside its place again.
    const g = mo.marches[mo.marchOf[i]];
    if (g?.gather && !w.waited[g.id] && mo.groups[w.owner[g.id]].together && mo.inRank[i]) {
      const j = g.rowStart[mo.row[i]] + mo.col[i];
      if (dmath.hypot(x[i] - g.mX[j], y[i] - g.mY[j]) > mo.radius[i]) w.waited[g.id] = 1;
    }
    if (state[i] === MOVE_IDLE) {
      mo.spotX[i] = x[i];
      mo.spotY[i] = y[i];
    }
  }
  // A column that gathered sets off once nobody is still coming to its place
  for (const g of mo.marches) {
    if (g.alive && g.gather && !w.waited[g.id]) {
      g.gather = false;
      if (w.local[g.id]) {
        g.arrived = true;
        for (const i of mo.groups[w.owner[g.id]].units) if (mo.marchOf[i] === g.id) {
          walk(mo, i);
          w.walkTop[i] = g.speed;
        }
      }
      w.local[g.id] = undefined;
    }
    w.waited[g.id] = 0;
  }
}

/**
 * The demo army, advanced in fixed steps. The package moves the units (`createMotion`, `orderMove`, `stepMotion`: the
 * column march, each unit's walk and how units overlap); this file only declares the army's units to it, gives the
 * orders, and fits the goal formation to the map.
 * No DOM here; `main.ts` draws it.
 */
import {
  addUnit, bodyClear, cornerFree, createMotion, DIR_HERE, DIR_NONE, DIRX, DIRY, fitFormation, FlowFields, formationShape, GridGround, lineFormation, lineReach,
  marchRules, motionRules, MOVE_HOME, MOVE_IDLE, MOVE_MARCH, MOVE_WALK, nearestCell, orderMove, rerouteGroup, stepMotion, walkToSpots,
  type FlowField, type FormationShape, type March, type MarchRules, type Motion, type MotionRules, type MoveGroup,
} from '@pocketrts/grid';
import { ARMY, type Army, type UnitClass } from './armies.js';
import { CELL, map as demoMap, paintMap, presetStart, type GridMap, type MapPreset } from './map.js';

/** Seconds per step. Speeds are world units per second, as the package wants them. */
export const DT = 1 / 30;
/** Speed in mud, as a fraction of the unit's speed. */
const MUD_SPEED = 0.45;
/** The package's default march and motion rules, scaled to this map's cells. */
export const RULES: MarchRules = marchRules(CELL / 32);
const MOVES: MotionRules = motionRules(CELL / 32);
/** What a unit is doing (the package's `MOVE_…` states): nothing, marching in the column, walking to its spot on its own, or standing on its spot. */
export const IDLE = MOVE_IDLE, MARCH = MOVE_MARCH, ARRIVE = MOVE_WALK, HOME = MOVE_HOME;

/** One army on one map, advanced in fixed steps: what `createSim` returns. */
export type Sim = ReturnType<typeof createSim>;

/**
 * A simulation of `army` on `map` (whose cells are `CELL` world units). Each call makes an independent one; the grid
 * demo runs one of its army on its own map (`sim`), the scenario lab one per scenario run. Call `loadMap` before
 * anything else: it lays the map out and declares the army's units.
 */
export function createSim(map: GridMap, army: Army, march: MarchRules = RULES, together = true) {
  const { w: W, h: H, block, cost, flat, mud, cellAt, center } = map;

  const rules = { canStep: () => true, canStepDiag: (a: number, b: number) => cornerFree(block, W, a, b) };
  const open = (c: number): boolean => !block[c];
  const stuck = (_a: number, b: number): boolean => block[b] !== 0;

  // ---- Units ----
  let ff: FlowFields;
  let tick = 0;
  const N = army.counts.reduce((a, b) => a + b, 0);
  /** Each unit's position and velocity: the package reads and writes them. */
  const ux = new Float32Array(N), uy = new Float32Array(N), uvx = new Float32Array(N), uvy = new Float32Array(N);
  const ucls = new Uint8Array(N);
  const units: UnitClass[] = army.classes.flatMap((c, k) => Array.from({ length: army.counts[k] }, () => c));
  units.forEach((c, i) => (ucls[i] = army.classes.indexOf(c)));
  /** Every unit: the army is always ordered as a whole. */
  const ALL = Int32Array.from(units, (_, i) => i);
  /** The map as the package sees it, the units and their motion, and the army's group once it has an order. */
  let ground: GridGround;
  let mo: Motion;
  let group: MoveGroup | null = null;

  // ---- The current order (the army's group holds its goal and field) ----
  /** The order as given: the point, and the facing (zero: the direction of travel). */
  let orderX = 0, orderY = 0, faceX = 0, faceY = 0;
  /** The formation the army forms, marches in and stands in at the goal. */
  let shape: FormationShape = 'line';
  let spotsDirty = false;

  /** Flow fields search this many cells per step: more than the whole map, so a field is ready the step it is asked for. */
  const BUDGET = Math.max(22000, W * H * 5);

  /** Whether a column is on its way: alive, and not arrived unless it is winding up. */
  const live = (g: March): boolean => g.alive && (!g.arrived || g.tail);
  /** The army travels together unless the scenario explicitly models separate bodies. */
  const columns = (): March[] => (group ? group.columns.filter(live) : []);
  /** Whether the army is marching right now, as one column or several. */
  const marching = (): boolean => columns().length > 0;

  /** New flow-field cache and ground, and the army declared to the package afresh, standing where it stands. */
  function newMotion(): void {
    // A new army starts a new simulation. Periodic motion updates must not depend on a previous run's length.
    tick = 0;
    // Layer 0 is the ground the army walks; layer 1 is the same map at one cost everywhere, for measuring ways
    ff = new FlowFields(W, H, [{ cost, ...rules }, { cost: flat, ...rules }], { budget: BUDGET });
    ground = new GridGround({ w: W, h: H, cellSize: CELL, block, fields: ff, speed: (c: number) => (mud[c] ? MUD_SPEED : 1) });
    ground.tick = tick;
    mo = createMotion({ capacity: N, grounds: () => ground, rules: march, moves: MOVES, x: ux, y: uy, vx: uvx, vy: uvy });
    for (let i = 0; i < N; i++) addUnit(mo, { ...units[i], x: ux[i], y: uy[i] });
    group = null;
    spotsDirty = false;
  }

  /** The goal cell of the current order, or -1. */
  const goal = (): number => (group ? group.destCell : -1);
  /** Whether the current order's field is searched to the end for the map as it is now. */
  const settled = (): boolean => !!group?.field && !group.field.pending && group.field.version === ff.version;

  /**
   * The spots of a formation about (x, y), facing (fx, fy), moved as little as it takes to keep even the widest rank
   * inside the outer wall, with room for each member's body. A spot that still falls in a wall (the formation is too
   * large for the open ground there) moves to the nearest open cell.
   */
  function stand(x: number, y: number, fx: number, fy: number): [Float32Array, Float32Array] {
    const formation = lineFormation(units, x, y, fx, fy, null, formationShape(shape, army.scale));
    const fitAxis = (positions: Float32Array, size: number): Float32Array => {
      let lo = -Infinity, hi = Infinity;
      for (let i = 0; i < N; i++) {
        lo = Math.max(lo, CELL + units[i].radius - positions[i]);
        hi = Math.min(hi, (size - 1) * CELL - units[i].radius - positions[i]);
      }
      const shift = Math.max(lo, Math.min(hi, 0));
      return positions.map(p => p + shift);
    };
    const sx = fitAxis(formation.sx, W), sy = fitAxis(formation.sy, H);
    for (let i = 0; i < N; i++) {
      if (block[cellAt(sx[i], sy[i])]) [sx[i], sy[i]] = center(nearestCell(W, H, cellAt(sx[i], sy[i]), 12, open));
    }
    return [sx, sy];
  }

  /** Where the army was placed by the last `loadMap`. */
  let standX = 0, standY = 0;

  /** Start over on a preset map, with the army standing in formation at its starting place, facing east, and no order. */
  function loadMap(preset: MapPreset): void {
    paintMap(map, preset);
    const [x, y] = presetStart(preset);
    standX = x * CELL;
    standY = y * CELL;
    standAtStart();
  }

  /**
   * Put every unit on its spot in the formation at the place `loadMap` chose, at rest and with no order. Units that
   * would stand on the same open cell (their spots were in a wall) move apart in the first steps.
   */
  function standAtStart(): void {
    const [sx, sy] = stand(standX, standY, 1, 0);
    ux.set(sx);
    uy.set(sy);
    uvx.fill(0);
    uvy.fill(0);
    newMotion();
  }

  /**
   * Call after a batch of `setCell` edits: recomputes the map; once the refreshed field is in, the spots follow and a
   * column on the march takes the new route.
   */
  function mapChanged(): void {
    map.refresh();
    ff.invalidate();
    if (goal() < 0) return;
    if (block[goal()]) order(orderX, orderY, faceX, faceY);
    spotsDirty = true;
  }

  /**
   * Order every unit to (x, y), ranks facing (fx, fy) (zero: the direction of travel). The package sets the army
   * marching, or turns its column onto the new route; the spots of the goal formation are then fitted to the map.
   */
  function order(x: number, y: number, fx: number, fy: number): void {
    ground.tick = tick;
    // Before the first order the spots are the starting formation, even when a game
    // has scattered its units inside that same footprint.
    const scattered = !group && ALL.some(i => Math.hypot(ux[i] - mo.spotX[i], uy[i] - mo.spotY[i]) > units[i].radius);
    const assembly = !together ? undefined : scattered ? 'gather' : 'formed';
    const G = orderMove(mo, ALL, { x, y, fx, fy, assembly, shape: formationShape(shape, army.scale) });
    if (!G) return;
    group = G;
    orderX = x;
    orderY = y;
    faceX = fx;
    faceY = fy;
    fitSpots();
  }

  /**
   * Change the army's formation. An army with an order forms up afresh in the new formation and carries the order out in
   * it; one still standing where it was placed takes up the new formation there.
   */
  function setFormation(s: FormationShape): void {
    if (s === shape) return;
    shape = s;
    if (goal() < 0) standAtStart();
    else order(orderX, orderY, faceX, faceY);
  }

  /** Per cell: whether a spot there is on the goal's side of the walls (0 = not asked yet, 1 = yes, 2 = no). */
  const nearGoal = new Uint8Array(W * H);

  /** While spots are fitted: the directions of the shortest way to the goal from every cell. */
  let ways: Uint8Array = new Uint8Array(0);

  /**
   * Whether cell c is open and in plain sight of the goal, or the shortest way from it to the goal is hardly longer
   * than the straight line.
   */
  function reachable(c: number): boolean {
    if (block[c]) return false;
    if (!nearGoal[c]) {
      const half = CELL / 2, goalCell = goal();
      let ok = c === goalCell || lineReach((goalCell % W) * CELL + half, ((goalCell / W) | 0) * CELL + half,
        (c % W) * CELL + half, ((c / W) | 0) * CELL + half, CELL, W, stuck) === 1;
      if (!ok) {
        const dx = Math.abs((c % W) - (goalCell % W)), dy = Math.abs(((c / W) | 0) - ((goalCell / W) | 0));
        const dirs = ways;
        let left = (Math.max(dx, dy) + 0.4142 * Math.min(dx, dy)) * 1.15 + 2;
        for (let k = c; left >= 0 && dirs[k] !== DIR_HERE;) {
          const d = dirs[k];
          if (d === DIR_NONE) {
            left = -1;
            break;
          }
          k += DIRX[d] + DIRY[d] * W;
          left -= d & 1 ? Math.SQRT2 : 1;
        }
        ok = left >= 0;
      }
      nearGoal[c] = ok ? 1 : 2;
    }
    return nearGoal[c] === 1;
  }

  /** Whether a spot at (x, y) is on the map and on the goal's side of the walls. */
  const fits = (x: number, y: number): boolean =>
    x >= 0 && y >= 0 && x < W * CELL && y < H * CELL && reachable(cellAt(x, y));

  /** Per cell while spots are fitted: the length of the shortest way to the goal (-1 = not asked yet). */
  const wayLength = new Float32Array(W * H);

  /** How far (x, y) is from the goal by the shortest way: a moved spot takes a place near the goal by this, not one just behind a wall. */
  function walk(x: number, y: number): number {
    if (!(x >= 0 && y >= 0 && x < W * CELL && y < H * CELL)) return Infinity;
    const c = cellAt(x, y);
    if (wayLength[c] < 0) {
      let length = 0, k = c;
      // (followed to the goal, or to a cell whose length is known)
      for (let n = 0; ways[k] !== DIR_HERE && wayLength[k] < 0; n++) {
        const d = ways[k];
        if (d === DIR_NONE || n > W * H) {
          length = Infinity;
          break;
        }
        k += DIRX[d] + DIRY[d] * W;
        length += (d & 1 ? Math.SQRT2 : 1) * CELL;
      }
      wayLength[c] = length + (k !== c && wayLength[k] >= 0 ? wayLength[k] : 0);
    }
    return wayLength[c];
  }

  /**
   * Set every unit's spot from the goal formation, which stands exactly where it was ordered, about the goal and
   * facing as ordered: nothing moves it as a whole. A unit whose body is clear on its spot stands there. Only a unit
   * whose spot is in or behind a wall, or right beside one so that its body would reach into it, steps aside on its
   * own, to the nearest free place of the formation's own grid (the package's `fitFormation`). Where more than a
   * quarter of the spots cannot be kept (an army ordered into a place too small for it), the formation is given up
   * and the army gathers about the goal instead, as near it as the ground lets everybody stand by the way there,
   * the rank classes front to back along the facing and each unit class a block.
   */
  function fitSpots(): void {
    nearGoal.fill(0);
    // The shortest ways are those of a field over the flat layer, searched at once for the map as it is now and
    // dropped from the cache again: kept there, it would be refreshed after every edit although nothing reads it twice
    const goalCell = goal(), key = W * H + goalCell;
    const way = ff.get(key, 1, tick, () => Int32Array.of(goalCell));
    ff.finish(way);
    ways = way.dirs;
    ff.fields.delete(key);
    wayLength.fill(-1);
    const g = group!;
    const place = (gap: number) => fitFormation({ sx: g.rawX, sy: g.rawY }, units, g.destX, g.destY, g.fx, g.fy, fits,
      { gap, walk, ring: Math.max(g.width, g.depth), body: (x, y, r) => bodyClear(ground, x, y, r) });
    let fit = place(formationShape(shape, army.scale).gap);
    // A loose army may fill two adjacent corridors separated by a long wall.
    // Spend its extra spacing only if everyone can then stand on the goal side.
    if (shape === 'loose' && fit.sx.some((x, i) => !fits(x, fit.sy[i]))) {
      const close = place(formationShape('line', army.scale).gap);
      if (!close.left && close.sx.every((x, i) => fits(x, close.sy[i]))) fit = close;
    }
    for (let i = 0; i < N; i++) {
      // No place within reach (the goal is walled in with part of the army): its spot is where it stands now
      const none = Number.isNaN(fit.sx[i]);
      mo.spotX[i] = none ? ux[i] : fit.sx[i];
      mo.spotY[i] = none ? uy[i] : fit.sy[i];
    }
  }

  /** Advance one fixed step. */
  function step(): void {
    tick++;
    ground.tick = tick;
    ff.maintain(tick);
    // The spots follow an edit once the refreshed field is in, so painting a long wall fits them once, not at every cell
    if (spotsDirty && settled()) {
      spotsDirty = false;
      if (group?.stranded) {
        // The march ended because the way was closed: now that the map has changed the army is ordered to its goal
        // again, to march as a column if there is a way. If there is none the new march ends in this step, before
        // anybody moves
        order(orderX, orderY, faceX, faceY);
      } else if (group) {
        // The column takes the new route at once, as one body: left to find out at the obstacle that its route is
        // closed, part of it would already have gone another way
        rerouteGroup(mo, group);
        fitSpots();
        walkToSpots(mo, ALL);
      }
    }
    stepMotion(mo, DT, tick);
  }

  return {
    map, army, N, ux, uy, ucls,
    get spotX() { return mo.spotX; },
    get spotY() { return mo.spotY; },
    get tick() { return tick; },
    /** The army's column, the one of most units where it marches as several (`columns`). */
    get march(): March | null { return group?.march ?? null; },
    columns,
    /** The goal cell of the current order (-1: none), its flow field, and whether the army has an order. */
    get goalCell() { return goal(); },
    get field(): FlowField | null { return group?.field ?? null; },
    get planned() { return group !== null; },
    marching, loadMap, mapChanged, order, setFormation, step,
    /**
     * Working state, read-only, for measuring the march (the scenario lab): each unit's class, the package's motion
     * (per unit its state `IDLE`, `MARCH`, `ARRIVE` or `HOME`, march index, rank, place, lateral offset and last
     * answer of `steerMember`; the marches list), the ground, the current order's pace and formation.
     */
    inside: {
      units,
      get motion() { return mo; },
      get ground() { return ground; },
      get pace() { return group?.pace ?? Infinity; },
      get shape() { return shape; },
      /** The facing of the current order's formation, a unit vector; null without an order. */
      get facing(): readonly [number, number] | null { return group ? [group.fx, group.fy] : null; },
    },
  };
}

/** The grid demo's army on its map. */
export const sim = createSim(demoMap, ARMY);

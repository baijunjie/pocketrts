/**
 * The lab's scenarios, in nine groups (`Scenario.step`, see the lab's README): per scenario a map, an army and a
 * script of orders. The lab owns the column fixtures and also replays orders from the live grid demo. Coordinates are in cells
 * (`CELL` world units each). No DOM here.
 */
import type { FormationShape } from '@pocketrts/grid';
import { GATE_ROWS, H, presetOf, presetStart, W, type GridMap } from '@pocketrts/grid-demo/map';
import { DEMO_MAPS, SPAWN } from './demo-maps.js';
import { bendRoute, boulders, carve, crossWall, forest, solid, wallLine, type Point } from './maps.js';

export interface ScenarioOrder {
  /** Seconds after the start the order is given. */
  at: number;
  /** The goal; with `rel`, an offset from the army's centre when the order is given. */
  to: Point;
  rel?: boolean;
  /** The facing at the goal; none: the direction of travel. */
  face?: Point;
  /** Change to this formation with the order. */
  formation?: FormationShape;
}

/** An opening (gate, bridge, street) whose throughput and use are measured: the cells x0..x1, y0..y1, and its width across the way through, in cells. */
export interface Opening {
  name: string;
  rect: readonly [number, number, number, number];
  width: number;
}

/** Something the game does to the army's speed during the march. */
export interface ScenarioEvent {
  /** Seconds after the start. */
  at: number;
  /** The whole map's speed factor from now on (weather; 1 restores it). */
  weather?: number;
  /** The speed factor of every unit of this class from now on (1 restores it). */
  slow?: { unit: string; factor: number };
}

export interface Scenario {
  id: string;
  name: string;
  /** The group it belongs to (1 to 9, see the lab's README), which sets the test file that checks it. */
  step: number;
  /** What it shows, in a sentence. */
  about: string;
  /**
   * The family it is listed under on the page, with the other scenarios of the same family: one entry, under the group
   * of its first scenario, and a second choice between their `variant`s. None: an entry of its own, under `name`.
   */
  family?: string;
  /** How it differs from the rest of its family, on the page's second choice. */
  variant?: string;
  w: number;
  h: number;
  paint(m: GridMap): void;
  /** Where the army stands in formation, facing east, before the first order. */
  start: Point;
  /** The share of the grid demo's 549-unit army it fields (each class scaled, at least one of each); default 1. */
  army?: number;
  /** Optional marching width limit, in cells. Without it the ranks use their formation's full width. */
  frontage?: number;
  /** The formation it starts in; default line. */
  formation?: FormationShape;
  orders: readonly ScenarioOrder[];
  /** Speed changes from the game, in order of time. */
  events?: readonly ScenarioEvent[];
  openings?: readonly Opening[];
  /** Instead of standing in formation, the units stand scattered over these cells (x0, y0, x1, y1), placed by this seed. */
  scatter?: { rect: readonly [number, number, number, number]; seed: number };
  /**
   * Units that stand elsewhere than in the formation at `start`, body by body: of each unit class a body names (every
   * class where it names none) its `share` (default: an equal share with the other bodies naming the class; the
   * shares of a class may add up to less than 1, the rest stays in the formation) stands scattered over the body's
   * cells, one unit to a cell, placed by its seed.
   */
  bodies?: readonly Body[];
}

/** A body of units of a scenario (see `Scenario.bodies`). */
export interface Body {
  rect: readonly [number, number, number, number];
  seed: number;
  units?: readonly string[];
  share?: number;
}

/** An opening in a wall running north to south, at columns x0..x1 and rows y0..y1. */
const gap = (name: string, x0: number, x1: number, y0: number, y1: number): Opening => ({ name, rect: [x0, y0, x1, y1], width: y1 - y0 + 1 });

/** A lab preset (72 × 44 cells). */
function demo(id: keyof typeof DEMO_MAPS): Pick<Scenario, 'w' | 'h' | 'paint' | 'start'> {
  const p = DEMO_MAPS[id];
  return {
    w: 72, h: 44, paint: m => p.paint(m),
    start: p.start ?? [(SPAWN[0] + SPAWN[2] + 1) / 2, (SPAWN[1] + SPAWN[3] + 1) / 2],
  };
}

const go = (to: Point, at = 0, extra: Partial<ScenarioOrder> = {}): ScenarioOrder => ({ at, to, ...extra });

// ---- Group 1: bends, narrow crossings, arrival ----
const BEND_START: Point = [16, 60];
function bendOpen(deg: number): Scenario {
  const route = bendRoute(BEND_START, 45, 40, deg);
  const c = route[1];
  // A thin wall from the corner along the bisector of the turn, on its inside, out to the map's edge: the route bends
  // round its end
  const t = ((180 + deg) / 2) * (Math.PI / 180);
  return {
    id: `bend-open-${deg}`, name: `Bend ${deg}° in the open`, step: 1, family: 'Bend', variant: `${deg}° in the open`,
    about: `The full army round a ${deg}° bend about the end of a thin wall, with open ground everywhere else.`,
    w: 120, h: 90, start: BEND_START,
    paint: m => wallLine(m, [c, [c[0] + Math.cos(t) * 200, c[1] - Math.sin(t) * 200]], 2),
    orders: [go(route[2])],
  };
}
function bendCorridor(deg: number): Scenario {
  // After a turn of more than a right angle the second leg runs back beside the first: it is longer, so that its end
  // stays clear of the first leg
  const b = deg > 90 ? 60 : 40;
  const route = bendRoute(BEND_START, 45, b, deg);
  return {
    id: `bend-corridor-${deg}`, name: `Bend ${deg}° in a wide corridor`, step: 1, family: 'Bend', variant: `${deg}° in a wide corridor`,
    about: `The full army round a ${deg}° bend of a corridor 32 cells wide (the line is 21 cells wide), legs of 45 and ${b} cells.`,
    w: 120, h: 90, start: BEND_START,
    paint: m => {
      solid(m);
      const end = route[2], dx = end[0] - route[1][0], dy = end[1] - route[1][1], l = Math.hypot(dx, dy);
      carve(m, [[4, BEND_START[1]], route[1], [end[0] + (dx / l) * 12, end[1] + (dy / l) * 12]], 32);
    },
    orders: [go(route[2])],
  };
}
function bridge(width: number, length: number, beyond = 32): Scenario {
  const kind = length > 8 ? 'long' : 'short', far = beyond > 32, variant = `${width} wide, ${far ? 'goal far beyond' : kind}`;
  const x0 = 48, x1 = x0 + length - 1, y0 = 28 - Math.floor((width - 1) / 2), y1 = y0 + width - 1;
  return {
    id: `bridge-${width}-${far ? 'far' : kind}`, name: `Bridge ${variant}`, step: 1, family: 'Bridge', variant,
    about: `The full army over a bridge ${width} cell${width > 1 ? 's' : ''} wide and ${length} long across an impassable river${far ? `, to a goal ${beyond} cells beyond it: it re-forms into a marching column behind the bridge` : ''}.`,
    w: x1 + beyond + 18, h: 56, start: [16, 28],
    paint: m => crossWall(m, x0, x1, [[y0, y1]]),
    orders: [go([x1 + beyond, 28])],
    openings: [gap('bridge', x0, x1, y0, y1)],
  };
}
function arrival(shape: FormationShape): Scenario {
  return {
    id: `arrive-${shape}`, name: `Arrival in ${shape}`, step: 1, family: 'Arrival in formation', variant: shape,
    about: `The full army marches 54 cells over open ground and forms up in the ${shape} formation it marched in.`,
    w: 100, h: 56, start: [16, 28], formation: shape,
    paint: () => {},
    orders: [go([70, 28], 0, { face: [1, 0] })],
  };
}

// ---- Group 2: turning back ----
function turnOpen(deg: number): Scenario {
  const t = (deg * Math.PI) / 180;
  return {
    id: `turn-${deg}`, name: `${deg > 110 ? 'Turn back' : 'Turn'} ${deg}° in the open`, step: 2, family: 'Turn', variant: `${deg}° in the open`,
    about: `The army marches east; after 25 s it is ordered 32 cells away at ${deg}° to the left of its heading.`,
    w: 150, h: 80, start: [36, 44],
    paint: () => {},
    orders: [go([140, 44]), go([Math.cos(t) * 32, -Math.sin(t) * 32], 25, { rel: true })],
  };
}

// ---- Group 6: openings close together ----
/** A wall 2 cells thick across the map with gates at the given rows, the army ordered straight through it. */
function closeGates(id: string, name: string, variant: string, rows: readonly (readonly [number, number])[], about: string): Scenario {
  return {
    id, name, step: 6, family: 'Gates side by side', variant, about: `A wall across the map with ${about}`,
    w: 100, h: 56, start: [16, 28], paint: m => crossWall(m, 50, 51, rows),
    orders: [go([82, 28], 0, { face: [1, 0] })],
    openings: rows.map(([y0, y1]) => gap(`gate ${y0}`, 50, 51, y0, y1)),
  };
}

// ---- Groups 6 and 7: towns ----
/** A town wall at columns x..x+1 with gates 4 cells wide at the given rows, and houses `depth` cells deep behind it between the streets from the gates. */
function town(m: GridMap, x: number, rows: readonly number[], depth: number): void {
  crossWall(m, x, x + 1, rows.map(r => [r, r + 3] as const));
  // Each street runs east from its gate, 10 cells wide (the gate and 3 cells either side); houses fill the rest
  for (let y = 1; y < m.h - 1; y++) if (!rows.some(r => y >= r - 3 && y <= r + 6)) m.rect(x + 6, y, x + 6 + depth, y, 'wall');
}

/**
 * Every terrain of the other groups on one route (the grand tour, group 7): three lanes one below the other, walked
 * east, west and east again, the walls between them ending short of the map's edge so that the route turns back
 * round each end.
 * With `north` the thin wall of the first lane comes down from the north instead: the route then runs along the
 * forests' southern edge and reaches the boulder field with the column in another state.
 */
function grandTour(north = false): Scenario {
  // Lane 1 rows 1..57, lane 2 rows 60..103, lane 3 rows 106..148
  const A = 58, B = 104;
  const gates = [[77, 78], [81, 82], [85, 86]] as const, streets = [110, 125, 140] as const;
  return {
    id: north ? 'grand-tour-north' : 'grand-tour', name: north ? 'Grand tour, along the forests\' edge' : 'Grand tour: every terrain on one route', step: 7,
    family: 'Grand tour', variant: north ? 'Along the forests\' edge' : 'Every terrain on one route',
    about: (north ? 'The grand tour with its first wall coming down from the north: the route keeps south, along the edge of the forests, and the column comes to the boulder field in another state (a place far out on a way round a rock used to walk on along the route there, and the front rank stood for 3.4 s). ' : '')
      + 'One order through every terrain: east round the end of a thin wall in the open, through sparse and dense forest and back round a wall end (a U-turn); west over a bridge 2 cells wide, through three gates close together, a boulder field and a gate 3 cells wide, and back round a second wall end; east through a town with three gates and streets, and through a door 4 cells wide into a room, where the army forms up.',
    w: 190, h: 150, start: [16, north ? 30 : 40],
    paint: m => {
      m.rect(1, A, 160, A + 1, 'wall');
      m.rect(30, B, 188, B + 1, 'wall');
      // Lane 1: a thin wall whose end the route bends round (from the south: the route then crosses the forests slantwise)
      if (north) m.rect(44, 1, 45, 36, 'wall');
      else m.rect(44, 22, 45, A - 1, 'wall');
      forest(m, 60, 2, 90, 56, 0.04, 41);
      forest(m, 100, 2, 132, 56, 0.12, 42);
      // Lane 2: a river with one narrow bridge, three gates close together, boulders, a narrow gate
      crossWall(m, 138, 141, [[80, 81]], A + 2, B - 1);
      crossWall(m, 108, 109, gates, A + 2, B - 1);
      boulders(m, 62, 64, 94, 100, 22, 2, 43);
      crossWall(m, 44, 45, [[80, 82]], A + 2, B - 1);
      // Lane 3: a town (three gates 4 cells wide, 11 cells of wall between them, houses between the streets behind
      // them), then a room with its door on the middle street's line
      crossWall(m, 60, 61, streets.map(r => [r, r + 3] as const), B + 2, 148);
      for (let y = B + 2; y <= 148; y++) if (!streets.some(r => y >= r - 3 && y <= r + 6)) m.rect(66, y, 84, y, 'wall');
      m.rect(130, 111, 176, 111, 'wall'); m.rect(130, 143, 176, 143, 'wall'); m.rect(176, 111, 176, 143, 'wall');
      crossWall(m, 130, 130, [[125, 128]], 111, 143);
    },
    orders: [go([153, 127], 0, { face: [1, 0] })],
    openings: [gap('bridge', 138, 141, 80, 81), ...gates.map(([y0, y1]) => gap(`gate ${y0}`, 108, 109, y0, y1)), gap('narrow gate', 44, 45, 80, 82),
      ...streets.map(r => gap(`town gate ${r}`, 60, 61, r, r + 3)), gap('door', 130, 130, 125, 128)],
  };
}

/** bend-open-90 with mud over the outside half of the bend: the ranks' outer ends cross it, their inner ends do not. */
function mudBend(): Scenario {
  const b = bendOpen(90), c = bendRoute(BEND_START, 45, 40, 90)[1];
  return {
    ...b, id: 'mud-bend', name: 'Mud over part of a bend', step: 8, family: 'Mud', variant: 'Over part of a bend',
    about: 'The 90° bend round the end of a wall, with a patch of mud (speed 0.45) over the outer half of the bend.',
    paint: m => {
      b.paint(m);
      m.rect(c[0] - 2, c[1] + 2, c[0] + 12, c[1] + 9, 'mud');
    },
  };
}

const MEET = 'What the column cannot keep clear of';

/** bend-open-90 with the goal 14 cells behind the wall end: within two column widths of the goal the probe stops keeping clear. */
function meetGoal(): Scenario {
  const route = bendRoute(BEND_START, 45, 14, 90), c = route[1];
  const t = (270 / 2) * (Math.PI / 180);
  return {
    id: 'meet-goal', name: 'A wall end just before the goal', step: 9, family: MEET, variant: 'A wall end just before the goal',
    about: 'The full army round the end of a thin wall to a goal 14 cells behind it: that near the goal the route goes straight for it, close round the wall end.',
    w: 120, h: 90, start: BEND_START,
    paint: m => wallLine(m, [c, [c[0] + Math.cos(t) * 200, c[1] - Math.sin(t) * 200]], 2),
    orders: [go(route[2])],
  };
}

// These fixtures exercise folding into a column, including the transitions to and from the goal formation.
const columns: readonly Scenario[] = [
  bendOpen(45), bendOpen(90), bendOpen(135),
  bendCorridor(45), bendCorridor(90), bendCorridor(135),
  { ...demo('corridor'), id: 'demo-corridor', name: 'Winding corridor (lab preset)', step: 1,
    about: 'Four hairpin bends in a row on the lab’s fixed corridor map.',
    orders: [go([66, 38])] },
  bridge(1, 4), bridge(1, 20), bridge(2, 4), bridge(4, 20), bridge(1, 4, 110),
  { id: 'bridge-1-short-quarter', name: 'Bridge 1 wide, short, quarter army', step: 1, family: 'Bridge', variant: '1 wide, short, quarter army',
    about: 'A quarter of the army (138 units) over a bridge one cell wide.',
    w: 102, h: 56, start: [16, 28], army: 0.25, paint: m => crossWall(m, 48, 51, [[28, 28]]),
    orders: [go([84, 28])], openings: [gap('bridge', 48, 51, 28, 28)] },
  { id: 'gate-narrow', name: 'Narrow gate', step: 1,
    about: 'The full army through a gate 3 cells wide in a wall across the map.',
    w: 100, h: 56, start: [16, 28], paint: m => crossWall(m, 50, 51, [[27, 29]]),
    orders: [go([82, 28])], openings: [gap('gate', 50, 51, 27, 29)] },
  { id: 'pass-narrowing', name: 'Gradually narrowing pass', step: 1,
    about: 'Open ground narrows over 30 cells to a pass 4 cells wide and 10 long, then opens again.',
    w: 120, h: 56, start: [16, 28],
    paint: m => {
      for (let x = 40; x < 80; x++) {
        const half = x < 70 ? 26 - ((x - 40) / 30) * 24 : 2;
        for (let y = 1; y < m.h - 1; y++) if (Math.abs(y + 0.5 - 28) > half) m.setCell(x, y, 'wall');
      }
    },
    orders: [go([105, 28])], openings: [gap('pass', 70, 79, 26, 29)] },
  // Where the formation does not fit or the way runs out: a dead end, a small room, a sideways reroute, the same order
  // twice, winding up by the map's edge (no baseline entry: measured on the rebuilt march only)
  { ...demo('open'), id: 'dead-end-1wide', name: 'Dead end one cell wide', step: 1, family: 'Goal where the formation does not fit', variant: 'Dead end one cell wide',
    about: 'The goal at the end of a passage one cell wide into a solid block: the formation does not fit, and the army gathers before the mouth of the passage, as near the goal as the way there lets it.',
    paint: m => { m.rect(36, 1, 70, 42, 'wall'); m.rect(36, 22, 60, 22, 'plain'); },
    orders: [go([58, 22])], openings: [gap('passage', 36, 60, 22, 22)] },
  { ...demo('open'), id: 'room-too-small', name: 'Room too small for the army', step: 1, family: 'Goal where the formation does not fit', variant: 'Room too small',
    about: 'The goal in a 6 × 6 room with a door 2 cells wide: the formation does not fit, and the army gathers about the goal, inside the room and round it by the way through the door.',
    paint: m => {
      m.rect(48, 16, 55, 16, 'wall'); m.rect(48, 23, 55, 23, 'wall'); m.rect(55, 16, 55, 23, 'wall'); m.rect(48, 16, 48, 23, 'wall');
      m.rect(48, 19, 48, 20, 'plain');
    },
    orders: [go([52, 20])], openings: [gap('door', 48, 48, 19, 20)] },
  { ...demo('open'), id: 'reroute-side', name: 'Reroute sideways mid-march', step: 1,
    about: 'Ordered south-east, then after 10 seconds north-east: the column turns onto the new route.',
    orders: [go([62, 30]), go([55, 4], 10)] },
  { ...demo('open'), id: 'same-order-twice', name: 'Open-ground start, same order twice', step: 1,
    about: 'The full army sets off across open ground, given the same order again after 5 and 5.5 seconds.',
    orders: [go([60, 22]), go([60, 22], 5), go([60, 22], 5.5)] },
  { ...demo('open'), id: 'edge-wind-up', name: 'Winding up by the map edge', step: 1,
    about: 'Through a gate one cell wide to a goal near the map\'s east edge: the column winds up with the edge just ahead.',
    paint: m => { m.rect(58, 1, 59, 42, 'wall'); m.rect(58, 22, 59, 22, 'plain'); },
    orders: [go([66, 22])], openings: [gap('gate', 58, 59, 22, 22)] },

  turnOpen(45), turnOpen(90), turnOpen(135), turnOpen(180),
  { id: 'turn-180-standing', name: 'Order behind a standing army', step: 2, family: 'Turn', variant: '180°, army standing',
    about: 'The army stands facing east and is ordered 35 cells behind it.',
    w: 120, h: 60, start: [60, 30], paint: () => {}, orders: [go([-35, 0], 0, { rel: true })] },
  { id: 'turn-180-corridor', name: 'Turn back 180° in a corridor', step: 2, family: 'Turn', variant: '180° in a corridor',
    about: 'The army marches east along a corridor 26 cells wide; after 25 s it is ordered 35 cells back west.',
    w: 150, h: 40, start: [40, 20],
    paint: m => {
      solid(m);
      m.rect(1, 7, 148, 32, 'plain');
    },
    orders: [go([140, 20]), go([-35, 0], 25, { rel: true })] },
  { id: 'u-turn-wall', name: 'U-turn round a thin wall end', step: 2, family: 'U-turn round a thin wall end', variant: 'Full army',
    about: 'The goal is just behind a thin wall: the army marches east along it, round its end and back west.',
    w: 110, h: 70, start: [16, 18], paint: m => m.rect(1, 35, 70, 35, 'wall'),
    orders: [go([22, 52], 0, { face: [-1, 0] })] },
  { id: 'u-turn-wall-quarter', name: 'U-turn round a thin wall end, quarter army', step: 2, family: 'U-turn round a thin wall end', variant: 'Quarter army',
    about: 'A quarter of the army round the end of a thin wall to a goal just behind it.',
    w: 90, h: 50, start: [12, 14], army: 0.25, paint: m => m.rect(1, 25, 50, 25, 'wall'),
    orders: [go([16, 36], 0, { face: [-1, 0] })] },
  // Arriving facing back the way the army came, and reroutes straight back (no baseline entry: measured on the rebuilt
  // march only)
  { id: 'arrive-facing-back', name: 'Arrival facing back', step: 2,
    about: 'The full army marches 54 cells east over open ground to a goal where it is asked to face west, back the way it came.',
    w: 100, h: 56, start: [16, 28], paint: () => {}, orders: [go([70, 28], 0, { face: [-1, 0] })] },
  { ...demo('open'), id: 'reroute-back', name: 'Short reroute straight back', step: 2, family: 'Reroute straight back', variant: 'Short, in the open',
    about: 'Ordered east across open ground, then after 12 seconds back to where it stood.',
    orders: [go([60, 15]), go([11, 15], 12)] },
  { id: 'reroute-back-in-gate', name: 'Reroute straight back in a gate', step: 2, family: 'Reroute straight back', variant: 'Half through a gate',
    about: 'The full army files through a gate 3 cells wide and is ordered back to where it stood while it is half through.',
    w: 100, h: 56, start: [16, 28], paint: m => crossWall(m, 50, 51, [[27, 29]]),
    orders: [go([82, 28]), go([16, 28], 75)], openings: [gap('gate', 50, 51, 27, 29)] },

  { id: 'long-march', name: 'Long march, mixed speeds', step: 3, family: 'Long march, mixed speeds', variant: 'Formed up',
    about: 'The full army (speeds 14 to 68 world units per second) marches 190 cells over open ground.',
    w: 230, h: 50, start: [16, 25], paint: () => {}, orders: [go([206, 25])] },
  { id: 'scattered', name: 'Army scattered across the map', step: 3,
    about: 'The units stand scattered over the western half of the map and are ordered east together: one body, which gathers into a column first.',
    w: 120, h: 70, start: [16, 35], scatter: { rect: [3, 3, 60, 66], seed: 11 },
    paint: m => boulders(m, 64, 6, 80, 62, 8, 1, 5), orders: [go([102, 35])] },
  // Units standing apart or scattered when ordered (no baseline entry)
  { id: 'strung-out', name: 'Strung out by speed, cavalry ahead', step: 3, family: 'Long march, mixed speeds', variant: 'Strung out by speed, cavalry ahead',
    about: 'Before a long march the army stands strung out along the way: the siege engines in the west, the foot ahead of them, the cavalry furthest ahead. One body: the cavalry comes back to meet the slow units, then all march as one column.',
    w: 230, h: 50, start: [16, 25], paint: () => {}, orders: [go([206, 25])],
    bodies: [
      { rect: [5, 16, 14, 34], seed: 31, units: ['Rocket carts', 'Catapults'] },
      { rect: [16, 14, 30, 36], seed: 32, units: ['Crossbowmen', 'Archers'] },
      { rect: [30, 12, 46, 38], seed: 33, units: ['Pikemen', 'Swordsmen'] },
      { rect: [48, 16, 58, 34], seed: 34, units: ['Horse archers'] },
      { rect: [58, 14, 70, 36], seed: 35, units: ['Heavy cavalry'] },
    ] },
  { id: 'split-two', name: 'Army split in two, far apart', step: 3, family: 'Army split apart', variant: 'In two, far apart',
    about: 'Half of every unit class stands in the west, the other half far away in the north, and all are ordered east together: two columns, which form the one formation at the goal.',
    w: 170, h: 100, start: [16, 60], paint: () => {}, orders: [go([140, 55], 0, { face: [1, 0] })],
    bodies: [{ rect: [6, 50, 26, 70], seed: 41 }, { rect: [70, 6, 90, 26], seed: 42 }] },
  { id: 'split-three', name: 'Army split in three by kind', step: 3, family: 'Army split apart', variant: 'In three by kind',
    about: 'The cavalry in the north-west, the foot in the west and the shooters and siege engines in the south, far from each other, ordered east together: three columns, each at its own slowest unit\'s speed, the cavalry first.',
    w: 170, h: 110, start: [16, 55], paint: m => boulders(m, 96, 20, 112, 90, 6, 1, 7), orders: [go([142, 55], 0, { face: [1, 0] })],
    bodies: [
      { rect: [30, 6, 46, 20], seed: 51, units: ['Heavy cavalry', 'Horse archers'] },
      { rect: [6, 44, 24, 64], seed: 52, units: ['Pikemen', 'Swordsmen'] },
      { rect: [44, 86, 62, 102], seed: 53, units: ['Crossbowmen', 'Archers', 'Rocket carts', 'Catapults'] },
    ] },
  { id: 'stragglers', name: 'Stragglers round a main body', step: 3,
    about: 'The army stands in formation, but for a few units of every class strewn about it, some near and some far: those near the body gather with it, the others walk alone or in small columns of their own.',
    w: 170, h: 70, start: [40, 35], paint: () => {}, orders: [go([140, 35], 0, { face: [1, 0] })],
    bodies: [{ rect: [4, 4, 84, 65], seed: 61, share: 0.06 }] },

  { id: 'gate-crowded', name: 'Crowded gate', step: 4, family: 'Army right before a gate', variant: 'Formed up',
    about: 'The army stands right in front of a gate 2 cells wide and is ordered through it.',
    w: 90, h: 56, start: [26, 28], paint: m => crossWall(m, 40, 41, [[27, 28]]),
    orders: [go([72, 28])], openings: [gap('gate', 40, 41, 27, 28)] },
  // A crowd before a gate, a door before the goal, a formation switch in a gate (no baseline entry)
  { id: 'gate-scattered', name: 'Crowd scattered before a gate', step: 4, family: 'Army right before a gate', variant: 'Scattered',
    about: 'The units stand scattered right in front of a gate 2 cells wide, every class anywhere, and are ordered through it: they gather into a column whose places lie on both sides of the gate, each walking to its own at its own speed.',
    w: 100, h: 56, start: [22, 28], scatter: { rect: [8, 8, 38, 48], seed: 71 }, paint: m => crossWall(m, 40, 41, [[27, 28]]),
    orders: [go([80, 28])], openings: [gap('gate', 40, 41, 27, 28)] },
  { id: 'door-before-goal', name: 'Door straight before the goal', step: 4,
    about: 'A door 2 cells wide in a wall across the map, with the goal 6 cells behind it: the army deploys right behind the door as it files through.',
    w: 90, h: 56, start: [16, 28], paint: m => crossWall(m, 50, 51, [[27, 28]]),
    orders: [go([58, 28], 0, { face: [1, 0] })], openings: [gap('door', 50, 51, 27, 28)] },
  { id: 'gate-formation-switch', name: 'Formation switch in a gate', step: 4,
    about: 'The full army files through a gate 3 cells wide and halts halfway through to form a column before continuing.',
    w: 100, h: 56, start: [16, 28], paint: m => crossWall(m, 50, 51, [[27, 29]]),
    orders: [go([82, 28]), go([82, 28], 75, { formation: 'column' })], openings: [gap('gate', 50, 51, 27, 29)] },
  // A formation that does not fit at its goal: rooms (no baseline entry)
  { ...demo('open'), id: 'room-corner', name: 'Room in the map\'s corner, door to the side', step: 4,
    about: 'The goal in a room 12 × 9 cells in the map\'s north-east corner, its door 2 cells wide in the south wall, to the side of the straight way to it: the formation does not fit, so the army gathers about the goal, as near it as the ground lets everybody stand by the way there: the room is filled, the others stand outside the door, each unit class a block.',
    paint: m => { m.rect(58, 1, 58, 10, 'wall'); m.rect(58, 10, 70, 10, 'wall'); m.rect(62, 10, 63, 10, 'plain'); },
    orders: [go([65, 5])], openings: [{ name: 'door', rect: [62, 10, 63, 10], width: 2 }] },
  { id: 'room-door-ahead', name: 'Room entered from ahead', step: 4, family: 'Room entered from ahead', variant: 'Facing ordered',
    about: 'The goal in a room 8 × 8 cells whose only door, 2 cells wide, is in its far wall, ahead of the formation as it faces: the army walks round the room, and as the formation does not fit it gathers about the goal, inside the room and outside the door, each unit class a block. It faces east as ordered, against the way it comes in: the front ranks stand outside the door and the rear ranks pass through them into the room.',
    w: 90, h: 56, start: [16, 28], paint: m => {
      m.rect(52, 23, 61, 23, 'wall'); m.rect(52, 32, 61, 32, 'wall'); m.rect(52, 23, 52, 32, 'wall'); m.rect(61, 23, 61, 32, 'wall');
      m.rect(61, 27, 61, 28, 'plain');
    },
    orders: [go([57, 28], 0, { face: [1, 0] })], openings: [gap('door', 61, 61, 27, 28)] },
  // Units coming back through a gate against the column's stream (no baseline entry)
  { id: 'gate-against', name: 'Against the stream in a gate', step: 4,
    about: 'The goal in a gate 2 cells wide, the formation half before and half behind the wall, with a sixth of the army standing beyond the gate: the units for the spots on the other side go through the gate both ways at once, through each other, and nobody stands waiting for another.',
    w: 100, h: 56, start: [22, 28], paint: m => crossWall(m, 50, 51, [[27, 28]]),
    orders: [go([50.5, 28.5], 0, { face: [1, 0] })], openings: [gap('gate', 50, 51, 27, 28)],
    bodies: [{ rect: [62, 14, 80, 42], seed: 91, share: 0.15 }] },
  { id: 'room-door-ahead-free', name: 'Room entered from ahead, no facing ordered', step: 7, family: 'Room entered from ahead', variant: 'No facing ordered',
    about: 'The same room, ordered without a facing: the gathered army faces the way it comes in through the door, so its front ranks stand furthest in and no rank passes through another.',
    w: 90, h: 56, start: [16, 28], paint: m => {
      m.rect(52, 23, 61, 23, 'wall'); m.rect(52, 32, 61, 32, 'wall'); m.rect(52, 23, 52, 32, 'wall'); m.rect(61, 23, 61, 32, 'wall');
      m.rect(61, 27, 61, 28, 'plain');
    },
    orders: [go([57, 28])], openings: [gap('door', 61, 61, 27, 28)] },

  { id: 'forest-sparse', name: 'Sparse forest', step: 5, family: 'Forest', variant: 'Sparse (4% of the cells)',
    about: 'Single trees on 4% of the cells over 56 cells of the way.',
    w: 130, h: 56, start: [16, 28], paint: m => forest(m, 40, 2, 95, 53, 0.04, 21), orders: [go([115, 28])] },
  { id: 'forest-dense', name: 'Dense forest', step: 5, family: 'Forest', variant: 'Dense (12% of the cells)',
    about: 'Single trees on 12% of the cells over 56 cells of the way.',
    w: 130, h: 56, start: [16, 28], paint: m => forest(m, 40, 2, 95, 53, 0.12, 22), orders: [go([115, 28])] },
  { ...demo('rocks'), id: 'boulders', name: 'Boulder field (grid demo)', step: 5,
    about: 'The grid demo\'s boulder field: rocks up to 5 cells across and mud.',
    orders: [go([60, 22], 0, { face: [1, 0] })] },
  { ...demo('pillars'), id: 'pillars', name: 'Pillars (grid demo)', step: 5,
    about: 'The grid demo\'s pillars: 2 × 2 blocks in open ground, one right on the route.',
    orders: [go([60, 22], 0, { face: [1, 0] })] },

  // Openings with less wall between them than the column is wide are used together, the column's rows in parts, one
  // for each; openings further apart are not
  closeGates('gates-close-3', 'Three gates close together', 'Three, close together', [[23, 24], [27, 28], [31, 32]],
    'three gates 2 cells wide, 2 cells of wall between them (10 cells in all, the column is 7.5 wide): the column parts into three blocks, a third of it through each gate, and is one column again behind the wall.'),
  closeGates('gates-close-2', 'Two gates close together', 'Two, close together', [[24, 26], [29, 31]],
    'two gates 3 cells wide with 2 cells of wall between them: the column parts into two blocks, half of it through each gate.'),
  closeGates('gates-close-single', 'The middle gate alone', 'The middle gate of three alone', [[27, 28]],
    'the middle gate of the three alone, 2 cells wide: what the three gates close together are measured against.'),
  closeGates('gates-apart', 'Two gates further apart', 'Two, further apart', [[23, 24], [30, 31]],
    'two gates 2 cells wide with 5 cells of wall between them, less than the column is wide (7.5 cells): every unit makes for the gate nearer it, but neither gate takes more than its share, so half the column goes through each as a block of its own.'),
  closeGates('gates-far', 'Two gates further apart than the column is wide', 'Two, further apart than the column is wide', [[20, 21], [30, 31]],
    'two gates 2 cells wide with 8 cells of wall between them, more than the column is wide (7.5 cells): the wall bounds the lane, and the column files through the one gate on its route.'),
  { id: 'town-3-gates', name: 'Town with three gates', step: 6,
    about: 'A town wall across the map with three gates 4 cells wide, 19 cells of wall between them (the column is 7.5 cells wide), and houses between the streets behind them: one gate is used.',
    w: 130, h: 70, start: [20, 34], paint: m => town(m, 56, [10, 33, 56], 24),
    orders: [go([115, 35])],
    openings: [gap('north gate', 56, 57, 10, 13), gap('middle gate', 56, 57, 33, 36), gap('south gate', 56, 57, 56, 59)] },
  { ...demo('streets'), id: 'streets', name: 'Parallel streets (grid demo)', step: 6,
    about: 'The grid demo\'s block with four streets onto the same ground, 5 to 8 cells of houses between them: one street is used.',
    orders: [go([58, 22], 0, { face: [1, 0] })],
    openings: [gap('north street', 32, 38, 7, 9), gap('wide street', 28, 42, 18, 21), gap('narrow street', 28, 42, 27, 28), gap('south street', 28, 29, 33, 35)] },
  { id: 'river-2-bridges', name: 'River with two bridges', step: 6,
    about: 'An impassable river 6 cells wide with two bridges 4 cells wide, 31 cells apart: one bridge is used.',
    w: 120, h: 70, start: [20, 35], paint: m => crossWall(m, 55, 60, [[15, 18], [50, 53]]),
    orders: [go([100, 35])], openings: [gap('north bridge', 55, 60, 15, 18), gap('south bridge', 55, 60, 50, 53)] },
  { ...demo('gates'), id: 'demo-gates', name: 'Several gates (limited column)', step: 6,
    about: 'The grid demo\'s wall with eight gates 2 and 3 cells wide, 2 or 3 cells of wall between them: the column goes through the gates within its width side by side.',
    orders: [go([56.5, 22.5], 0, { face: [1, 0] })],
    openings: [[3, 4], [8, 10], [14, 15], [19, 21], [24, 26], [30, 31], [35, 37], [40, 41]].map(([y0, y1]) => gap(`gate ${y0}`, 35, 36, y0, y1)) },

  grandTour(),
  grandTour(true),

  // ---- Speed changes from the game ----
  { id: 'mud-strip', name: 'Strip of mud across the way', step: 8, family: 'Mud', variant: 'Strip across the way',
    about: 'Open ground with a strip of mud 14 cells deep (speed 0.45) across the whole way.',
    w: 200, h: 50, start: [16, 25], paint: m => m.rect(80, 1, 93, 48, 'mud'), orders: [go([176, 25])] },
  mudBend(),
  { id: 'slow-class', name: 'One class slowed and restored', step: 8, family: 'Slowed and restored', variant: 'One class',
    about: 'On the march the catapults (the slowest class, in the rear) are slowed to half speed at 20 s and restored at 50 s.',
    w: 200, h: 50, start: [16, 25], paint: () => {}, orders: [go([150, 25])],
    events: [{ at: 20, slow: { unit: 'Catapults', factor: 0.5 } }, { at: 50, slow: { unit: 'Catapults', factor: 1 } }] },
  { id: 'weather', name: 'Weather slows the whole map', step: 8, family: 'Slowed and restored', variant: 'The whole map (weather)',
    about: 'On the march the whole map slows to half speed at 20 s and is restored at 50 s.',
    w: 200, h: 50, start: [16, 25], paint: () => {}, orders: [go([150, 25])],
    events: [{ at: 20, weather: 0.5 }, { at: 50, weather: 1 }] },

  // What the column cannot keep clear of: the probe keeps the column's half width from what it rounds only where
  // there is open ground to turn to, so here one end of the rows meets the obstacle
  { id: 'meet-pillar', name: 'A pillar at the edge of the way', step: 9, family: MEET, variant: 'A pillar at the edge of the way',
    about: 'The full army straight over open ground past a block 3 × 3 cells whose near face is 2.5 cells from the route (the column is 7.5 wide): too small to turn the route, it stands 1.6 cells into the column\'s way.',
    w: 120, h: 56, start: [16, 28], paint: m => m.rect(58, 23, 60, 25, 'wall'),
    orders: [go([100, 28])] },
  { id: 'meet-stub', name: 'A wall stub in a corridor', step: 9, family: MEET, variant: 'A wall stub in a corridor',
    about: 'The full army along a corridor 10 cells wide with a stub of wall 2 cells long and 3 deep on one side: walls on both sides, so the route keeps to the corridor\'s middle and the rows\' ends meet the stub. The army forms up in a bay 25 cells wide, which its formation fits.',
    w: 120, h: 56, start: [16, 28],
    paint: m => { solid(m); carve(m, [[4, 28], [116, 28]], 10, true); m.rect(5, 16, 30, 40, 'plain'); m.rect(60, 20, 61, 25, 'wall'); },
    orders: [go([100, 28])] },
  meetGoal(),
];

/** Drag east from the reference cell on the public demo map, without a frontage limit. */
function severalGates(shape: FormationShape): Scenario {
  const preset = presetOf('gates'), { cell, facing } = preset.demoGoal;
  return {
    id: `gates-${shape}`, name: `Several gates in ${shape}`, step: 6, family: 'Several gates (grid demo)', variant: shape,
    about: `The grid demo's ${shape} formation, from its starting ranks to the reference point facing east.`,
    w: W, h: H, paint: preset.paint, formation: shape,
    start: presetStart(preset),
    orders: [go(cell, 0, { face: facing })],
    openings: GATE_ROWS.map(([y0, y1]) => gap(`gate ${y0}`, 35, 36, y0, y1)),
  };
}

export const SCENARIOS: readonly Scenario[] = [
  severalGates('column'), severalGates('line'), severalGates('wedge'), severalGates('loose'),
  arrival('line'), arrival('column'), arrival('wedge'), arrival('loose'),
  ...columns.map(sc => ({ ...sc, frontage: 7.5, about: `${sc.about} Marching width limited to 7.5 cells.` })),
];

export const scenarioOf = (id: string): Scenario | undefined => SCENARIOS.find(s => s.id === id);

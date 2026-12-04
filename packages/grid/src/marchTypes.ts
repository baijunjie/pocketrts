/**
 * Column march: what the game provides (its ground, its members, its rule values) and the state of one marching group.
 *
 * A group ordered somewhere together marches as an elastic column. An invisible "probe" walks ahead along the route a
 * single unit would take and records where it went (the "trail"). The front rank follows the trail a stretch behind
 * the probe, and the ranks behind it follow one after another, so the column bends round corners like a snake. Ahead
 * of a place narrower than the column (a gate, a bridge) the ranks close up and fold into files, and spread out again
 * behind it.
 *
 * The march system knows nothing about the game: no sides, buildings, combat or weather. The game describes its map
 * through `MarchGround`, its units through `MarchMembers`, and tunes behaviour through `MarchRules`.
 *
 * Scale: the default rule values suit a world where a cell is about 32 units, a member about 12 across and speeds a
 * few dozen units per second. For a world of another scale take the rules from `marchRules(scale)`.
 */
import type { FlowField } from './flowfield.js';

/** Rule values of the march system; distances are world units, speeds world units per second, angles radians. */
export interface MarchRules {
  /**
   * The size of the world relative to the one the defaults were made for (see `marchRules`). The march system's
   * built-in tolerances are multiplied by it: the probe walks in sub-steps of 2 × `scale`, rank lengths are worked
   * out in pieces of 4 × `scale`, and "there" means within `scale`. Default 1.
   */
  scale: number;
  /** The front rank moves at full pace while members are on average within `lagFull` of their places, and waits once they are `lagStop` away. Defaults 30, 110. */
  lagFull: number;
  lagStop: number;
  /** The most one member counts for in that average. Default 400. */
  lagCap: number;
  /** While opposed, members this far ahead of their place may push on along their own route. Infinity keeps them in formation. */
  pushAhead: number;
  /** The most the probe's heading (the direction the ranks face) turns per second. Default 1.4. */
  turn: number;
  /** The column's turning radius is half the width across its route, and at least this; unlimited within one width of the goal. Default 40. */
  turnR: number;
  /** While the heading still turns, the probe may walk at most this far off it, so the ranks sidestep onto the route. Default 0.6. */
  slide: number;
  /** How far the probe looks along the route to straighten it: width × `lookK`, at least `lookMin`. Defaults 0.75, 320. */
  lookK: number;
  lookMin: number;
  /** The probe leads the front rank by the distance the ranks need to narrow from full width to nothing, plus this. Default 48. */
  probePad: number;
  /** A front rank that holds on engagement stops while more than this share of the members are engaged. Default 0.15. */
  holdEngaged: number;
  /** Distance between trail points. Default 12. */
  trailStep: number;
  /** With more than this share of places (and more than one) in or behind obstacles, the column counts as draped over an obstacle: the front rank then does not wait for members finding their own way. Default 0.03. */
  overMin: number;
  /** The usable width on each side shrinks at most `narrowIn` per unit of travel towards a narrow place and grows at most `narrowOut` per unit past it. Defaults 0.55, 1. */
  narrowIn: number;
  narrowOut: number;
  /** Clearance kept from the obstacles of a narrow place, on each side; each rank also keeps its largest member radius. Default 1. */
  chokePad: number;
  /** The obstacle on each side of a narrow place must run at least this far along the cross-section. Default 32. */
  chokeMin: number;
  /** A place counts as narrow when the widths across the route on its two sides add up to less than this share of the column's width. Default 0.95. */
  narrow: number;
  /** The most a rank stretches along the trail in a narrow place; narrower still, its members close up sideways. Default 4. */
  stretchMax: number;
  /** A rank's cross-section starts turning from square to the column towards the direction of the narrow place when the width across the route drops below `axisFrom` of the column's width, and follows it fully at `axisFull`. Defaults 0.5, 0.3. */
  axisFrom: number;
  axisFull: number;
  /** Each fold of a rank first staggers members front to back, then closes them up sideways; each takes this share of a doubling of the stretch. Default 0.3. */
  foldEase: number;
  /** No rank's point on the trail is asked for more than this share of its slowest member's full speed; a column with folded ranks moves up to that. Default 0.88. */
  trot: number;
  /**
   * The column may string out by up to this many times its depth: a rank that cannot keep up with the one ahead of it
   * (it is still in a narrow place, or slower) falls behind instead of holding the ranks ahead back, and the front
   * rank's pace falls in proportion to how far the column has strung out, down to a halt at this much. Default 2.
   */
  slack: number;
  /** A new route keeps the column when the cosine between its first direction and the front rank's heading is at least this (0 = up to a right angle); otherwise the group forms up again. Default 0. */
  rerouteCos: number;
  /** After the front rank arrives, the column keeps leading ranks through a narrow place for at most this many seconds. Default 20. */
  tailMax: number;
  /** A group counts as opposed for this many seconds after a member last had an opponent. Default 5. */
  opposedLinger: number;
  /** A member aims at where its place will be this many seconds from now, so it settles at its rank's pace. Default 0.4. */
  leadTime: number;
}

export const DEFAULT_MARCH_RULES: Readonly<MarchRules> = Object.freeze({
  scale: 1,
  lagFull: 30, lagStop: 110, lagCap: 400, pushAhead: Infinity, turn: 1.4, turnR: 40, slide: 0.6, lookK: 0.75, lookMin: 320, probePad: 48,
  holdEngaged: 0.15, trailStep: 12, overMin: 0.03, narrowIn: 0.55, narrowOut: 1, chokePad: 1, chokeMin: 32, narrow: 0.95,
  stretchMax: 4, axisFrom: 0.5, axisFull: 0.3, foldEase: 0.3, trot: 0.88, slack: 2, rerouteCos: 0, tailMax: 20,
  opposedLinger: 5, leadTime: 0.4,
});

/** The rules that are distances: the ones `marchRules` scales. */
const LENGTHS = ['lagFull', 'lagStop', 'lagCap', 'pushAhead', 'turnR', 'lookMin', 'probePad', 'trailStep', 'chokePad', 'chokeMin'] as const;

/**
 * The default rules for a world `scale` times the size of the one they were made for (cells of about 32 units,
 * members about 12 across): every rule that is a distance is multiplied by `scale`, and so are the built-in
 * tolerances. For cells of 16 units, `marchRules(0.5)`; where a unit is a cell, `marchRules(1 / 32)`. Speeds are the
 * game's own (it passes them to `createMarch` and `steerMember`), so no rule holds one. `lineFormation`'s `gap` and
 * `minWidth` are lengths made for the same world: scale them by the same factor.
 * @param overrides Rule values to use instead, as given (not scaled).
 */
export function marchRules(scale: number, overrides: Partial<Omit<MarchRules, 'scale'>> = {}): MarchRules {
  const rules: MarchRules = { ...DEFAULT_MARCH_RULES, scale };
  for (const k of LENGTHS) rules[k] *= scale;
  return { ...rules, ...overrides };
}

/** Physical edges of a local passage, measured from the query point in world units. */
export interface MarchCrossSection {
  /** Unit vector across the passage. Either orientation is valid. */
  axisX: number;
  axisY: number;
  /** Non-negative distances to the edges along and against the axis, before padding or member radii. Infinity means open. */
  positive: number;
  negative: number;
}

/**
 * The map as one group of marchers sees it. A game with several movement layers (sides with different gates, say)
 * gives one ground per layer. Cells are numbered row-major, `cell = y × w + x`.
 */
export interface MarchGround {
  /** Grid size in cells, and world units per cell. */
  readonly w: number;
  readonly h: number;
  readonly cellSize: number;
  /** The current simulation step (flow fields are marked as used on it). */
  readonly tick: number;
  /** The cell holding a world position. */
  cellAt(x: number, y: number): number;
  /**
   * Solid for cell-based width measurements, forming up and trail checks. Every blocked cell is solid; a game may have solid cells that can be walked over (a wall top, say).
   */
  solid(cell: number): boolean;
  /** Local cross-section at a trail point travelling along (tx, ty). Return undefined to measure the solid cells. */
  crossSection?(x: number, y: number, tx: number, ty: number): MarchCrossSection | undefined;
  /**
   * Optional world-space obstruction test for a probe step, including steps inside one cell and the final step
   * to the goal. A zero-length step tests a point when forming up or rechecking the trail. Return undefined to use
   * the ordinary cell rules here. Keep this consistent with standable, lineBlocked and lineReach, including gates.
   */
  probeBlocked?(ax: number, ay: number, bx: number, by: number): boolean | undefined;
  /** The cell cannot be walked into under the cell-based probe rules. */
  blocked(cell: number): boolean;
  /** Whether a member may step from a cell to a neighbouring one (both passable). */
  canStep(from: number, to: number): boolean;
  /** The cell is closed by something that may open or go away (a gate, a barricade): the column waits in front of it instead of taking it for a wall. */
  barred(cell: number): boolean;
  /** The nearest cell to `cell` a member can stand in, within `maxR` cells. */
  nearestFree(cell: number, maxR: number): number;
  /** Whether the straight walk between two points is blocked, and how much of it is clear (1 = all of it). */
  lineBlocked(ax: number, ay: number, bx: number, by: number): boolean;
  lineReach(ax: number, ay: number, bx: number, by: number): number;
  /** Whether a member can stand at this world position, including any subcell terrain. */
  standable(x: number, y: number): boolean;
  /** The flow field towards a cell, and finishing its search at once. */
  field(cell: number): FlowField;
  finish(field: FlowField): void;
  /** How fast the ground of a cell is walked, as a factor of normal speed; 0 or less where it cannot be walked. */
  speedAt(cell: number): number;
  /** A factor on every member's speed this step (weather, say). */
  readonly speedScale: number;
  /** A factor on the speed of anything moving in direction (hx, hy) this step (wind, say). */
  headingScale(hx: number, hy: number): number;
}

/** A member's condition, as `MarchMembers.state` reports it, is any of the `MEMBER_…` flags. This one: out of action for good (fleeing, say); the member leaves its march at the next tally. */
export const MEMBER_OUT = 1;
/** Occupied with something other than marching. */
export const MEMBER_ENGAGED = 2;
/** Engaged with an opponent that is still fighting; counts only together with `MEMBER_ENGAGED`. */
export const MEMBER_OPPOSED = 4;
/** Not keeping its place for now (acting on its own). */
export const MEMBER_FREE = 8;

/** The game's units, as far as the march system needs them. Members are numbered 0 … n − 1. */
export interface MarchMembers {
  readonly n: number;
  alive(i: number): boolean;
  /** The march member i belongs to (index into the marches list), or −1. */
  march(i: number): number;
  /** Take member i out of its march. */
  leave(i: number): void;
  x(i: number): number;
  y(i: number): number;
  /** The member's rank and place in the rank (`Formation.row`, `Formation.col`), and its lateral offset (`Formation.fl`). */
  row(i: number): number;
  col(i: number): number;
  lateral(i: number): number;
  /** `STEER.apart` from this step's `steerMember` call for the member; false on a step it was not steered. */
  apart(i: number): boolean;
  /** `MEMBER_…` flags; `MEMBER_OUT` takes the member out of its march. */
  state(i: number): number;
}

/**
 * One marching group. The game reads it (where the front rank is, whether it has arrived, …); only the march functions
 * write it. Objects are plain and reused: a march whose `alive` is false is handed out again by `createMarch`.
 */
export interface March {
  /** Its index in the marches list. */
  id: number;
  alive: boolean;
  /** The movement layer whose ground the group marches on. */
  layer: number;
  /** The front rank's position and heading (a unit vector): the point of the trail `lead` behind the probe. */
  x: number;
  y: number;
  hx: number;
  hy: number;
  /** The probe's position and heading (the direction the ranks face; it may walk a little off it). */
  px: number;
  py: number;
  phx: number;
  phy: number;
  /** The probe has reached the goal. */
  pDone: boolean;
  /** The probe stands in front of a barred cell. */
  pBarred: boolean;
  /** How far along the trail the front rank is behind the probe, and how far the probe should lead. */
  lead: number;
  ahead: number;
  destX: number;
  destY: number;
  destCell: number;
  /** The flow field towards the goal, or null while the straight line there is clear. */
  field: FlowField | null;
  /** The slowest member's marching speed and full speed. */
  speed: number;
  run: number;
  /** The front rank halts while enough members are engaged, and moves on afterwards. */
  hold: boolean;
  /** The share of members engaged, and of members not keeping their place. */
  engaged: number;
  free: number;
  cEngaged: number;
  cFree: number;
  /** The front rank's current speed (0 while waiting). */
  v: number;
  /** The facing at the goal. */
  fx: number;
  fy: number;
  arrived: boolean;
  /** The front rank has reached the probe waiting in front of a barred cell: no places are kept and the members deal with it on their own. Once it is open the probe walks on and they take their places again. */
  blocked: boolean;
  /** The group is not marching in ranks for now (held by engagement, or most members acting on their own); it forms up again afterwards. */
  loose: boolean;
  /** Seconds the group still counts as opposed; while positive, members more than `pushAhead` ahead of their places may advance independently. */
  opposedT: number;
  /** Members with an opponent (counted every 8 steps). */
  cOpposed: number;
  /** Member count and average lag (counted every 8 steps). */
  n: number;
  lag: number;
  cnt: number;
  lagSum: number;
  /** The lag of members finding their own way: left out of `lag` while the column is draped over an obstacle. */
  lagApart: number;
  /** Places in or behind obstacles (counted every 8 steps). */
  over: number;
  /** Sum of member positions (for the centre of the group). */
  sx: number;
  sy: number;
  /** The trail: a ring buffer of `cap` points `TRAIL` numbers each, `head` the newest, `rec` its distance to the probe. */
  trail: Float64Array;
  cap: number;
  head: number;
  rec: number;
  /** The column's width and depth when not folded. */
  width: number;
  depth: number;
  /** The usable width recorded on each side where nothing was measured: the whole width plus the largest member radius, so a rank has room to move over. */
  open: number;
  /** Distance from the probe to the nearest narrow place on the trail (Infinity = none). */
  narrowB: number;
  /** Winding up: after the front rank arrived, the column keeps leading ranks through a narrow place. `endB` is the goal's distance from the probe along the trail, `tailT` how long the winding up has lasted. */
  tail: boolean;
  endB: number;
  tailT: number;
  /** Rank count; per rank: offset behind the front rank, width, depth, average spacing, largest radius, slowest full speed. */
  rows: number;
  rowA: Float32Array;
  rowW: Float64Array;
  rowD: Float64Array;
  rowSp: Float64Array;
  rowRad: Float64Array;
  rowRun: Float64Array;
  /** Per rank, now: distance of its middle from the probe, length along the trail, how much further back it is than unfolded and closed up, its speed along the trail, and how far it has fallen behind the rank ahead of it. */
  rowB: Float64Array;
  rowLen: Float64Array;
  rowE: Float64Array;
  rowV: Float64Array;
  rowGap: Float64Array;
}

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
  /** While opposed, members this far ahead of their place may push on along their own route. Infinity keeps them in formation. */
  pushAhead: number;
  /**
   * Minimum turning radius. The column takes wider turns as its width (`bendShare`) and the room across the route
   * allow. It turns at half this radius on the final approach, within one marching width of the goal or the
   * greater of `lookMin` and the turning diameter, whichever is shorter. Default 40.
   */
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
  /**
   * The usable width on each side shrinks at most `narrowIn` per unit of travel towards a narrow place and grows at
   * most `narrowOut` per unit past it. The outermost places of a rank move sideways that much per unit the rank
   * moves on, so at a half they keep within its full speed while the rank keeps to its pace. Defaults 0.5, 0.5.
   */
  narrowIn: number;
  narrowOut: number;
  /** Clearance kept from the obstacles of a narrow place, on each side; each rank also keeps its largest member radius. Default 1. */
  chokePad: number;
  /** The obstacle on each side of a narrow place must run at least this far along the cross-section. Default 32. */
  chokeMin: number;
  /** A place counts as narrow when the widths across the route on its two sides add up to less than this share of the column's width. Default 0.95. */
  narrow: number;
  /**
   * The most frontage allowed on open ground. By default (Infinity) the ranks keep their formation, narrowing
   * locally for bends and obstacles. Set a finite width to march in a narrower column until near the goal.
   */
  widthMax: number;
  /**
   * On a bend, half the marching width is kept within this share of the turning radius of the trail there: the inner
   * end of a rank then walks forward at (1 − share) of the rank's pace and the outer end at (1 + share) of it. Where
   * there is room the probe turns wide enough for the column to keep its width; where there is not, the column narrows
   * ahead of the bend. Default 1/3.
   */
  bendShare: number;
  /** A rank's cross-section starts turning from square to the column towards the direction of the narrow place when the width across the route drops below `axisFrom` of the column's width, and follows it fully at `axisFull`. Defaults 0.5, 0.3. */
  axisFrom: number;
  axisFull: number;
  /**
   * A column given a new route forms up again along it, round where its members are, when the cosine between its
   * heading and the direction to where the new route sets off (from its front rank, or else from its middle) is
   * below this: every member walks straight to its place, instead of the rear following the front rank all the way
   * round. Above it the front rank wheels onto the new route. Default cos 45°. While forming up again the front
   * rank sets off at once and, about a quarter turn, the members crowd through the column's middle; wheeling never
   * crowds, but the rear of a long column walks the whole bend, which beyond 45° takes longer.
   */
  pivotCos: number;
  /**
   * A new route counts as setting off behind the column when that cosine is below this: `rerouteMarch` then turns
   * the column round, laid out afresh behind its front rank with every rank's places mirrored, the unit classes in
   * their order relative to the new direction, and returns true so the game mirrors each member's place. Default
   * cos 110° (as Age of Empires IV reassigns places past 110°).
   */
  reverseCos: number;
  /** A group counts as opposed for this many seconds after a member last had an opponent. Default 5. */
  opposedLinger: number;
  /**
   * A member keeping its place moves as its place does, plus what closes its distance to the place in this many
   * seconds, never faster than its own full speed. Shorter holds the ranks tighter but passes every twitch of a place
   * on to its member. Default 0.4.
   */
  leadTime: number;
  /**
   * A column drawn out (its places held up on slow ground, or behind slower members, and fallen behind where the
   * layout has them) closes up again: the front rank slows down in proportion to how far the furthest place has
   * fallen behind, more than half a row spacing, and goes at a tenth of the pace once that is what the pace covers in
   * this many seconds. Default 4.
   */
  closeUp: number;
  /**
   * A member off its place that cannot come up with it at its own full speed (its place moves away from it as fast
   * as it walks: the slowest members, at the march pace) is given this many seconds to close what it is off by: the
   * front rank slows down by as much as that takes, no further than to a tenth of the pace (and no further than to
   * half the member's speed for a place that is itself coming up with the column or going over to its spot, which a
   * slower front rank does not slow), and goes at the pace again once the member is on its place. Default 3.
   */
  catchUp: number;
  /**
   * Members that stand scattered gather before they march: a column whose furthest member stands more than this many
   * times as far from the middle of its members as the column reaches formed up (half its length on the march, or
   * the radius of its formation where that is more) is laid out where all of them can be on their places soonest,
   * and stands there until they are (see `MarchOrder.at`, `March.gather`). Units standing in their formation come to
   * about 0.9. Default 1.1.
   */
  spread: number;
}

export const DEFAULT_MARCH_RULES: Readonly<MarchRules> = Object.freeze({
  scale: 1,
  pushAhead: Infinity, turnR: 40, slide: 0.6, lookK: 0.75, lookMin: 320, probePad: 48,
  holdEngaged: 0.15, trailStep: 12, narrowIn: 0.5, narrowOut: 0.5, chokePad: 1, chokeMin: 32, narrow: 0.95,
  widthMax: Infinity, bendShare: 1 / 3, axisFrom: 0.5, axisFull: 0.3, pivotCos: Math.SQRT1_2, reverseCos: -0.3420201433256687,
  opposedLinger: 5, leadTime: 0.4, closeUp: 4, catchUp: 3, spread: 1.1,
});

/** The rules that are distances: the ones `marchRules` scales. */
const LENGTHS = ['pushAhead', 'turnR', 'lookMin', 'probePad', 'trailStep', 'chokePad', 'chokeMin', 'widthMax'] as const;

/**
 * The default rules for a world `scale` times the size of the one they were made for (cells of about 32 units,
 * members about 12 across): every rule that is a distance is multiplied by `scale`, and so are the built-in
 * tolerances. For cells of 16 units, `marchRules(0.5)`; where a unit is a cell, `marchRules(1 / 32)`. Speeds are the
 * game's own (each unit's full speed), so no rule holds one. `lineFormation`'s `gap` and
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
  /** Optional: whether a field was searched for the map as it was before it last changed, so its directions cannot be trusted to say there is no way. Default: never. */
  stale?(field: FlowField): boolean;
  /**
   * Optional: a way round obstacles from cell `from` to cell `to`, no longer than `limit` cells, for a unit walking
   * on its own that cannot see the point it walks to. The cells of the way go into `out`, the target first and the
   * start last; returns how many (0: no way found). Without it such a unit follows the flow field of its group's goal.
   */
  detour?(from: number, to: number, limit: number, out: Int32Array): number;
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
  /** The member's rank and place in the rank (`Formation.row`, `Formation.col`). */
  row(i: number): number;
  col(i: number): number;
  /** `MEMBER_…` flags; `MEMBER_OUT` takes the member out of its march. */
  state(i: number): number;
  /**
   * The member's full speed now, in world units per second, before ground and weather (what it was declared with ×
   * whatever the game has on it at the moment). Optional: without it the ranks keep the speeds of the formation the
   * march was made with. With it the march pace follows the slowest member's as it changes.
   */
  speed?(i: number): number;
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
  /** The march pace: the slowest member's full speed. The front rank never moves faster. */
  speed: number;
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
  /** Member count (counted every 8 steps). */
  n: number;
  cnt: number;
  /** Sum of member positions (for the centre of the group). */
  sx: number;
  sy: number;
  /** The trail: a ring buffer of `cap` points `TRAIL` numbers each, `head` the newest, `rec` its distance to the probe. */
  trail: Float64Array;
  /** Per trail point, `HOLES` numbers: the obstacles the ranks part round there (see `partsAt`). */
  holes: Float64Array;
  cap: number;
  head: number;
  rec: number;
  /** The column's marching width (its formation's width, at most `widthMax`), and the formation's width and depth unfolded. */
  width: number;
  /** Steering span on a confined return. The ranks keep their own full width wherever it fits. */
  turnWidth?: number | undefined;
  /** The ranks a march sets out from. An interrupted deployment starts from the places actually occupied. */
  departure?: {
    x: number; y: number; hx: number; hy: number; scale: number; start: number; length: number;
    /** Places at the time of the order. The scale gives the share of the front that can still move abreast. */
    places?: { x: Float64Array; y: Float64Array };
  } | undefined;
  wide: number;
  depth: number;
  /** The usable width recorded on each side where nothing was measured: the whole width plus the largest member radius, so a rank has room to move over. */
  open: number;
  /** How far the probe has walked since the column formed up; the column keeps its formation's width on the trail up to `odoWide`. */
  odo: number;
  odoWide: number;
  /** `odo` as it was when the column was last laid out: a place stands no further behind the probe than it did then, but for what the probe has walked since. */
  laidOdo: number;
  /** How far the place furthest behind where the layout has it still has to go, of the places still in the column (see `MarchRules.closeUp`). */
  drawn: number;
  /** The column unfolds into its formation on the trail within this distance of the goal. */
  deploy: number;
  /** Distance from the probe to the nearest narrow place on the trail (Infinity = none). */
  narrowB: number;
  /**
   * Winding up: after the front rank arrived, the column keeps coming up behind it, each rank as far as its own line
   * in the formation. `endB` is the goal's distance from the probe along the trail, `past` how far the front rank
   * would have marched on past the goal since it arrived, `windUp` the seconds left for it.
   */
  tail: boolean;
  /**
   * Gathering: the column was laid out for members that stand scattered (`MarchOrder.at`) and stands where it is,
   * its places at rest, while they come to them at their own full speed. Whoever moves the members sets it to false
   * once they are on their places (the package's unit motion does), and the front rank then sets off from rest.
   */
  gather: boolean;
  endB: number;
  past: number;
  windUp: number;
  /** Rank count; per rank: offset behind the front rank in the formation, width, depth, average spacing, member count, largest radius, slowest full speed. */
  rows: number;
  rowA: Float32Array;
  rowW: Float64Array;
  rowD: Float64Array;
  rowSp: Float64Array;
  rowN: Float64Array;
  rowRad: Float64Array;
  rowRun: Float64Array;
  /** Per rank, the index of its first place in the per-place arrays below (place = `rowStart[rank]` + place in the rank); one more entry holds the place count. */
  rowStart: Int32Array;
  /** Per rank, the rank class of its members (`Formation.rowClass`). */
  rowClass: Int32Array;
  /**
   * The runs: the stretches of one unit class within a rank (`FormationUnit.kind`; a rank of one unit class is one
   * run), in marching order: rank class by rank class, within a rank class unit class by unit class (the lowest
   * `kind` first), and the ranks of a unit class front to back. Per run: its first place, its place count, and its
   * slowest member's full speed.
   */
  runs: number;
  runAt: Int32Array;
  runN: Int32Array;
  runRun: Float64Array;
  /**
   * The blocks the column marches in (see `flowOrder`), front to back: per block its first run (one more entry holds
   * the run count), the files it marches in at the marching width, and the index in `order` of its first place (one
   * more entry holds the place count).
   */
  blocks: number;
  blockRun: Int32Array;
  blockK: Int32Array;
  blockAt: Int32Array;
  /**
   * The places in flow order, the order in which the column is laid out along the trail (see `flowOrder`): the place,
   * and for the same position in the order, the row within its block times the block's files plus the index of its
   * file in the row's zip order, and its file.
   */
  order: Int32Array;
  flowAt: Int32Array;
  flowFile: Int32Array;
  /** Per place: its lateral offset in the formation, its unit class, its rank and its run. */
  mLat: Float64Array;
  mKind: Int32Array;
  mRank: Int32Array;
  mRun: Int32Array;
  /**
   * Per place, now: distance behind the probe along the trail, lateral offset from the trail there (positive to the
   * right), position, direction of travel, the point of the column's middle line level with it, the half width there,
   * and its velocity over the last step.
   */
  mB: Float64Array;
  mT: Float64Array;
  mX: Float64Array;
  mY: Float64Array;
  mHx: Float64Array;
  mHy: Float64Array;
  mCx: Float64Array;
  mCy: Float64Array;
  mHalf: Float64Array;
  /** Per place: how far it still is from where the layout has it (it steps no faster than its members go). */
  mLag: Float64Array;
  /** Per place: how near its rank's line in the formation it is, from 0 (the stretch over which it goes over to its member's spot still ahead) to 1 (on the line); whether it stands on that spot; and the spot, as its member last gave it to `steerMember` (NaN before that). */
  mNear: Float64Array;
  mHome: Uint8Array;
  mSpotX: Float64Array;
  mSpotY: Float64Array;
  mVx: Float64Array;
  mVy: Float64Array;
  /** Per place: the speed factor of the ground it stands on (1 where the ground gives none): the place steps no faster than its rank's full speed × this. */
  mSlow: Float64Array;
  /** Per place: the share of its member's full speed the member needs to come up with it (0: it is on it), as `steerMember` last found; `lay` has the place step that much shorter, and clears it. */
  mWait: Float64Array;
  /** Per place: for how many steps in a row it has stood where it is because the rows ahead drew out (0: it is where the layout has it); `lay` lets it ease to that stand for half a second only. */
  mStood: Int32Array;
  /** Per place: whether the straight way from it to its member's spot is blocked, as `steerMember` last found: `lay` keeps the place in the column meanwhile. */
  mBlock: Uint8Array;
  /**
   * Per place, from the last tally: whether a member holds it (`mMember`), and for a place that has not passed the
   * narrow place while the column winds up, how many places directly ahead of it in the flow order, short of the
   * narrow place too, no member holds any more (`mEmpty`): its member leaves rather than queue behind those (see
   * `marchRelease`).
   */
  mMember: Uint8Array;
  mEmpty: Int32Array;
  /** Whether the places were laid out on the last step too (their velocities are the difference to it). */
  laid: boolean;
  /** Distance behind the probe of the column's rear (the rearmost place and half its spacing). */
  rear: number;
  /** The fastest any place moved over the last step, in world units per second. */
  vMax: number;
  /** How many times faster than the front rank the fastest place of the column moves (1: the column keeps its shape); see `layout`. */
  squeeze: number;
  /**
   * The fastest the front rank may move with no place moving faster than its rank's full speed: over the places,
   * the least of the rank's full speed ÷ how many times faster than the front rank the place moves. `flow` counts
   * a place's whole movement (round a bend the outer places sweep further), `flowAlong` only its movement along and
   * across the trail.
   */
  flow: number;
  flowAlong: number;
  /** Steps until `layout` measures the squeeze again. */
  probeIn: number;
  /** The front rank's top speed, eased towards what the column's shape allows (see `paceTop`); 0 as the column sets off. */
  pace: number;
  /**
   * The fastest the front rank may go for the members off their places to come up with them (see
   * `MarchRules.catchUp`; Infinity: nobody needs it): `ease` as the members were steered on the last step, `cEase`
   * as gathered on this one.
   */
  ease: number;
  cEase: number;
  /** Whether any rank currently spans separate paths around an obstacle. */
  split?: boolean;
  /** Largest mean forward shortfall of an assembled rank on separate paths, in world units. */
  splitLag?: number;
}

/**
 * What the lab measures over a scenario run (`Metrics`, with the throughput of each opening and how each unit class
 * passes the openings), and the tuning constants the measures are taken with. No DOM here.
 */
import { CELL } from '@pocketrts/grid-demo/map';

/** A cut-off episode counts once it lasts this many seconds. */
export const CUT_OFF_S = 3;
/** The front rank counts as stalled below this share of the march pace. */
export const STALL = 0.05;
/**
 * The front rank is on a bend while its heading turns by more than 1 radian per `BEND_R` of its way (a turning radius
 * below that), measured over the last `BEND_SPAN` of its way.
 */
export const BEND_R = 50 * CELL, BEND_SPAN = 4 * CELL;
/** A place moving backwards faster than this share of the march pace counts. */
export const BACK = 0.1;
/** A place moving further than this in one step jumped (a new march, a reroute): its speed is not measured. */
export const JUMP = 2 * CELL;
/** How near its place, in its own radii, a member counts as on it for `deployPaceMax`. */
export const ON_PLACE = 0.25;
/** At rest, a neighbour counts as in line within this share of the spacing, and members of a unit class as one piece within this many spacings (see `Metrics.restOffRowUnits`, `restClassPieces`). */
export const REST_ALIGNED = 0.25, REST_LINK = 1.6;
/** How many members of a unit class a rank must hold to count for `rankHomeInversions`. */
export const RANK_ORDER_MIN = 3;
/** How much earlier, in seconds, a rank must stand on its spots than the rank ahead to count for `rankHomeInversions`. */
export const RANK_ORDER_S = 0.5;
/** The front rank's speed, as a share of the march pace, below which it counts as stopped, and above which as going again (see `frontStopGo`). */
export const STOP_LO = 0.02, STOP_HI = 0.06;
/** A unit counts towards the worst jitter only once it has marched this many seconds. */
export const JITTER_MIN_S = 5;
/** A unit turning about within this many seconds of an order is carrying the order out: no jitter. */
export const ORDER_TURN_S = 0.3;
/** A unit waits at the entry of an opening while it stands within this many cells of it, not yet in it, slower than `WAIT_V` of the march pace. */
export const ENTRY = 4, WAIT_V = 0.1;
/**
 * A unit on its own way counts as held up only further than `HELD_FAR` cells from its spot (nearer, it eases into
 * it), while it stays within `HELD_STAY` cells of where it was; unit-seconds of it count from `HELD_FROM` seconds on.
 */
export const HELD_FAR = 1.5, HELD_STAY = 0.5, HELD_FROM = 2;
/**
 * For the unit classes at openings: a unit within this many cells of an opening (or in it) is in its funnel; a unit
 * in an opening faster than this many times the march pace counts as fast there; the looseness is sampled every this
 * many steps, and a unit class is judged from this many samples on.
 */
export const FUNNEL = 5, GATE_FAST = 2.1, LOOSE_EVERY = 6, CLASS_SAMPLES = 30;
/** Milling is looked for over the last `MILL_SPAN` samples, one every `MILL_EVERY` steps (4 s at 30 steps a second). */
export const MILL_EVERY = 15, MILL_SPAN = 8;
/** A unit mills when it has walked more than `MILL_WALK` over that time and ended less than `MILL_NET` of that from where it was. */
export const MILL_WALK = 2 * CELL, MILL_NET = 0.3;
/** Units at their goal spots count as early while the front rank is further than this from the goal (or the column's depth where more). */
export const EARLY = 8 * CELL;
/** The front rank has set off after an order once it is this far from where it stood then. */
export const FRONT_GO = CELL / 2;
/** A unit's walk since the last order is measured against the straight line only when that is at least this long. */
export const WALK_MIN = 2 * CELL;
/** Two units count as changing order along the way of the last order when they were more than `ORDER_APART` apart along it and end more than `ORDER_SWAP` apart the other way round. */
export const ORDER_APART = 2 * CELL, ORDER_SWAP = CELL;
/** Forming up is measured for this many seconds after an order (see `formSlantShare`). */
export const FORM_S = 20;
/** A place counts as outside the marching lane further than this beyond it, in world units. */
export const LANE_PAD = CELL / 2;
/** Holes in a block are looked for every this many steps (see `holeShareMax`). */
export const SHAPE_EVERY = 5;
/** A place counts as standing apart from its rank when no other place of the rank is within this many spacings of it. */
export const HOLE = 1.5;
/** The speed factor of mud in the grid demo's maps. */
export const MUD = 0.45;
/** The front rank counts as over the pace above this many times the slowest member's current full speed (see `paceOverS`). */
export const PACE_OVER = 1.1;
/** Holes are counted in a step only with at least this many places still in the column. */
export const HOLE_MIN = 50;
/** Unit classes mixed where the units stand are looked for every this many steps (see `unitMixShare`). */
export const MIX_EVERY = 15;
/** `unitMixShare` counts the units further than this many cells from their spots, from this long after their column set off. */
export const MIX_OFF = 2, MIX_FROM_S = 20;
/** `looseEarlyMax` counts a unit this many cells from its spot with fewer than `LOOSE_NEAR` units of its class within `LOOSE_APART` times their radii. */
export const LOOSE_FAR = 5, LOOSE_APART = 2, LOOSE_NEAR = 2;
/** `earlySpreadUnits` counts a unit this many cells off the lane's edge, this many cells further from its spot than half the formation's larger side. */
export const SPREAD_OFF = 1.5, SPREAD_FAR = 4;
/** Neighbours in a rank count as out of line when one is this share of the row spacing further behind its place than the other (see `rowBentShare`). */
export const ROW_BENT = 1 / 3;
/** The middle of a row counts as off the trail from this share of a file spacing (see `rankMidSwingS`). */
export const SWING = 0.5;
/** A unit at rest counts as standing in an obstacle when its disc is over a solid cell by more than this (see `restInWall`). */
export const REST_IN = 0.05;

/** Throughput of one opening over the run. */
export interface OpeningMetrics {
  name: string;
  /** Width across the way through, in cells. */
  width: number;
  /** Distinct units that entered it. */
  units: number;
  /** Units per second while the middle 80% of them entered (0: fewer than 5 units). */
  rate: number;
  /**
   * Estimated capacity in units per second: the army's units ÷ the time its unit classes take one after the other,
   * each at the lesser of what the opening passes of it and what the column itself carries of it at the marching
   * width and the march pace. The opening passes of a unit class its own full speed × the densest its discs file
   * through the width a spacing apart (lanes side by side, or one more lane staggered between them).
   */
  capacity: number;
  /** `rate` ÷ `capacity`. */
  share: number;
  /** The longest a unit stood waiting within `ENTRY` cells of it before entering it, in seconds (not while its column stands gathering). */
  waitMaxS: number;
}

/** Side steps (`Metrics.sideSteps`): the path is looked at this many steps either side (a second), and half of it; the least a side step is off the straight line, in cells. */
export const SIDE_W = 30, SIDE_RING = 2 * SIDE_W + 1, SIDE_MIN = 0.25;

/** How one unit class passed the scenario's openings (see `Metrics.funnelLoose`, `gatePaceMean`). */
export interface ClassAtOpenings {
  name: string;
  /** The mean distance from a unit in a funnel to its four nearest units of the class ÷ the class's spacing in the formation (0: too few samples). */
  loose: number;
  /**
   * The same distance for its units on their places on the march, before they come to an opening: what the class's
   * block reads in the open (0: too few samples).
   */
  open: number;
  /** The mean and the top speed of its units inside the openings ÷ the march pace, and the share of their steps there above `GATE_FAST` times the pace. */
  paceMean: number;
  paceMax: number;
  fastShare: number;
}

/** What is measured over a scenario run. Distances in cells, times in seconds. */
export interface Metrics {
  units: number;
  ticks: number;
  /** The run ended with everybody at rest after the last order (not cut off by the time limit). */
  finished: boolean;
  /** Units that gave up walking to their spots (stuck, at rest away from them) at the end. */
  gaveUp: number;
  /** From the first order to everybody at rest, against the ideal: the shortest walk from the army's centre to the goal at the march pace (plus the time between the first and last order). */
  finishS: number;
  idealS: number;
  finishRatio: number;
  /** From the order until the front rank first moves (the longest of all orders); the longest the front rank stood after that. */
  startDelayS: number;
  /** From the last order until the front rank (the new one, where the column turned back) is half a cell from where it stood right after the order; 0 when no column marched. */
  frontGoS: number;
  /**
   * Since the last order, per unit that ends at least two cells from where it stood then: the distance it walked ÷
   * the straight line from there to where it ends (its spot), the highest and the 95th percentile.
   */
  walkRatioMax: number;
  walkRatioP95: number;
  /**
   * The same against the shortest way round the obstacles, not the straight line: the distance walked ÷ the length
   * of the shortest path over open cells (steps to the eight neighbours, none cutting a corner) from where the unit
   * stood at the last order to where it ends, the highest and the 95th percentile. 1 is the shortest way there is;
   * a path over cells is up to 8% longer than a straight walk, so a unit that walks straight can come out below 1.
   */
  pathRatioMax: number;
  pathRatioP95: number;
  /**
   * The share of pairs of units, more than two cells apart along the straight line from the army to the goal when
   * the last order was given, that end more than a cell apart the other way round: high where the army marches
   * through itself (or wheels round), about nothing where it turns about as it stands.
   */
  orderInvertShare: number;
  frontStallMaxS: number;
  /** Most units standing on their goal spots at once while the column was still far from the goal, and unit-seconds of it. */
  earlyHomeMax: number;
  earlyHomeUnitS: number;
  /** Units cut off from their places (finding their own way to them) for more than `CUT_OFF_S`, counted per episode, and the longest episode. */
  cutOffUnits: number;
  cutOffMaxS: number;
  /** Speed of units walking to their spots on their own (after leaving the column), as a share of the march pace: mean, highest, and share of unit-steps above 1.1. */
  leftSpeedMean: number;
  leftSpeedMax: number;
  leftFastShare: number;
  /** Members' distance from their places: mean over the run of each step's mean, and the highest step mean. */
  placeDistMean: number;
  placeDistPeak: number;
  /**
   * Unit-seconds a member keeping a place in a column on its way stood with an obstacle between itself and its
   * place, more than its own breadth from it and the place itself on open ground: it went round the far side of a
   * tree or a rock from where its place passed.
   */
  farSideUnitS: number;
  /**
   * Side steps: times a member keeping a place in a column on its way stepped out sideways and came back within about
   * a second although the straight way was clear for its body (`sideSteps`), and the sum of how far out, in cells
   * (`sideStepCells`). A side step is a point of its path a quarter of a cell or more off the straight line between
   * where it was half a second before and after, that line clear of obstacles for its body, and no more than twice
   * as far off the line between where it was a second before and after (a path that bends one way, round a bend, is
   * four times as far off that one). Going round a tree is none: the straight way is not clear there.
   */
  sideSteps: number;
  sideStepCells: number;
  /** Steps in which some place moved backwards, and member-steps of it. */
  placeBackTicks: number;
  placeBackMemberTicks: number;
  /** Rank-end-steps (the outermost place at either end of a rank) moving backwards. */
  rankEndBackTicks: number;
  /** Member-steps in which a place moved faster than its member's full speed, and the highest ratio. */
  overSpeedMemberTicks: number;
  overSpeedMax: number;
  /** The fastest a place moved across its direction of travel, ÷ its member's full speed. */
  placeSideSpeedMax: number;
  /** The front rank's mean speed as a share of the march pace on bends and on straight stretches, and seconds on bends. */
  bendPaceShare: number;
  straightPaceShare: number;
  bendS: number;
  /** Member-steps with a unit's disc over a wall cell. */
  wallOverlapMemberTicks: number;
  /** Steps in which some two units overlapped by more than half their radii added, and the most such pairs in one step. */
  heavyOverlapTicks: number;
  heavyOverlapPairsMax: number;
  /** Pair-seconds of such overlaps over the run: how much units walked through each other. */
  heavyOverlapPairS: number;
  /** The most such pairs in one step among members on their places (within their radius of them) while the front rank moves. */
  marchOverlapPairsMax: number;
  /** The furthest a place stood outside the room for its rank across the way (the usable width less the rank's largest radius on each side; where the ranks part round an obstacle, out to what bounds the way beyond it), in cells, while the front rank moves; sampled every fifth step. */
  placeOutsideMax: number;
  /** Steps in which a march's probe stood off the map. */
  probeOffMapTicks: number;
  /** Units' own movement, every cause counted (steering, pushes apart): the highest step speed ÷ the unit's full speed, and member-steps above full speed (beyond 1%). */
  unitSpeedMax: number;
  /** The highest step speed of a unit in a march or leaving it for its spot ÷ the march pace. */
  unitPaceMax: number;
  /** Stop-and-go of the front rank on its way (before arrival, excluding ordered halts to assemble): times its speed fell below `STOP_LO` of the march pace after having been above `STOP_HI` of it, and the mean change of its speed per second ÷ the march pace. */
  frontStopGo: number;
  frontSpeedChange: number;
  unitOverSpeedTicks: number;
  /** Reversals of a unit's motion (from one step to the next, turning by more than a right angle, both steps above 5% of its full speed; not within `ORDER_TURN_S` of an order) while it marches in the column: per member-second, and the most per second of one unit (over units that marched at least `JITTER_MIN_S`). */
  jitterRate: number;
  jitterWorst: number;
  /** The largest gap behind the rank ahead while the front rank was moving, in cells: from a rank's rearmost place to the next rank's foremost, less half the two ranks' row spacings. */
  rankGapMax: number;
  /** As members leave the column for their spots: the largest distance to the spot across the goal's facing, and in all (cells). */
  leaveLateralMax: number;
  leaveDistMax: number;
  /**
   * While the column deploys into its formation (from the front rank's arrival until the march ends): the highest step
   * speed of a member on its place (within `ON_PLACE` of its radius of it) ÷ the march pace (its own column's, where
   * the order has several). Above 1 the members dash for their spots instead of riding their places there.
   */
  deployPaceMax: number;
  /**
   * Ranks that come to stand on their spots before the rank ahead of them does, after the last order. The unit
   * classes that share ranks march one behind the other and come to their ranks one after the other, so the ranks
   * are compared unit class by unit class: a unit class's members of one rank with its members of the rank ahead,
   * and where the rank ahead holds none of it (the unit class begins here), with all of that rank. Counted are the
   * pairs where half of the rear ones stand on their spots more than `RANK_ORDER_S` before a quarter of the ones
   * ahead do; fewer than `RANK_ORDER_MIN` members are no rank to compare.
   */
  rankHomeInversions: number;
  /** From the front rank's arrival (or the march ending) to everybody at rest. */
  formationS: number;
  /**
   * Seconds, while the probe is still short of the goal and the front rank moves, in which some place stood further
   * from the trail than half the marching width (and the largest radius, and half a cell): a block wider than the
   * lane it marches in (not where its ranks part round an obstacle, which the parts pass beside the lane). A column
   * filing out of its formation as it sets off counts all the while; one that walks a short way in its formation
   * counts for the whole way.
   */
  laneOutS: number;
  /**
   * Sheared blocks while the column forms up (the first `FORM_S` seconds after an order, while the front rank moves
   * and the probe is short of the goal): the highest share, in a step, of pairs of neighbours in a rank that stand
   * diagonally to each other (between a fifth and four fifths of a spacing apart across the way and more than a
   * third of a row spacing apart along it). In a block of straight rows neighbours stand side by side or one behind
   * the other.
   */
  formSlantShare: number;
  /** The same share over the whole march (the places already going over to their spots at the goal left out): where the way narrows or widens the files slant, and count. */
  slantShareMax: number;
  /**
   * Holes in a block: the highest share, in a step (every `SHAPE_EVERY`-th is looked at), of the places still in the
   * column that have no other place of their rank within `HOLE` spacings (the row spacing where that is more).
   */
  holeShareMax: number;
  /**
   * Ranks stepping sideways: the furthest the middle of a full row of a block (its middle file, or the point between
   * its two middle files) stands off the trail, in file spacings, while the column marches at the marching width with
   * the probe short of the goal (every `SHAPE_EVERY`-th step is looked at; rows with a place going over to its spot
   * and rows that part round an obstacle are left out). A row that narrows on a bend or closes up for a narrow place
   * keeps its middle on the trail; one whose inner end meets an obstacle and moves over as a whole does not.
   */
  rankMidSwing: number;
  /** Seconds in which the middle of some such row stood more than `SWING` of a spacing off the trail. */
  rankMidSwingS: number;
  /**
   * The half of a row that meets nothing, pushed off its line: for the same rows as `rankMidSwing`, how far the
   * places of one half of the row stand from their files in the open (a spacing apart, the row's middle on the
   * trail), taking of each row the half that stands nearer to them and of that half the place furthest off, in file
   * spacings. Where one end of a row meets an obstacle and only the members it blocks step aside, the other half
   * keeps its line and this is nothing; where the row moves over or closes up as a whole, it is not.
   */
  rankHoldSwing: number;
  /** Seconds in which that half of some row stood more than `SWING` of a spacing off its line. */
  rankHoldSwingS: number;
  /**
   * Deploying too far from the goal: the furthest from the goal, in formation widths, that a place stood while going
   * over to its member's spot (through the last narrow place); a formation deeper than wide counts by its depth.
   */
  deployFarMax: number;
  /** The highest step speed of a unit ÷ its full speed as it is at that step: as declared × the game's factor on it × the ground (the faster of where it stood and stands) × the weather. */
  unitOverNowMax: number;
  /**
   * The front rank's speed ÷ the slowest marching member's full speed as it is at that step (its declared speed × the
   * game's factor × the weather): the highest, and the seconds it was more than `PACE_OVER`. Right after a member is
   * slowed down the front rank is faster than the new pace for the moment it takes to ease down to it.
   */
  paceOverMax: number;
  paceOverS: number;
  /**
   * The column drawn out behind what is slow: how far the place furthest behind where the layout has it still had to
   * go, at most, in cells (`March.drawn`), the seconds that was more than a row spacing, and the longest the column
   * took to close up to within a row spacing once nothing was slow any more (no place on slow ground, no unit slowed),
   * counting a column still drawn out when it arrives, ends or the run ends up to then. The weather is not slow here:
   * it slows every unit alike and draws nothing out.
   */
  drawnOutMax: number;
  drawnOutS: number;
  closeUpS: number;
  /** Places compressing: the least distance from a place still in the column to the nearest other place of its rank, in spacings (the row spacing where that is less; every `SHAPE_EVERY`-th step is looked at). Below 1 where the way makes the files stand closer. */
  placeGapMin: number;
  /**
   * Unit classes mixing on the march: of the places still in the column, the highest share (every `SHAPE_EVERY`-th
   * step) that stand within the stretch of trail another unit class takes up (from its foremost to its rearmost
   * place still in the column, less half a row spacing at each end), while a column that formed up folded marches.
   * 0 where every unit class marches as a block of its own, one behind the other.
   */
  classMixShare: number;
  /**
   * The lane over obstacles: the most solid cells, in a step (every `SHAPE_EVERY`-th is looked at), between the two
   * edges of the band the column fills, from its front rank to its rear, while the column is on its way. A single
   * tree the ranks part round counts; a lane laid over rocks counts by every cell of them.
   */
  laneWallCells: number;
  /** Places on obstacles: place-seconds in which the place of a member keeping it in the column (not going over to its spot) lay on a solid cell. */
  placeInWallS: number;
  /**
   * Places through obstacles, of the same places: times a place came onto a solid cell from open ground
   * (`placeCrossings`: it passes through a tree, a rock's corner or a post instead of beside it), and place-seconds
   * in which a body of its rank's largest radius standing on the place would reach into a solid cell
   * (`placeBodyS`: its member cannot stand on it and has to find a point beside it).
   */
  placeCrossings: number;
  placeBodyS: number;
  /**
   * Unit classes mixed where the units stand (`classMixShare` goes by their places): of the units still more than
   * `MIX_OFF` cells from their spots, in the column or walking on their own, the highest share (every `MIX_EVERY`-th
   * step, from `MIX_FROM_S` after the column set off: until then it is folding out of its formation, ranks into
   * blocks) with at least three of their four nearest such units of another unit class. Little where each unit class
   * marches as a block (the units along the border between two blocks count); high where members of several classes
   * file through a gap in one crowd.
   */
  unitMixShare: number;
  /**
   * Rows out of line where the units stand: of the pairs of neighbours in a rank that both keep their places in the
   * column, the highest share (every `SHAPE_EVERY`-th step, from `MIX_FROM_S` after the column set off) in which one
   * is further behind its place than the other by more than `ROW_BENT` of the row spacing. In straight rows every
   * member is as far behind its place as its neighbour; where part of a rank is held up (by a rock, by mud under
   * some of it) the row slants.
   */
  rowBentShare: number;
  /**
   * Spread before the goal: the most units at once (every `SHAPE_EVERY`-th step, from `MIX_FROM_S` after the column
   * set off until the front rank arrives) that stand off the lane, further from every point of the trail than the
   * lane reaches there and `SPREAD_OFF` cells, while still further from their spots than half the formation's larger
   * side and `SPREAD_FAR` cells. A column that spreads only as it comes up to its formation has none.
   */
  earlySpreadUnits: number;
  /**
   * Scattered before the goal, the whole time from `MIX_FROM_S` after the last order to the end (winding up and
   * walking alone included): units that are on their way, still more than `LOOSE_FAR` cells from their spots, with
   * fewer than `LOOSE_NEAR` units of their own class within `LOOSE_APART` times the two bodies' radii (in a block
   * every member has two neighbours that near, at a corner too), so out of their class's block.
   * The most at once, and summed over time in unit-seconds (every `MIX_EVERY`-th step). A column that comes up in
   * solid blocks and opens out at the goal has few.
   */
  looseEarlyMax: number;
  looseEarlyUnitS: number;
  /** Units standing with their body in an obstacle at the end (their disc over a solid cell by more than `REST_IN` of a world unit). */
  restInWall: number;
  /**
   * Members standing out of line at the end: how many have no member of their own unit class one spacing from them
   * straight along the formation's facing or straight across it (within `REST_ALIGNED` of the spacing), with the
   * army at rest. 0 where every unit class stands in straight rows with the formation's facing and spacing; a member
   * moved off a spot in a wall counts where it stands alone or askew.
   */
  restOffRowUnits: number;
  /**
   * Unit classes split up at the end: the pieces the unit classes stand in (members no further than `REST_LINK`
   * spacings from one another are one piece), less one for each unit class. 0 where every unit class stands as one
   * block; a wall through the formation, or a rank class whose blocks stand side by side, splits a class without
   * anything being wrong, so the limit is the scenario's own.
   */
  restClassPieces: number;
  /** How far from the goal the furthest member stands at the end, in cells: an army that does not fit stands about the goal, not strewn along its way. */
  restFarCells: number;
  /**
   * Members coming up with their places: the longest, in seconds after an order, that a member keeping its place in
   * the column had not yet stood on it once (within its own radius; `formUpS`), and the longest a member that had
   * stayed off it again by more than its radius (`offPlaceMaxS`). Only while the place is still in the column (not
   * going over to its spot), the column is on its way and the member is not cut off.
   */
  formUpS: number;
  offPlaceMaxS: number;
  /** Since the last order: the most columns on their way at once, and the units that had no column from the start (they walk to their spots alone). */
  columns: number;
  aloneUnits: number;
  /** Gathering: from the last order until no column stands gathering any more (0: none gathered), and the units of those columns. */
  gatherS: number;
  gatherUnits: number;
  /** Since the last order, the furthest a unit went away from its spot: the most its straight distance to the spot was above what it was at the order, in cells. A fast unit that walks back to meet the slow ones counts by how far back. */
  walkBackMax: number;
  /** Since the last order: units that left their column to walk alone while its probe was still short of the goal (left behind, or cut off for good). */
  leftBehind: number;
  /** The longest a unit stood waiting at the entry of an opening (`OpeningMetrics.waitMaxS`, the most of all openings). */
  entryWaitMaxS: number;
  /**
   * Units held up on their own way: a unit walking to its spot on its own, more than `HELD_FAR` cells from it, that
   * stays within `HELD_STAY` cells of one point (it stands or shuffles on the spot, though nothing but its own side
   * is in its way). The longest any unit did, in seconds, and unit-seconds of it beyond the first `HELD_FROM`
   * seconds.
   */
  heldMaxS: number;
  heldUnitS: number;
  /**
   * Milling (a merry-go-round): units that, marching or walking to their spots, walked more than `MILL_WALK` within
   * `MILL_SPAN` samples and ended less than `MILL_NET` of that from where they were (to and fro, or round in a
   * circle); the units that ever did, and unit-seconds of it. Not within that time of an order: turning about for it
   * is the order's doing.
   */
  millUnits: number;
  millUnitS: number;
  /** The least `OpeningMetrics.share` of the openings that at least half the units went through (1 with no such opening): how near its checked capacity the column filed through. */
  openShareMin: number;
  /**
   * Openings side by side: how many of the scenario's openings at least 5% of the units went through (`openingsUsed`),
   * and the share of the units that went through another opening than the one most of them took (`openSideShare`).
   * Openings within the column's width are used together, the wall between them lying under the lane; one opening
   * alone is used where the others are further away.
   */
  openingsUsed: number;
  openSideShare: number;
  openings: OpeningMetrics[];
  /**
   * The unit classes at the openings, while on their way (marching or walking, not standing on their spots). Every
   * class funnels as densely as it stands and files through at an even speed, whatever its body and its full speed:
   * - `funnelLoose`: of the loosest class, the mean distance from a unit within `FUNNEL` cells of an opening (or in
   *   it) to its four nearest units of the class ÷ the class's spacing in the formation (about 1.05 for a block in
   *   the open, its edges counted; 0 with no opening).
   * - `gatePaceMean`: of the fastest class through, the mean speed of its units inside the openings ÷ the march pace.
   * - `gatePaceMax`: the top speed of any unit inside an opening ÷ the march pace.
   * - `gateFastShare`: the share of all unit-steps inside the openings faster than 2.1 times the march pace.
   * `classesAtOpenings` has them per unit class.
   */
  funnelLoose: number;
  gatePaceMean: number;
  gatePaceMax: number;
  gateFastShare: number;
  classesAtOpenings: ClassAtOpenings[];
  /** Mean milliseconds per simulation step (this machine, the unit simulation only), and the costliest single step. */
  msPerTick: number;
  msPerTickMax: number;
  /** Hash of every unit's position at every step: equal on two runs when the run is deterministic. */
  checksum: number;
}

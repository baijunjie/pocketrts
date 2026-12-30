/**
 * Column march: the column's layout. The whole group marches as one continuous column: every place is laid out along
 * the trail in one flow order (block by block from the front, the ranks of a block in rows of the files it marches
 * in), each row at the file count the way has where that row falls, down to single file, so the column is as long as
 * its members stand and no rank is ever treated as partly through a narrow place.
 */
import { smooth } from '@pocketrts/determinism';
import type { March, MarchRules } from './marchTypes.js';
import { blockRank, edge, frontReach, groups, lineOver, rankBehind, zip } from './marchFlow.js';
import { PARTS, PRESS_ALL, PRESS_MOST, TP, fileAlignment, parallelSpan, partsAt, passage, trailAt, unparted } from './marchTrail.js';

/**
 * The fractional numbers the layout passes between its functions. They are fields of one object, not module-level
 * variables: an engine may box a fractional number anew each time a module-level variable is set (V8 in Node 22
 * does), and the layout sets these thousands of times a step, which made it the bulk of the garbage a step leaves.
 * For the same reason the functions the layout calls most often in its inner loops (`parts`, `ease`)
 * take their fractional arguments and give their fractional results here: an engine that does not inline a call
 * boxes each fractional number passed to it or returned by it.
 */
const NUM = {
  /** Set by `fileAt`: how wide the row's centres stand. */
  WIDE: 0,
  /** Set by `fit`: the file pitch in spacings, and the pitch the files are counted at. */
  PITCH: 1,
  UNIT: 1,
  /** Set by `seat`: the point of the scratch the place stands at, and the stretch of flow it takes. */
  TAU: 0,
  LEN: 1,
  /** The spacing and look-ahead of the block being laid out, and the column's marching width. */
  BLOCK_SP: 1,
  BLOCK_REACH: 0,
  BLOCK_W: 1,
  /** The closest the files of the block being laid out may stand where every other one of them drops back into the gaps between the rows (`least`). */
  BLOCK_LEAST: 1,
  /** The factor on members' speed this step (the ground's `speedScale` and `headingScale`), for `lay`. */
  SCALE: 1,
  /** For the table of `way` (`WAY_L` and the others): how far behind the probe it starts, and the trail between its points. */
  WAY_BASE: 0,
  WAY_STEP: 1,
  /** Result of `way`: the room for centres, and how much the way narrows or widens per unit of trail. */
  WAY_ROOM: 0,
  WAY_TILT: 0,
  /** Set by `ease`: the room the row keeps its files by (from `EASE_A` to `EASE_B` across the trail) and the room its places have (`EASE_LO` to `EASE_HI`). */
  EASE_A: 0,
  EASE_B: 0,
  EASE_LO: 0,
  EASE_HI: 0,
  /** Set by `ease`: how far the row laid out by that room reaches past the room its places have, both ends together. */
  EASE_C: 0,
  /** Set by `squeeze`: how far the place drops back along the trail. */
  PRESS_BACK: 0,
  /** For `lay`: what `peak` gave for the row it was last taken for (`PEAK_AT`). */
  PEAK: 0,
  /** For `squeeze`: where the row reaches by the room it keeps its files by, and the share of their pitch the files that give way keep. */
  PRESS_XA: 0,
  PRESS_XB: 0,
  PRESS_RHO: 1,
  /** Set by `far`. */
  FAR: 0,
  /** Arguments of `parts` (see there) and what it returns. */
  P_LO: 0,
  P_HI: 0,
  P_SP: 1,
  P_RAD: 0,
  P_WHOLE: 0,
  /** Span available for parallel streams, set once per layout. */
  P_FREE: 0,
  /** Arguments of `ease` (see there). */
  E_L: 0,
  E_R: 0,
  E_EL: 0,
  E_ER: 0,
  E_SP: 1,
  E_OPEN: 0,
};

/**
 * The lateral offset, from the middle of its row, of file c of n (the t-th in zip order) where k files fit side by
 * side (a real number: the room for centres ÷ the file pitch `sp`, plus one). Sets `WIDE`, how wide the row's
 * centres stand there: all the room.
 *
 * With lo files side by side (a size of line, `lineOver`) and room for fewer than the next size m, every file of the
 * lo is two of the m running together, the second of them behind the first (`seat`). The m files stand evenly over
 * the room, every other one dropped back: neighbours across the way are then two file pitches apart and those
 * between them stand in the gaps, so the row takes all the width it has and its places stay a spacing apart, as
 * they are in the open. Where that would bring the files of the first half nearer than a spacing (room for less
 * than half a file more than lo), they stand a spacing apart and the second half beside its mates by what is left.
 * The files left over above the groups (m not twice lo) stand between their group's file and their own instead.
 */
function fileAt(c: number, t: number, n: number, k: number, sp: number): number {
  NUM.WIDE = 0;
  if (k <= 1 || n < 2) return 0;
  if (k >= n) {
    NUM.WIDE = sp * (n - 1);
    return sp * c - NUM.WIDE / 2;
  }
  const o = groups(n);
  let lo = 1, m = lineOver(1, o), file = 0;
  // (below the groups the low bits of t tell which of the lo files, from the left)
  for (; m <= k; lo = m, m = lineOver(lo, o), t >>= 1) file = (file << 1) | (t & 1);
  if (lo >= o) file = Math.floor((c * lo) / n);
  const own = m >= o ? Math.floor((c * m) / n) : (file << 1) | (t & 1);
  NUM.WIDE = sp * (k - 1);
  if (m < lo << 1) return sp * (file + ((k - lo) / (m - lo)) * (own - file)) - NUM.WIDE / 2;
  const even = (k - 1) / (m - 1), side = k - lo < even ? k - lo : even;
  return sp * (file * (even > 0.5 ? 2 * even : 1) + (own - 2 * file) * side) - NUM.WIDE / 2;
}

/**
 * How far behind its mate a place must stand where two files run together, in spacings (1 in one file, 0 side by
 * side), with the two `apart` file pitches apart sideways, the file pitch `pitch` spacings: what keeps the two a
 * spacing apart.
 */
function stagger(apart: number, pitch: number): number {
  const a = apart * pitch;
  return a <= 0 ? 1 : a < 1 ? Math.sqrt(1 - a * a) : 0;
}

/**
 * How far behind the first half of a line of m files its second half stands where k files fit side by side, in
 * spacings (`stagger`), the first half being lo files and the file pitch `pitch` spacings: by how far apart sideways
 * `fileAt` has a place of the second half and its nearest neighbour of the first.
 */
function drop(k: number, lo: number, m: number, pitch: number): number {
  if (k >= m) return 0;
  if (m < lo << 1) return stagger((k - lo) / (m - lo), pitch);
  const even = (k - 1) / (m - 1);
  return stagger(k - lo < even ? k - lo : even, pitch);
}

/**
 * How many files fit side by side in `room` for centres where the way slants by `tilt`, for a row of K files whose
 * members stand `sp` apart and may close up to `tight` (a real number: one file and as many more as the room holds
 * file pitches). Sets `UNIT`, the pitch the files are counted at, and `PITCH`, the file pitch there in spacings.
 *
 * A row that lacks a little room closes up sideways: its K files fit as long as they have `tight` each. A row that
 * lacks more gives up files, and its places then keep the spacing they have in the open: the files are counted at
 * `sp`, the block narrower and longer but no denser. The pitch they are counted at goes from `tight` to `sp` over
 * the first file's worth of room the row lacks. The slant of the way comes in over the same stretch: the pitch is
 * √(1 + tilt²) of that (see `layout`), but 1 where the row's K files fit, as on the stretches where the column forms
 * up and deploys, where a block is taken as a whole.
 */
function fit(room: number, tilt: number, tight: number, sp: number, K: number): number {
  const files = room / tight + 1;
  if (files >= K) {
    NUM.UNIT = tight;
    NUM.PITCH = 1;
    return files;
  }
  const lack = K - files, w = lack < 1 ? lack : 1;
  NUM.UNIT = tight + (sp - tight) * w;
  NUM.PITCH = 1 + (Math.sqrt(1 + tilt * tilt) - 1) * w;
  return room / (NUM.UNIT * NUM.PITCH) + 1;
}

/**
 * Where a place of a row of K files stands along the trail: the place at `at` in the block's scratch (`FLOWS`,
 * `ROOMS`, `TILTS`, which hold the flow, the room and the slant of the way for every place of the block up to this
 * one), the u-th of its row in zip order, the row's first place at `base`. Sets `TAU`, the point of the scratch it
 * stands at (between the head of its row and `at`), and `LEN`, the stretch of flow the place itself takes, in
 * spacings (1 in single file, 1 ÷ m in m files side by side: m such places make a line).
 *
 * The row is lines within lines: of K, and within those of the powers of two below K down to single places. The
 * places of a line of m stand level where m files fit; where fewer fit, its two halves run together, the places of
 * the second `stagger` behind their mates in the first and the next line that much further back, each half laid
 * out the same way in turn. How far behind goes by three things, whichever asks for most:
 * - the room where the flow has got to at the place itself (it stands no further back than that);
 * - the way ahead of the head of its line, the less the further ahead (at least LOOK spacings of look-ahead), so that the places drop
 *   back gradually before the line reaches a narrower stretch. All the places of a line go by the same, and agree on
 *   how they stand to each other;
 * - the way behind the place, the less the further behind, so that they close up gradually after it too.
 * A place thus never moves back or forward abruptly, and nothing is given up where the way keeps its width.
 */
function seat(g: March, M: MarchRules, rad: number, d: number, tight: number, sp: number, at: number, u: number, base: number, K: number, room: number, tilt: number, behind: number): void {
  if (K === 1) {
    NUM.TAU = at;
    NUM.LEN = 1;
    return;
  }
  const own = fit(room, tilt, tight, sp, K), pitchOwn = NUM.PITCH;
  let tau = at, len = 1;
  // All levels stay abreast behind the place if even the full row fits throughout.
  const start = FLOWS[at] + behind, end = start + ((BEHIND - 1) * LOOK * d) / BEHIND;
  const samples = own >= K && rowFits(g, M, start, end, rad, tight, K) ? 1 : BEHIND;
  for (let j = 1; j < samples; j++) {
    way(g, M, start + (j * LOOK * d) / BEHIND, rad);
    BEHIND_K[j] = fit(NUM.WAY_ROOM, NUM.WAY_TILT, tight, sp, K);
    BEHIND_PITCH[j] = NUM.PITCH;
  }
  const o = groups(K);
  // (the levels whose lines share their head look ahead from the same point: the way there is read once per call)
  let scanned = -1, scans = 0;
  for (let lo = 1, m = 1, level = 0; lo < K; lo = m, level++) {
    m = lineOver(lo, o);
    const head = base + m * Math.floor(u / m);
    if (AHEAD_ROW[level] !== head || AHEAD_BEHIND[level] !== behind) {
      AHEAD_ROW[level] = head;
      AHEAD_BEHIND[level] = behind;
      let most = 0;
      const reach = NUM.BLOCK_REACH;
      if (head !== scanned) {
        // Use the same cross-section for obstacles and room even when the wings look farther
        // ahead than the table. The head on the next level can be earlier than the last one.
        const start = FLOWS[head] + behind;
        const first = start - (Math.ceil(reach / NUM.WAY_STEP) - 1) * NUM.WAY_STEP;
        extendWay(g, first);
        scanned = head;
        scans = 0;
        if (!rowFits(g, M, start - reach, start, rad, tight, K)) {
          for (let far = 0; far < reach; far += NUM.WAY_STEP) {
            way(g, M, start - far, rad);
            if (scans === SCAN_K.length) {
              const grow = (t: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => {
                const to = new Float64Array(scans * 2);
                to.set(t);
                return to;
              };
              SCAN_K = grow(SCAN_K);
              SCAN_PITCH = grow(SCAN_PITCH);
            }
            SCAN_K[scans] = fit(NUM.WAY_ROOM, NUM.WAY_TILT, tight, sp, K);
            SCAN_PITCH[scans++] = NUM.PITCH;
          }
        }
      }
      let s = 0;
      for (let far = 0; s < scans; far += NUM.WAY_STEP, s++) {
        const k = SCAN_K[s];
        if (k >= m) continue;
        const need = drop(k, lo, m, SCAN_PITCH[s]) * (1 - far / reach);
        if (need > most) most = need;
      }
      AHEAD[level] = most;
    }
    let back = drop(own, lo, m, pitchOwn);
    if (AHEAD[level] > back) back = AHEAD[level];
    for (let j = 1; j < samples; j++) {
      if (BEHIND_K[j] >= m) continue;
      const need = drop(BEHIND_K[j], lo, m, BEHIND_PITCH[j]) * (1 - j / BEHIND);
      if (need > back) back = need;
    }
    BACKS[level] = back;
    // How deep the line is, in depths of its first half. Its second half stands `back` of one behind the first, in
    // the gaps between its files, and the next line as far behind that again, in the files of the first: twice
    // `back`, and no less than the one depth a file needs from place to place. So a line no narrower than its files
    // need in the gaps of each other is no deeper than in the open, and a row that lacks room draws out only by what
    // it lacks: its places keep their spacing. Where the second part is the files left over (m not twice lo), what
    // it adds to the one depth is only as deep as its own places stand (`prefix`). The depth does not change while
    // the second half stands less than half a depth back: `stagger` falls steeply to nothing there, and a depth that
    // followed it would move everything behind by a little each time a place passed that point
    const deep = back <= 0.5 ? 1 : m < lo << 1 ? 1 + (2 * back - 1) * prefix(m - lo, lo, level - 1) : 2 * back;
    const each = deep / m, share = (back * m) / (lo * deep);
    tau = head * (1 - share) + tau * share;
    len *= lo * each;
  }
  NUM.TAU = tau;
  NUM.LEN = len;
}

/**
 * For `seat`: how deep the first n places of a line of `size` stand, as a share of the whole line's depth, the line
 * laid out by the levels up to `level` (the one whose lines are `size` long, a power of two) with the staggers in
 * `BACKS`.
 */
function prefix(n: number, size: number, level: number): number {
  if (n >= size || level < 0) return 1;
  const h = size >> 1, back = BACKS[level], deep = back > 0.5 ? 2 * back : 1;
  if (n <= h) return prefix(n, h, level - 1) / deep;
  const to = (back + prefix(n - h, h, level - 1)) / deep;
  return to < 1 ? to : 1;
}

/** A place that the layout has further back by less than this many row spacings stands where it is instead of moving back (see `lay`). */
const STAND = 3;
/** The share of its last step along the trail a place keeps where the layout would have it stand at once, and of `slack` it may be ahead of the layout for it (see `lay`). */
const EASE = 0.6;
/** Scratch for `seat`, per size of line: how far behind its first half the second stands. */
const BACKS = new Float64Array(32);
/** How many spacings ahead of a line, and behind a place, a narrower way tells on how the places stand (see `seat`). */
const LOOK = 2.5;

/**
 * Forward reach of the row, in world units. Start closing up earlier across a wide front: for a
 * sideways span s, allow enough advance to shift one spacing d sideways on an arc of radius s.
 * Its forward projection is √(s² − (s − d)²). Count only the wings that this row reaches.
 */
function rowReach(g: March, bk: number): number {
  const r = blockRank(g, bk), d = g.rowD[r];
  const span = Math.min(NUM.P_FREE, (g.blockK[bk] - 1) * g.rowSp[r]);
  return Math.sqrt(Math.max((LOOK * d) ** 2, d * (2 * span - d)));
}

/** Scratch for `seat`: the files that fit and the file pitch at BEHIND points behind the place. */
const BEHIND = 4, BEHIND_K = new Float64Array(BEHIND), BEHIND_PITCH = new Float64Array(BEHIND);
/** Scratch for `seat`, per size of line: the head of the line last looked ahead from and how far behind the flow, and what was found. */
const AHEAD_ROW = new Int32Array(32), AHEAD_BEHIND = new Float64Array(32), AHEAD = new Float64Array(32);
/** Scratch for `seat`: the files that fit and the file pitch at each point looked ahead from the head of a line. */
let SCAN_K = new Float64Array(16), SCAN_PITCH = new Float64Array(16);
/**
 * The parts a row of K files a spacing `sp` apart stands in at a point of the trail where its ranks part round
 * obstacles (those in `PARTS`), with room for its places' middles from `lo` to `hi` across the trail and each of
 * them keeping `rad` from an obstacle: into `PART_N` parts, from the left, each with its room (`PART_LO` to
 * `PART_HI`) and its files (from `PART_FROM` of the part up to that of the next). Returns the room the row has as
 * a whole. Files marching in depth keep together at the pace of the most pressed part. Files still abreast can
 * make use of the spare room in parallel parts, up to the number of files actually going through each.
 *
 * Every file goes by the side of an obstacle that is the shorter way round for it from where its place stands
 * (`ROW_T`, the row's places as last laid out; before the column was ever laid out, where the file stands in the
 * open with its row centred on the trail): left of the obstacle's parting offset on the left, right of it on the
 * right (of the nearest edge of the stretch the obstacle covers there, where the offset lies beside it). A place that has an obstacle beside it is on one side of it, so it stays on that side all the way past. So an
 * obstacle no file has to pass on the far side of leaves the row whole, which moves over or draws in beside it as
 * beside the edge of the way; one that files pass on both sides parts the row, and each part is a block of its
 * own, with the row's spacing, in the room it has. Where there is no room between two obstacles, or between one and
 * the edge of the way, they count as one.
 *
 * `lo`, `hi`, `sp` and `rad` are passed in `NUM.P_LO`, `NUM.P_HI`, `NUM.P_SP` and `NUM.P_RAD`; the room as a whole
 * is returned in `NUM.P_WHOLE`.
 */
function parts(K: number): void {
  const sp = NUM.P_SP, rad = NUM.P_RAD;
  let ahead = Infinity, n = 0, from = NUM.P_LO, hi = NUM.P_HI, first = 0;
  PART_FROM[0] = 0;
  // (the outermost part on the far side of an obstacle has the room the ground has there, whatever the column's own
  // way is wide: it goes round by itself)
  const last = PARTS.n - 1;
  // (only beyond an obstacle that reaches into the row's room: one that lies behind what bounds the room is nothing to the row)
  if (last >= 0 && PARTS.far[0] < 0 && PARTS.b[0] > from && PARTS.far[0] + rad < from) from = PARTS.far[0] + rad;
  if (last >= 0 && PARTS.far[last] > 0 && PARTS.a[last] < hi && PARTS.far[last] - rad > hi) hi = PARTS.far[last] - rad;
  for (let i = 0; i < PARTS.n; i++) {
    // (keeping off it by no more than it is wide: where it opens from nothing, so does the room it takes)
    const pad = PARTS.b[i] - PARTS.a[i] < rad ? PARTS.b[i] - PARTS.a[i] : rad, a = PARTS.a[i] - pad, b = PARTS.b[i] + pad;
    if (b <= from) continue;
    if (a >= hi) break;
    if (a < from) {
      // (no room on its near side: it is part of what bounds the part on that side, and parts no files)
      from = b;
      ahead = PARTS.ahead[i];
      continue;
    }
    let c = 0;
    // (by the parting offset, or by the edge of the stretch the obstacle covers here that is nearest it where it lies
    // beside the stretch: a part that stands over beside one obstacle may stand beyond the parting offset of the next
    // and is still on the near side of that one, and a file being led over to the far side counts as on it)
    const middle = PARTS.m[i] < PARTS.a[i] ? PARTS.a[i] : PARTS.m[i] > PARTS.b[i] ? PARTS.b[i] : PARTS.m[i];
    if (ROW_N === K) c = below(middle);
    else c = Math.ceil(PARTS.m[i] / sp + (K - 1) / 2 - 1e-9);
    c = c < first ? first : c > K ? K : c;
    PART_LO[n] = from;
    PART_HI[n] = a;
    PART_AHEAD[n] = Math.min(ahead, PARTS.ahead[i]);
    ahead = PARTS.ahead[i];
    PART_FROM[++n] = first = c;
    from = b;
  }
  if (from <= hi || n === 0) {
    PART_LO[n] = from;
    PART_HI[n] = hi;
    PART_AHEAD[n] = ahead === Infinity ? 0 : ahead;
    n++;
  }
  PART_FROM[n] = K;
  PART_N = n;
  let least = Infinity, available = 0;
  for (let j = 0; j < n; j++) {
    const files = PART_FROM[j + 1] - PART_FROM[j], room = PART_HI[j] - PART_LO[j];
    if (files <= 0) continue;
    const k = ((room > 0 ? room : 0) / sp + 1) / files;
    if (k < least) least = k;
    // A spare file in one stream cannot take someone else's place in a different stream.
    available += Math.min(files, k * files);
  }
  NUM.P_WHOLE = least === Infinity ? 0 : (least * K - 1) * sp;
  if (least < 1 && NUM.P_FREE > 0) NUM.P_WHOLE = Math.min((available - 1) * sp, NUM.P_WHOLE + NUM.P_FREE);
}

/** How far across the trail a place may move per unit it moves along it (see `lay`). */
const GLIDE = 0.75;
/** Set by `parts`. */
let PART_N = 0;
/** Distance to the nearer obstacle bounding each part, zero past the approach. */
const PART_AHEAD = new Float64Array(16);
const PART_LO = new Float64Array(16), PART_HI = new Float64Array(16), PART_FROM = new Int32Array(17);
/** The files of the block being laid out, for `way` (its spacing: `NUM.BLOCK_SP`). */
let BLOCK_K = 1;

/** The part containing all occupied files, or -1 when they span separate paths. */
function singlePart(K: number, count: number): number {
  // The last row fills the centre first, leaving any odd spare file on the left.
  const first = Math.ceil((K - count) / 2);
  for (let q = 0; q < PART_N; q++) {
    if (PART_FROM[q + 1] > first) return PART_FROM[q + 1] >= first + count ? q : -1;
  }
  return -1;
}

/** For `parts`: how far across the trail each place of the row being laid out stood when the column was last laid out (`ROW_N` of them; 0: not known), and the row they are of. */
let ROW_T = new Float64Array(64), ROW_N = 0, ROW_AT = -1;
/** `ROW_T` sorted, its NaNs (left of nothing) left out: `ROW_SN` of them. */
let ROW_S = new Float64Array(64), ROW_SN = 0;

/** For `parts`: how many places of `ROW_T` stand left of offset t (a binary search of `ROW_S`). */
function below(t: number): number {
  let lo = 0, hi = ROW_SN;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ROW_S[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Scratch for `layout`: where the flow had got to at each place of the block being laid out, and the room and the slant of the way there. */
let FLOWS = new Float64Array(64), ROOMS = new Float64Array(64), TILTS = new Float64Array(64);
/** And whether that room allows for an end of the row giving way alone (`ease`). */
let EASED = new Uint8Array(64);

/**
 * How far the column still stands as it formed up at the point `b` behind the probe: 1 where it formed up in its
 * formation (the trail up to `odoWide`), 0 from where it has narrowed to the marching width, `rin` further on, and
 * all along a column that formed up folded.
 */
function formed(g: March, b: number, rin: number): number {
  const odo = g.odo - b - g.odoWide;
  return odo <= 0 ? 1 : odo >= rin ? 0 : 1 - odo / rin;
}

/** How far a place going over to its member's spot moves across its way per unit it moves on (see `lay`). */
const GO_SLOPE = 0.5;
/** With a narrow place before the goal, a place goes over to its spot over this share of the way from the narrow place to its rank's line, the part nearest the line. */
const GO_HOLD = 0.6;
/** And over no less than this share of the stretch it would go over in the open: twice as steeply at the most. */
const GO_STEEP = 0.5;
/** The least room, in files, over which a rank deploys (see `deployed`). */
const DEPLOY_OVER = 4;
/**
 * How many files the way gives a run of the block of K files that begins with rank r at the marching width (which
 * may be more than the block's marching files take).
 */
function widthFiles(g: March, r: number, K: number): number {
  const base = (g.width + 2 * (g.open - g.wide) - 2 * edge(g, r)) / g.rowSp[r] + 1;
  return base < K ? K : base;
}

/**
 * How far a run of `n` members of a rank of `all`, of the block of K files that begins with rank r, stands deployed
 * with its head `b` behind the probe: 0 in its marching files, 1 side by side as in the formation, by the room there
 * is for all of its rank (at its head and `reach` behind it, where its last row would be), between what the marching
 * width gives and what the formation takes.
 */
function deployed(g: March, M: MarchRules, r: number, K: number, n: number, all: number, reach: number, b: number): number {
  const sp = g.rowSp[r];
  if (K >= n && n >= all) return 0;
  n = all;
  // (the room of the way as a whole: a rank deploying is not laid out in parts)
  WAY_WHOLE = true;
  way(g, M, b, edge(g, r));
  let room = NUM.WAY_ROOM;
  way(g, M, b + reach, edge(g, r));
  WAY_WHOLE = false;
  if (NUM.WAY_ROOM < room) room = NUM.WAY_ROOM;
  const base = widthFiles(g, r, K);
  if (base >= n) return 0;
  // (a rank only a little wider than its marching files takes a few files' more room to deploy, where the formation
  // has that much: over less it would close its rows up all at once, and everything behind it would have to race)
  let over = n - base;
  if (over < DEPLOY_OVER) {
    const most = (g.wide + 2 * (g.open - g.wide) - 2 * edge(g, r)) / sp + 1 - base;
    over = most < DEPLOY_OVER ? (most > over ? most : over) : DEPLOY_OVER;
  }
  const w = (room / sp + 1 - base) / over;
  return w < 0 ? 0 : w < 1 ? w : 1;
}

/** In a tight return the inside files bunch up and the outer files
 * have further to walk. Give back the open-ground gaps gradually as
 * the headings on the two sides of the rank turn away from each other. */
function closeAtBend(g: March, M: MarchRules, b: number): number {
  const span = 1.25 * g.width;
  trailAt(g, M, b + span);
  const hx = TP.hx, hy = TP.hy;
  trailAt(g, M, Math.max(0, b - span));
  return smooth(-(hx * TP.hx + hy * TP.hy));
}

/**
 * Lay the column out with the front rank `g.lead` behind the probe: every place's position goes to the march
 * (`mB`, `mT`, `mX`, `mY`, …), with the column's rear, how far it is squeezed, and (with `dt` > 0) each place's
 * velocity since the last layout.
 *
 * The places are taken in flow order (`flowOrder`): block by block from the front, each block in rows of the files
 * it marches in, a row through its files in zip order, so that wherever neighbouring files run together their
 * members fall in alternately. The flow is a distance along the trail: it starts at the head of the block and moves
 * on, place by place, by the stretch of trail each place takes where the flow has got to (`seat`): a spacing ÷ the
 * files side by side there. So a row at the marching width is a straight line a spacing deep, a block of n places
 * ⌈n ÷ K⌉ of them, and where the way is narrower the rows draw out, down to single file, the column as long as its
 * places then stand. The next block begins a spacing behind the rearmost place of the one before.
 *
 * - **Along the trail** a place stands where the flow had got to at the head of its line (`seat`).
 * - **Across the way** it stands in its file, the files as far apart as the room where the place stands lets them
 *   be, up to a spacing (`fileAt`), the row moved over only as far as the room on each side asks. Where the way
 *   narrows or widens the files slant, and a place behind another is that much nearer to it sideways than the two
 *   files are at one point of the trail: the files stand √(1 + slant²) spacings apart there.
 * - **Where the column forms up and where it deploys** the way is wider than the marching width, and each rank
 *   stands as far deployed as there is room for all of it where it stands (`deployed`): its files fan out to their
 *   places in the formation. Where it formed up its rows are also closed up on its first, and the rank behind it in
 *   the block stands a row spacing behind it by as much. The ranks never stand apart on the march.
 * - **At the goal** no place goes further than its rank's line in the formation: the ranks come up one after the
 *   other, the front rank first, and each place goes over to its member's spot on the way (see `lay`).
 *
 * The front rank's speed follows from this (`g.squeeze`): what passes any point of the trail in a given time is the
 * same number of places, so a place moves on as much faster than the head of its block as it takes a longer stretch
 * of trail, and the head of a block as fast as the rear of the block before it. The fastest place may go at full
 * speed, and the front as much slower.
 */
export function layout(g: March, M: MarchRules, dt: number, scale = 1): void {
  NUM.SCALE = scale;
  NUM.P_FREE = parallelSpan(g, M);
  // Every few steps, first with the front rank a little further on, only to see how far along the trail each place
  // moves for it: the place that moves furthest sets the column's squeeze
  const probe = g.probeIn <= 0;
  const step = M.trailStep / 8, to = g.lead - step > g.rec ? -step : step;
  if (probe) {
    if (AHEAD_B.length < g.mB.length) {
      AHEAD_B = new Float64Array(g.mB.length);
      AHEAD_T = new Float64Array(g.mB.length);
      AHEAD_X = new Float64Array(g.mB.length);
      AHEAD_Y = new Float64Array(g.mB.length);
      NOW_X = new Float64Array(g.mB.length);
      NOW_Y = new Float64Array(g.mB.length);
      NOW_B = new Float64Array(g.mB.length);
    }
    lay(g, M, dt, g.lead + to, false);
  }
  MEASURE = probe;
  g.split = false;
  g.splitLag = undefined;
  lay(g, M, dt, g.lead, true);
  g.probeIn = probe ? PROBE_EVERY - 1 : g.probeIn - 1;
  if (!probe) return;
  // Per place, how many times further than the front rank it moves: along the trail and across it, and in all (a
  // place turning with a bend sweeps further on the outside). The front rank may go as fast as lets the most pressed
  // place move at its rank's full speed
  let most = 0, flow = Infinity, along = Infinity;
  for (let u = 0; u < g.runs; u++) {
    const top = g.runRun[u] * step;
    for (let i = g.runAt[u], end = i + g.runN[u]; i < end; i++) {
      // (a place that stands in the forecast has none, NaN: it moves nowhere, however much further back the layout
      // has it)
      const on = AHEAD_B[i] - NOW_B[i];
      if (!(on * to > 0)) continue;
      const across = AHEAD_T[i] - g.mT[i], m2 = on * on + across * across;
      if (m2 > most) most = m2;
      const dx = AHEAD_X[i] - NOW_X[i], dy = AHEAD_Y[i] - NOW_Y[i], w2 = dx * dx + dy * dy;
      if (m2 > 0 && top < along * Math.sqrt(m2)) along = top / Math.sqrt(m2);
      if (w2 > 0 && top < flow * Math.sqrt(w2)) flow = top / Math.sqrt(w2);
    }
  }
  most = Math.sqrt(most) / step;
  g.squeeze = most > 1 ? most : 1;
  g.flowAlong = along;
  g.flow = flow < along ? flow : along;
}

/** Every how many steps `layout` measures the column's squeeze: it changes slowly, and the measuring costs a second layout. */
const PROBE_EVERY = 3;

/** Scratch for `layout`: how far behind the probe, how far across the trail and where every place stands with the front rank a little further on (`AHEAD_B` NaN for a place that stands there, as it would on this step), and where the layout puts it now. */
let AHEAD_B = new Float64Array(0), AHEAD_T = new Float64Array(0), AHEAD_X = new Float64Array(0), AHEAD_Y = new Float64Array(0);
let NOW_X = new Float64Array(0), NOW_Y = new Float64Array(0), NOW_B = new Float64Array(0);
/** Whether this layout is one whose places are measured against the layout a little further on (the factor on members' speed: `NUM.SCALE`). */
let MEASURE = false;
/** Scratch for `lay`, per slot of the block being laid out: how far the place there still is from where the layout has it. */
let LAGS = new Float64Array(64);
/** Scratch for `lay`, per run of the block being laid out: how far it stands deployed, and how far behind the block's rows. */
let SHARE = new Float64Array(8), BACK = new Float64Array(8);

/**
 * For how many steps a place that stands because the rows ahead drew out (see `lay`) may go on easing to its stand
 * as its own motion has it (`STAND_FREE`), and over how many more what it keeps of its last step dies away
 * (`STAND_FADE`). Its motion alone does not always die away: a place on a way far to one side of the trail, moving
 * over sideways as that way turns, goes on moving along its heading, and would walk on along the trail at its full
 * speed for as long as the way turns, the rows ahead closing up before it and the front rank slowing to a stand for
 * them. Coming to a stand takes a few steps, so half a second leaves it as it is.
 */
const STAND_FREE = 15, STAND_FADE = 15;

/** The first block of the rank class block k belongs to. */
function groupFirst(g: March, k: number): number {
  const c = g.rowClass[blockRank(g, k)];
  while (k > 0 && g.rowClass[blockRank(g, k - 1)] === c) k--;
  return k;
}

/**
 * Extra depth per place in the row's stagger order. A long rank can lose several files
 * at once in a bend. Changing the number of rows in whole steps would send everyone
 * behind it backwards. Instead average the extra rows needed over the approaching and
 * departing files, giving most weight to the room here. Loose ranks spend spare space
 * before drawing out, leaving a fifth of a row for the outer files to steer.
 */
function staggerStep(g: March, M: MarchRules, from: number, rad: number, K: number, sp: number, d: number, diameter: number): number {
  const pitch = Math.min(sp, 1.25 * diameter), loose = pitch < sp;
  // A tight rank starts folding up to half a frontage ahead. A loose one
  // has space between neighbours to absorb a short pinch locally.
  const reach = Math.max(3 * d, loose ? Math.min(K * sp / 3, g.width / 6) : Math.min(K * sp / 2, g.width / 3));
  let sum = 0, weight = 0;
  const steps = Math.floor(reach / M.trailStep);
  extendWay(g, from - steps * M.trailStep);
  for (let k = -steps; k <= steps; k++) {
    const a = k * M.trailStep;
    way(g, M, from + a, rad);
    const w = 1 - Math.abs(a) / reach;
    // Loose files share the available capacity. Tight files must allow
    // depth for the extra rows at each cross-section, even a short one.
    sum += w * (loose ? Math.min(K, NUM.WAY_ROOM / pitch + 1) : Math.max(0, K * pitch / (NUM.WAY_ROOM + pitch) - 1));
    weight += w;
  }
  const rows = loose ? Math.max(0, K * weight / sum - 1) : sum / weight;
  return 1.2 * d * (pitch / sp) * rows / (K - 1);
}

/** Lay the column out with the front rank `lead` behind the probe: into the march with `real`, else only how far behind the probe and how far across the trail each place stands, into `AHEAD_B` and `AHEAD_T`. */
function lay(g: March, M: MarchRules, dt: number, lead: number, real: boolean): void {
  const clear = { first: 0, last: -1 };
  const { mB, mT, mX, mY, mHx, mHy, mCx, mCy, mHalf, mVx, mVy, mLat, order, flowAt, flowFile } = g;
  const per = dt > 0 && g.laid ? 1 / dt : 0;
  const alignment = fileAlignment(g);
  const launch = g.departure;
  const travel = launch ? Math.max(0, g.odo - lead - launch.start) : 0;
  const blend = launch && !(launch.places && g.pDone && lead <= 0) ? Math.max(0, 1 - travel / launch.length) : 0;
  const aligned = launch?.places && blend > 0 ? launch.scale : 1;
  if (real && launch && !blend) g.departure = undefined;
  let rearAll = lead, vMax = 0, lagBlock = 0, drawn = 0;
  // How much further behind the probe a place stands than on the last step without having moved back along the
  // trail: as far as the probe has walked since. A place does not move back by a little (`slack`): where the room
  // changes among rocks the rows of a block ahead grow longer and shorter by as much, and everything behind them
  // would rock back and forth with them. Moved back by more (the ranks ahead drawing out as they come up to their
  // lines), it stands where the layout has it
  // (the forecast has the front rank `shift` further behind the probe, less than nothing when it is further on, and
  // a place stands in it as it would on this step, where it is now: the places behind it are then laid from the same
  // rear in both, and compare)
  const slack = M.trailStep / 8, walked = per > 0 ? g.odo - g.laidOdo + slack * 1e-9 : Infinity;
  const grow = real ? walked : Infinity, shift = lead - g.lead;
  // (its points on the trail's own, and halfway between: the widths run straight from one point of the trail to the next)
  WAY_G = g;
  WAY_M = M;
  NUM.WAY_STEP = M.trailStep / 2;
  // (from a little ahead of the front rank: the lines look ahead)
  // (winding up, the front rank stands and only the ranks behind come up: the points stay where they are, for the
  // look a little further on as well, or that look would see every place move by as much as the points do)
  NUM.WAY_BASE = g.rec + Math.floor(((g.tail ? g.lead : lead) - g.rec) / NUM.WAY_STEP) * NUM.WAY_STEP;
  // Reserve the ordinary look-ahead. A line reaching further extends the table at its head.
  for (let far = 0; far < 8 && NUM.WAY_BASE - NUM.WAY_STEP >= g.rec; far++) NUM.WAY_BASE -= NUM.WAY_STEP;
  WAY_HAVE = 0;
  // Where the block being laid out begins; and of the blocks of one rank class (its unit classes, one behind the
  // other) where the first began, the rearmost place so far, and how far the block before stands formed up
  let from = lead - g.past, groupFrom = from, groupRear = from, groupFormed = 0;
  const line0 = rankBehind(g, 0, false) + frontReach(g), rin = (g.wide - g.width) / 2 / M.narrowIn;
  // The stretch before its rank's line over which a place goes over to its member's spot: as long as the formation is
  // deep or wide, whichever is more
  const over = g.deploy > g.wide ? g.deploy : g.wide;
  for (let bk = 0; bk < g.blocks; bk++) {
    const r = blockRank(g, bk), u0 = g.blockRun[bk];
    const sp = g.rowSp[r], d = g.rowD[r], start = g.blockAt[bk], n = g.blockAt[bk + 1] - start, K = g.blockK[bk], rad = edge(g, r);
    // The block's full rows, and the places in its last row where that is not full
    const full = Math.floor(n / K), more = n - full * K;
    BLOCK_K = K;
    NUM.BLOCK_W = g.width;
    NUM.BLOCK_SP = sp;
    NUM.BLOCK_REACH = rowReach(g, bk);
    NUM.BLOCK_LEAST = least(2 * g.rowRad[r] + (sp - 2 * g.rowRad[r]) / 4, d);
    ROW_N = 0;
    ROW_AT = -1;
    PEAK_AT = -1;
    if (ROW_T.length < K) {
      ROW_T = new Float64Array(2 * K);
      ROW_S = new Float64Array(2 * K);
    }
    // How close files may stand while the way is narrower than they need a spacing apart: their members clear of each
    // other by a quarter of the gap between them
    const diameter = 2 * g.rowRad[r], tight = diameter + (sp - diameter) / 4;
    // Folded ranks already feed a narrower set of files. Only the original
    // files need room for the odd group left after pairing neighbours.
    const uneven = alignment > 0 && groups(K) > 3;
    const folding = g.turnWidth !== undefined && n === K && K > 1;
    const next = bk + 1 < g.blocks ? blockRank(g, bk + 1) : r, space = (d + g.rowD[next]) / 2;
    let step = folding ? staggerStep(g, M, from, rad, K, sp, d, diameter) : 0;
    // A full row gap after the last stagger would split the stream into batches.
    // Spread the body spacing over K intervals (K - 1 inside the row and one
    // to the next). Keep the extra clearance between ranks and the same total
    // depth. Phase this in as the row leaves formation and folds one row deep.
    let shared = 0;
    if (step > 0 && bk + 1 < g.blocks) {
      const body = Math.min(space, g.rowRad[r] + g.rowRad[next]);
      const fold = smooth(Math.min(1, (K - 1) * step / d));
      shared = (1 - formed(g, from, NUM.BLOCK_REACH)) * fold * Math.max(0, (body - step) * (K - 1) / K);
      step += shared / (K - 1);
    }
    const bend = !folding && alignment > 0 && K > 1 && n === K ? alignment * closeAtBend(g, M, from) : 0;
    // The ranks of a block deploy each by the room where it stands (`SHARE`, set once the layout has come to the
    // rank's first place: less than none until then): every place fans out away from the middle towards its offset
    // in the formation, the outer ones further. In the row two ranks share the rank ahead has the outer files and the
    // rank behind the inner ones (`flowOrder`): neither rank's places cross the other's, as long as the rank behind
    // stands no further deployed than the rank ahead.
    // Where the column formed up (`formed`) the ranks stand as they do in the formation, and file out of it: a
    // rank's rows are closed up on its first, and the rank behind stands a row spacing behind the row they share by
    // as much (`BACK`; behind the rank's last row it is a row spacing behind already). At the goal the rows keep
    // their distance instead, and come up one after the other at the pace, each as far as its rank's line in the
    // formation, where it stands
    const ranks = g.blockRun[bk + 1] - u0;
    // How long a stretch before its line a place of the block goes over to its spot on: by how far the outermost
    // place of any of its runs has to go across the way (a run stands to one side of the column's middle where its
    // rank holds other unit classes too)
    let goNeed = 0;
    for (let q = u0; q < u0 + ranks; q++) {
      const side = ((K - 1) * sp) / 2, left = g.mLat[g.runAt[q]] + side, right = g.mLat[g.runAt[q] + g.runN[q] - 1] - side;
      const far = (Math.max(Math.abs(left), Math.abs(right)) + sp / 2) / GO_SLOPE;
      if (far > goNeed) goNeed = far;
    }
    if (SHARE.length < ranks) {
      SHARE = new Float64Array(ranks * 2);
      BACK = new Float64Array(ranks * 2);
    }
    SHARE.fill(-1, 0, ranks);
    // (the runs whose share is known, and the places of the block ahead of the next of them)
    let known = 0, first = 0;
    // How much closer than a row spacing the rows of the rank of the place last laid out are
    let close = 1;
    const slots = Math.ceil(n / K) * K;
    if (FLOWS.length < slots) {
      FLOWS = new Float64Array(slots * 2);
      ROOMS = new Float64Array(slots * 2);
      TILTS = new Float64Array(slots * 2);
      EASED = new Uint8Array(slots * 2);
    }
    AHEAD_ROW.fill(-1);
    if (LAGS.length < slots) LAGS = new Float64Array(slots * 2);
    LAGS.fill(0, 0, slots);
    const lagBefore = lagBlock;
    lagBlock = 0;
    // Where the flow has got to within the block, the rearmost place
    let flow = from, rear = from, stood = from;
    // (and the rearmost of its places that stepped back where an end of their row gave way, counted as far back
    // again: for the files of the block behind that step forward there)
    let rearPress = from;
    NUM.LEN = 0;
    for (let at = 0, j = start; at < slots; at++) {
      if (folding) flow = from + at * step;
      else flow += d * NUM.LEN * close;
      NUM.LEN = 0;
      way(g, M, flow, rad);
      FLOWS[at] = flow;
      ROOMS[at] = NUM.WAY_ROOM;
      EASED[at] = WAY_EASED ? 1 : 0;
      TILTS[at] = NUM.WAY_TILT;
      // (the last row may have fewer places than the block has files)
      if (j >= start + n || flowAt[j] !== at) continue;
      const i = order[j], u = at % K, rank = g.mRank[i], run = g.mRun[i], k = run - u0;
      if (ROW_AT !== at - u) {
        // (the places of its row, where each stood last)
        ROW_AT = at - u;
        ROW_N = 0;
        if (g.laid) {
          let j0 = j;
          while (j0 > start && flowAt[j0 - 1] >= ROW_AT) j0--;
          for (let q = j0; q < start + n && flowAt[q] < ROW_AT + K; q++) ROW_T[ROW_N++] = mT[order[q]];
          // (sorted for `parts`, which counts the places left of each obstacle; a NaN is left of nothing)
          ROW_SN = 0;
          for (let q = 0; q < ROW_N; q++) {
            const t = ROW_T[q];
            if (t !== t) continue;
            let k = ROW_SN++;
            for (; k > 0 && ROW_S[k - 1] > t; k--) ROW_S[k] = ROW_S[k - 1];
            ROW_S[k] = t;
          }
        }
      }
      for (; known <= k; first += g.runN[u0 + known], known++) {
        // (by the room from the run's first row to its last. A whole rank no wider than the block's files has nothing
        // to wait for, and goes with the run before it)
        const q = known, nq = g.runN[u0 + q], all = g.rowN[g.mRank[g.runAt[u0 + q]]], row = Math.floor(first / K);
        if (q === 0) {
          BACK[0] = 0;
          SHARE[0] = deployed(g, M, r, K, nq, all, (Math.ceil(nq / K) - 1) * d, FLOWS[0]);
          continue;
        }
        const before = SHARE[q - 1], c = before * formed(g, FLOWS[row * K] + BACK[q - 1], rin), closed = c * c;
        // (as many ranks behind the run before it as it stands in the formation)
        const back = (g.mRank[g.runAt[u0 + q]] - g.mRank[g.runAt[u0 + q - 1]]) * d * closed;
        const w = nq > K || nq < all ? deployed(g, M, r, K, nq, all, (Math.ceil((first + nq) / K) - row - 1) * d, FLOWS[row * K] + BACK[q - 1] + back) : before;
        // (never further than the run it shares its first row with: deployed further, it would stand in that run's way)
        SHARE[q] = first % K > 0 && w > before ? before : w;
        BACK[q] = BACK[q - 1] + back;
      }
      const back = BACK[k], w = SHARE[k];
      // (a rank that stands behind the block's rows is seated by the way where it stands)
      let room = ROOMS[at], tilt = TILTS[at];
      // (a rank that is deploying stands by the room as it is: only on the march do its blocked places alone give way)
      PRESS_ON = w <= 0;
      if (back > 0 || (!PRESS_ON && EASED[at])) {
        way(g, M, flow + back, rad);
        room = NUM.WAY_ROOM;
        tilt = NUM.WAY_TILT;
      }
      // A last, unpaired file forces another full stagger if the ordinary gap leaves
      // it just short of fitting. Close the gap through a sustained passage first.
      const packed = uneven && room < (K - 1) * tight ? alignment * passage(g, M, flow + back, clear) : 0;
      // Use some of the open-ground gap for the stagger. Keep lateral
      // room to steer on the outside of the bend.
      const pitchIn = sp - (sp - diameter) * Math.max(packed, bend / 2);
      if (folding) NUM.TAU = at;
      else seat(g, M, rad, d, tight, pitchIn, at, u, at - u, K, room, tilt, back);
      PRESS_ON = true;
      // (the rows of a rank are as much closer as it stands formed up)
      const c = w * formed(g, flow + back, rin);
      close = 1 - c * c;
      const to = Math.floor(NUM.TAU), part = NUM.TAU - to, up = to < at ? to + 1 : to;
      let b = FLOWS[to] + (FLOWS[up] - FLOWS[to]) * part + back;
      if (bend > 0) b -= (b - from) * bend * (1 - diameter / sp);
      const laid = b;
      let held = 0;
      if (b > mB[i] + grow - slack && b < mB[i] + grow + slack) {
        // (nor does it stop short: where the rows ahead grow longer as fast as the column moves, it slows down over
        // a few steps, a little ahead of where the layout has it, and its member is not left to overshoot it)
        // (a step that has all but died away is dropped: the place stands)
        const adv = mB[i] + grow - b, keep = EASE * (mVx[i] * mHx[i] + mVy[i] * mHy[i]) * dt;
        const most = adv + EASE * slack, eased = keep < most ? keep : most;
        if (eased > slack / 256) {
          if (eased > adv) b = mB[i] + grow - eased;
        } else if (adv < 0) b = mB[i] + grow;
      } else if (b - shift >= mB[i] + walked + slack && b - shift < mB[i] + walked + STAND * d) {
        // (nor by a few row spacings, where the rows ahead draw out all at once: it stands until they have moved
        // on that far, closer to the place ahead of it for the while, as people in a column do who are held up;
        // nobody walks back. It comes to a stand over a few steps, as above, so that its member does not overshoot
        // it. Only where the column is laid out anew does a place stand where the layout has it)
        // (not for longer than `STAND_FREE` steps, though: see there)
        held = g.mStood[i] + 1;
        const fade = held <= STAND_FREE ? 1 : held < STAND_FREE + STAND_FADE ? 1 - (held - STAND_FREE) / STAND_FADE : 0;
        const keep = EASE * fade * (mVx[i] * mHx[i] + mVy[i] * mHy[i]) * dt;
        b = mB[i] + walked - (keep > slack / 256 ? keep : 0);
      }
      // (no further than its rank's line in the formation behind the goal, once the probe has found the goal: a
      // formation deeper than the column has the ranks behind stop on their lines before the front rank arrives)
      const line = g.endB < Infinity ? g.endB + rankBehind(g, rank, false) - line0 : -Infinity, stands = b <= line;
      // (what comes behind moves on as if it had not stopped: every rank comes up to its own line)
      const rearAt = b;
      if (b > rear) rear = b;
      if (stands) b = line;
      if (real) g.mStood[i] = held;
      if (real && MEASURE) NOW_B[i] = laid <= line ? line : laid;
      if (stands || back > 0) {
        way(g, M, b, rad);
        tilt = NUM.WAY_TILT;
      } else tilt = TILTS[to] + (TILTS[up] - TILTS[to]) * part;
      if (b > stood) stood = b;
      trailAt(g, M, b);
      // (the room on each side of the trail there: less than none where the trail runs nearer the edge than a place may stand)
      let L = TP.L - rad, R = TP.R - rad;
      // (where the ranks part round something, the row stands in parts, and has the room its most pressed part gives it)
      partsAt(g, M, b);
      let split = PARTS.n > 0;
      let whole = 0;
      if (split) {
        NUM.P_LO = -L;
        NUM.P_HI = R;
        NUM.P_SP = sp;
        NUM.P_RAD = rad;
        parts(K);
        whole = NUM.P_WHOLE;
      }
      // (an end of the row meeting something for a short stretch: the row keeps its files by the room without it,
      // and only the files at that end give way, into the room there is: `ease`, `squeeze`)
      let open = 1;
      if (split) {
        far(g);
        open = NUM.FAR;
      }
      let eased = false;
      if (w <= 0 && canEase(K)) {
        NUM.E_L = L;
        NUM.E_R = R;
        NUM.E_EL = TP.EL - rad;
        NUM.E_ER = TP.ER - rad;
        NUM.E_SP = sp;
        NUM.E_OPEN = open;
        eased = ease(K, split);
      }
      if (eased) {
        if (PEAK_AT !== at - u) {
          // (how many of the row's files give way goes by the most the row is short of anywhere near, so that it
          // does not change while the row passes: `squeeze`)
          const el = TP.EL - rad, er = TP.ER - rad;
          PEAK_AT = at - u;
          NUM.PEAK = peak(g, M, b, rad, K, sp);
          trailAt(g, M, b);
          partsAt(g, M, b);
          if (split) {
            NUM.P_LO = -L;
            NUM.P_HI = R;
            NUM.P_SP = sp;
            NUM.P_RAD = rad;
            parts(K);
          }
          NUM.E_L = L;
          NUM.E_R = R;
          NUM.E_EL = el;
          NUM.E_ER = er;
          NUM.E_SP = sp;
          NUM.E_OPEN = open;
          ease(K, split);
        }
        L = -NUM.EASE_A;
        R = NUM.EASE_B;
        split = false;
      }
      if (real && split && !g.split && singlePart(K, at < full * K ? K : more) < 0) g.split = true;
      // (as many files as it takes for none to stand closer than they may, and at least half the row)
      const zone = eased ? Math.min(K - 1, Math.max(K / 2, NUM.PEAK / (sp - NUM.BLOCK_LEAST))) : 0;
      const shut = eased ? Math.min(1, NUM.EASE_C / zone / (sp - NUM.BLOCK_LEAST)) : 0;
      const roomAt = split ? (whole > 0 ? whole : 0) : L + R > 0 ? L + R : 0, fits = fit(roomAt, tilt, tight, pitchIn, K);
      // (all the row's files side by side: a spacing apart where there is room, and as close as `tight` where there is less)
      const pitch = fits < K ? NUM.UNIT * NUM.PITCH : roomAt < (K - 1) * sp ? roomAt / (K - 1) : sp, file = flowFile[j];
      // (a last row that leaves an odd number of files empty, one more of them on the left, stands half a file over to the left: in the middle of the column)
      const odd = at >= full * K && ((K - more) & 1) === 1, next = odd ? fileAt(file - 1, zip(file - 1, K), K, fits, pitch) : 0;
      let off = fileAt(file, u, K, fits, pitch);
      // (not where an end of the row gives way: its files then stand in the gaps of the row ahead, and so must this row's)
      if (odd) off += ((next - off) / 2) * (1 - shut * shut * (3 - 2 * shut));
      let wide = NUM.WIDE;
      if (folding && !split) {
        // Each file keeps its neighbours even as the room changes between the two legs.
        wide = Math.min((K - 1) * sp, roomAt);
        off = (file / (K - 1) - 0.5) * wide;
      }
      if (w > 0) {
        // (towards the place's offset in the formation, and the span of its rank's centres there)
        off += (mLat[i] - off) * w;
        wide += (g.rowW[rank] - sp - wide) * w;
      }
      j++;
      // The row's centres, moved over only as far as the room on each side asks
      const lo = wide / 2 - L, hi = R - wide / 2;
      let mid = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
      let x = mid + off;
      if (x < -L) x = -L;
      else if (x > R) x = R;
      let halfPart = -1, behind = 0;
      if (eased) {
        x = squeeze(x, mid - wide / 2, mid + wide / 2, file, K, pitch, d, zone);
        behind = NUM.PRESS_BACK;
      } else if (split && w > 0) {
        // (deploying, the places are on their way to their offsets in the formation: each only keeps off what it would stand in)
        for (let q = 0; q < PARTS.n; q++) if (x > PARTS.a[q] - rad && x < PARTS.b[q] + rad) x = 2 * x < PARTS.a[q] + PARTS.b[q] ? PARTS.a[q] - rad : PARTS.b[q] + rad;
      } else if (split) {
        // Its part of the row, a block of its own: moved over only as far as its room asks, and drawn in where it
        // has less room than the part is wide
        let q = 0;
        while (q + 1 < PART_N && file >= PART_FROM[q + 1]) q++;
        const c0 = PART_FROM[q], c1 = PART_FROM[q + 1] - 1, pl = PART_LO[q], ph = PART_HI[q];
        const keep = NUM.WIDE;
        const o0 = c0 === file ? off : fileAt(c0, zip(c0, K), K, fits, pitch), o1 = c1 === file ? off : fileAt(c1, zip(c1, K), K, fits, pitch);
        NUM.WIDE = keep;
        const from = o0 < o1 ? o0 : o1, to = o0 < o1 ? o1 : o0;
        if (ph <= pl) x = mid = (pl + ph) / 2;
        else if (to - from > ph - pl) {
          x = pl + ((off - from) * (ph - pl)) / (to - from);
          mid = (pl + ph) / 2;
        } else {
          const over = from < pl ? pl - from : to > ph ? ph - to : 0;
          x = off + over;
          mid = (from + to) / 2 + over;
        }
        halfPart = (to - from > ph - pl ? ph - pl : to - from) / 2;
        // A change in how many files fit elsewhere in the row must not send this stream left and
        // right on the approach. Keep each file as close to its own offset as room for its neighbours
        // permits. Over the row's last look-ahead let the staggered files take over, so the two
        // layouts meet at the obstacle. The band's edges follow the same projection as its members.
        const share = alignment * Math.min(1, PART_AHEAD[q] / NUM.BLOCK_REACH);
        if (share > 0 && ph > pl) {
          const step = c0 === c1 ? tight : Math.min(tight, (ph - pl) / (c1 - c0));
          const center = (K - 1) / 2 + (odd ? 0.5 : 0);
          const home = (file - center) * sp;
          const lo = pl + (file - c0) * step, hi = ph - (c1 - file) * step;
          const own = Math.max(lo, Math.min(hi, home));
          const left = Math.max(pl, Math.min(ph - (c1 - c0) * step, (c0 - center) * sp));
          const right = Math.min(ph, Math.max(pl + (c1 - c0) * step, (c1 - center) * sp));
          x += share * (own - x);
          mid += share * ((left + right) / 2 - mid);
          halfPart += share * ((right - left) / 2 - halfPart);
        }
      }
      if (g.laid && per > 0 && w <= 0) {
        // Across the trail a place moves no further than `GLIDE` of what it moves along it: a part of a row that
        // passed an obstacle on the far side of where its files stand in the open comes back to them as gradually
        // behind it as it drew away before it, and a place never changes sides of anything at once
        const most = GLIDE * Math.abs(g.odo - b - (g.laidOdo - mB[i])) + slack / 16;
        if (x > mT[i] + most) x = mT[i] + most;
        else if (x < mT[i] - most) x = mT[i] - most;
      }
      if (behind !== 0) {
        // (stepped back behind its neighbours, or forward: where the trail is that much further on, within the room
        // there)
        if (rearAt + 2 * behind > rearPress) rearPress = rearAt + 2 * behind;
        trailAt(g, M, b + behind);
        if (x < rad - TP.L) x = rad - TP.L < 0 ? rad - TP.L : 0;
        else if (x > TP.R - rad) x = TP.R - rad > 0 ? TP.R - rad : 0;
      }
      const ux = x < 0 ? TP.llx : TP.lx, uy = x < 0 ? TP.lly : TP.ly;
      let px = TP.x + ux * x, py = TP.y + uy * x;
      // Move the standing ranks into their files over the approach. Use the
      // same motion in the pace prediction, including the outer files.
      if (launch && blend) {
        if (launch.places) {
          px += blend * launch.scale * (launch.places.x[i] + launch.hx * travel - px);
          py += blend * launch.scale * (launch.places.y[i] + launch.hy * travel - py);
        } else {
          const along = travel + g.rowA[rank], across = mLat[i] * launch.scale;
          px += blend * (launch.x + launch.hx * along - launch.hy * across - px);
          py += blend * (launch.y + launch.hy * along + launch.hx * across - py);
        }
      }
      if (!real) {
        AHEAD_B[i] = held > 0 ? NaN : b;
        AHEAD_T[i] = x;
        AHEAD_X[i] = px;
        AHEAD_Y[i] = py;
        continue;
      }
      if (MEASURE) {
        NOW_X[i] = px;
        NOW_Y[i] = py;
      }
      // Coming up to its rank's line in the formation, over the stretch `over` before it, the place goes over to its
      // member's spot, and stands on the spot once it is on the line. The column lays itself out along the way it
      // came, the formation by the facing it was ordered with and round what stands in its way: the place takes its
      // member from the one to the other at the pace it moves at, and the member rides it there. What the way to the
      // line covers (along the heading the column comes to the goal with) the place walks itself; only the rest is
      // made up for. How near the line it is goes by the way left to it, but changes no faster than a place may step
      // (where its files merge or part, how far along the trail a place stands changes at once). A place does not go
      // over before it is through the narrow place, and then only as it gets a marching width beyond it
      let spot = 0;
      if (per > 0) {
        const sx = g.mSpotX[i], sy = g.mSpotY[i];
        // (the stretch: as long as the place has to go to its spot from where the layout has it on its line, so that
        // it makes for the spot at about half a right angle to its way, and the column stays whole up to there)
        // The same stretch for every place of a block (`goNeed`): its places then go over side by side and row
        // behind row, none crossing another
        // (a place that has further to go than that, its spot moved round something in the formation's way, over as
        // long a stretch as it needs)
        let need = goNeed;
        if (sx === sx && line !== -Infinity) {
          const ahead = b > line ? b - line : 0, ox = sx - px - g.phx * ahead, oy = sy - py - g.phy * ahead, own = Math.sqrt(ox * ox + oy * oy) / GO_SLOPE;
          if (own > need) need = own;
        }
        let ov = need < 2 * d ? 2 * d : need < over ? need : over;
        // (with a narrow place on the stretch, over the last part of the way from it to the line only (`GO_HOLD`):
        // the block comes out of the narrow place and marches on whole, and opens out near its line, not from the
        // narrow place on)
        if (g.narrowB < Infinity && line !== -Infinity && g.narrowB - line < ov / GO_HOLD) {
          const room = (g.narrowB - line) * GO_HOLD, least = ov * GO_STEEP;
          ov = room > least ? room : least;
        }
        // (not before it is a row spacing through the narrow place: with its line right behind one, the stretch
        // before the line lies in the narrow place and ahead of it, and the place goes over once it is out, as fast
        // as a place may step)
        const through = g.narrowB - b;
        const togo = b - line + g.mLag[i], want = line === -Infinity || togo >= ov || through <= d ? 0 : togo > 0 ? 1 - togo / ov : 1;
        let near = want - g.mNear[i];
        // (not while something stands between the place and the spot: it goes on with its block along the way the
        // column takes, and goes over once the way is clear, or is left by its member on its line)
        if (near > 0 && g.mBlock[i]) near = 0;
        const most = (2 * g.speed * NUM.SCALE * dt) / ov;
        if (near > most) near = most;
        else if (near < -most) near = -most;
        g.mNear[i] += near;
        // (still on its way to the spot: the column does not stand yet)
        if (near !== 0 && vMax < 1) vMax = 1;
        if (g.mNear[i] > 0 && through > 0 && sx === sx) {
          spot = g.mNear[i];
          // (what is left of the way to the line; behind a narrow place no more than the place really has left: held
          // back until it was through, it may stand on its line already)
          const left = b > line ? b - line : 0, rest = (1 - g.mNear[i]) * ov, still = through < Infinity && left < rest ? left : rest;
          px += (sx - px - g.phx * still) * spot;
          py += (sy - py - g.phy * still) * spot;
        }
        // The furthest a place of the rank may step: as far as its members go at their full speed, and going over to
        // its spot no further than at the march pace (the army arrives at the pace it marched at)
        // (and less by what its member needs to come up with it, where the member is off it: `steerMember` says)
        const lim = (spot > 0 && g.speed < g.runRun[run] ? g.speed : g.runRun[run]) * g.mSlow[i] * (1 - g.mWait[i]) * NUM.SCALE * dt;
        g.mWait[i] = 0;
        // A place steps no faster than its members may catch up, nor backwards (but onto its spot, once it is on its
        // line): where the layout would have it jump (a row of the rank ahead passing a merge of its files moves
        // everything behind it on by a little at once), it follows over the next steps instead
        let dx = px - mX[i], dy = py - mY[i];
        const on = (dx * uy - dy * ux) * (g.mNear[i] >= 1 ? 1 - spot : 1);
        // The part of a deployed rank that no longer fits may need to
        // fall back to rejoin its file.
        if (on < 0) {
          dx -= on * uy * aligned;
          dy += on * ux * aligned;
        }
        const d2 = dx * dx + dy * dy, far = Math.sqrt(d2);
        // And it keeps behind the place ahead of it in its file (in a block's first row, behind the last row of the
        // block ahead): held up on slow ground, or behind slower members, that place has fallen behind where the
        // layout has it, and this one stays as far behind its own, a spacing from it. The column queues up behind
        // what is slow, and closes up no further than a spacing
        let short = far > lim ? far - lim : 0;
        if (spot <= 0) {
          // (not where the way has the files run together: the place before it in its file is not the one ahead of
          // it there, and the places follow the flow one by one anyway)
          const ahead = fits < K ? 0 : at >= K ? LAGS[at - K] : lagBefore;
          // A place still moving across to its file holds up those
          // behind it only in proportion to the frontage kept.
          if (short < ahead) {
            const hold = ahead < far ? ahead : far;
            short = hold - (hold - short) * (1 - aligned);
          }
          LAGS[at] = short;
          if (at >= slots - K && short > lagBlock) lagBlock = short;
          if (short > drawn) drawn = short;
        } else LAGS[at] = 0;
        g.mLag[i] = short;
        if (short > 0) {
          const k = far > 1e-12 ? (far - short) / far : 0;
          dx *= k;
          dy *= k;
        }
        px = mX[i] + dx;
        py = mY[i] + dy;
        const vx = dx * per, vy = dy * per, v2 = vx * vx + vy * vy;
        mVx[i] = vx;
        mVy[i] = vy;
        if (v2 > vMax) vMax = v2;
        g.mHome[i] = spot >= 1 && g.mLag[i] <= 0 ? 1 : 0;
      } else {
        // Recalculating the files during an order takes no simulation time.
        if (launch?.places) {
          px = mX[i];
          py = mY[i];
        } else mVx[i] = mVy[i] = 0;
        g.mLag[i] = g.mNear[i] = g.mHome[i] = 0;
        LAGS[at] = 0;
      }
      mB[i] = b;
      mT[i] = x;
      mX[i] = px;
      mY[i] = py;
      mHx[i] = uy;
      mHy[i] = -ux;
      const vx = mid < 0 ? TP.llx : TP.lx, vy = mid < 0 ? TP.lly : TP.ly;
      mCx[i] = TP.x + vx * mid;
      mCy[i] = TP.y + vy * mid;
      // The half width at the place: half the room for centres there, within the rank's own width, at least half a spacing
      const half = halfPart >= 0 ? 2 * halfPart + sp : room < g.rowW[rank] ? room : g.rowW[rank];
      mHalf[i] = half > sp ? half / 2 : sp / 2;
    }
    if (stood + d / 2 > rearAll) rearAll = stood + d / 2;
    // (a block whose files stand as this one's do falls in with them, its rows a row spacing behind; any other keeps
    // its distance from the places that stepped back)
    if (bk + 1 < g.blocks && rearPress > rear) {
      if (g.blockK[bk + 1] !== K || g.rowSp[next] !== sp || g.rowD[next] !== d) rear = rearPress;
    }
    if (rear > groupRear) groupRear = rear;
    if (bk + 1 >= g.blocks) break;
    // A partial rank leaves room beside its last stagger. In a hairpin
    // the next rank can start filling that space as the inside files turn.
    const shortRow = Math.max(0, 1 - g.rowW[r] / g.width);
    // In a confined leg use the loose ranks' spare depth as well as their
    // spare frontage. Let them spread again as the trail opens up.
    const spare = folding ? Math.max(0, space - 1.25 * (g.rowRad[r] + g.rowRad[next])) : 0;
    const closeUp = spare > 0 ? Math.max(0, Math.min(1, 2 * (1 - ROOMS[0] / g.width))) : 0;
    const gap = space - shared - spare * closeUp - bend * (space - g.rowRad[r] - g.rowRad[next] + 0.5 * d * shortRow);
    if (g.rowClass[next] !== g.rowClass[r]) {
      from = groupFrom = groupRear = groupRear + gap;
      groupFormed = 0;
    } else {
      // Another unit class of the same rank class, which shares its ranks: on the march it comes behind this block,
      // and where the column stands formed up (as far as this block's first run does: `formed`, deployed) it stands
      // beside it, its ranks level with those of the first block of the rank class
      const c = SHARE[0] > 0 ? SHARE[0] * formed(g, FLOWS[0], rin) : 0, cc = c * c;
      if (cc > groupFormed) groupFormed = cc;
      from = rear + gap;
      if (groupFormed > 0) from += (groupFrom + (next - blockRank(g, groupFirst(g, bk))) * d - from) * groupFormed;
    }
  }
  if (!real) return;
  g.rear = rearAll;
  g.laidOdo = g.odo;
  g.drawn = drawn;
  g.vMax = Math.sqrt(vMax);
  g.laid = true;
}

/**
 * Scratch for `layout`: the usable width on each side of the trail, every `NUM.WAY_STEP` along it from `NUM.WAY_BASE`
 * behind the probe, as far as the layout has asked so far (WAY_HAVE points).
 */
let WAY_L = new Float64Array(256), WAY_R = new Float64Array(256), WAY_HAVE = 0;
/** Each slope needs the next width, so only the first WAY_HAVE - 1 slopes are valid. */
let WAY_SLOPE = new Float64Array(256);
/** The same of the widths the rows keep their files by (`TP.EL`, `TP.ER`). */
let WAY_EL = new Float64Array(256), WAY_ER = new Float64Array(256);
/** And `far` of each of those points. */
let WAY_FAR = new Float64Array(256);
/** For `way`: give the room of the way as a whole, not of the row in its parts. */
let WAY_WHOLE = false;

/** Keep half-step samples aligned when a wide rank looks beyond the cached frontage. */
function extendWay(g: March, first: number): void {
  while (first < NUM.WAY_BASE && NUM.WAY_BASE - NUM.WAY_STEP >= g.rec) {
    NUM.WAY_BASE -= NUM.WAY_STEP;
    WAY_HAVE = 0;
  }
}

/**
 * If the whole row fits at the tight pitch, tilt has no effect and no level drops back.
 * Check both extremes of each interpolated side, using the same subtraction
 * and addition as the interpolation even at its far end. On an undivided
 * section easing can only widen the span between the two sides.
 */
function rowFits(g: March, M: MarchRules, from: number, to: number, rad: number, tight: number, K: number): boolean {
  const first = Math.max(0, Math.floor((from - NUM.WAY_BASE) / NUM.WAY_STEP));
  const last = Math.max(0, Math.floor((to - NUM.WAY_BASE) / NUM.WAY_STEP));
  if (last + 4 > WAY_HAVE) wayFill(last + 4);
  if (!(tight > 0) || !unparted(g, M, from, to)) return false;
  for (let j = first; j <= last; j++) {
    const l = WAY_L[j], r = WAY_R[j];
    const left = Math.min(l, l + (WAY_L[j + 1] - l)) - rad;
    const right = Math.min(r, r + (WAY_R[j + 1] - r)) - rad;
    if (!((left + right) / tight + 1 >= K)) return false;
  }
  return true;
}

/** How much the way narrows or widens per unit of trail about point j, on the side where that is more. */
function wayTilt(j: number): void {
  const a = j > 0 ? j - 1 : 0, b = j + 1;
  let dl = WAY_L[b] - WAY_L[a], dr = WAY_R[b] - WAY_R[a];
  if (dl < 0) dl = -dl;
  if (dr < 0) dr = -dr;
  WAY_SLOPE[j] = (dl > dr ? dl : dr) / ((b - a) * NUM.WAY_STEP);
}

/**
 * The way `b` behind the probe, for a rank of largest radius `rad`, into `WAY_ROOM` and `WAY_TILT`: read off a table
 * of the usable widths along the trail, which `layout` fills as it goes (one look at the trail per point, however
 * many places ask), the slant evened out over the points either side so that it changes gradually along the trail.
 */
function way(g: March, M: MarchRules, b: number, rad: number): void {
  const f = (b - NUM.WAY_BASE) / NUM.WAY_STEP, j = f > 0 ? Math.floor(f) : 0, u = f > 0 ? f - j : 0;
  if (j + 4 > WAY_HAVE) wayFill(j + 4);
  const l = WAY_L[j] + (WAY_L[j + 1] - WAY_L[j]) * u - rad, r = WAY_R[j] + (WAY_R[j + 1] - WAY_R[j]) * u - rad;
  partsAt(g, M, b);
  if (PARTS.n > 0 && !WAY_WHOLE) {
    NUM.P_LO = -l;
    NUM.P_HI = r;
    NUM.P_SP = NUM.BLOCK_SP;
    NUM.P_RAD = rad;
    parts(BLOCK_K);
    NUM.WAY_ROOM = NUM.P_WHOLE > 0 ? NUM.P_WHOLE : 0;
  } else {
    const room = (l > 0 ? l : 0) + (r > 0 ? r : 0);
    // A deploying rank cannot use the extra width reserved for separate streams.
    NUM.WAY_ROOM = PARTS.n === 0 ? room : room > PARTS.wide ? room - PARTS.wide : 0;
  }
  WAY_EASED = false;
  // (an end of a row meeting something for a short stretch takes no room from the row: only that end gives way, `ease`)
  if (PRESS_ON && !WAY_WHOLE && canEase(BLOCK_K)) {
    const el = WAY_EL[j] + (WAY_EL[j + 1] - WAY_EL[j]) * u - rad, er = WAY_ER[j] + (WAY_ER[j + 1] - WAY_ER[j]) * u - rad;
    NUM.E_L = l;
    NUM.E_R = r;
    NUM.E_EL = el;
    NUM.E_ER = er;
    NUM.E_SP = NUM.BLOCK_SP;
    NUM.E_OPEN = WAY_FAR[j] + (WAY_FAR[j + 1] - WAY_FAR[j]) * u;
    if (ease(BLOCK_K, PARTS.n > 0)) {
      NUM.WAY_ROOM = NUM.EASE_B > NUM.EASE_A ? NUM.EASE_B - NUM.EASE_A : 0;
      WAY_EASED = true;
    }
  }
  const t0 = WAY_SLOPE[j], t1 = WAY_SLOPE[j + 1], tb = WAY_SLOPE[j > 0 ? j - 1 : 0];
  const tilt = ((tb + 2 * t0 + t1) * (1 - u) + (t0 + 2 * t1 + WAY_SLOPE[j + 2]) * u) / 4;
  NUM.WAY_TILT = tilt < TILT ? tilt : TILT;
}

/** The trail and the rules the table of `way` is read from, and filling it up to n points. */
let WAY_G: March, WAY_M: MarchRules;
function wayFill(n: number): void {
  if (n > WAY_L.length) {
    const grow = (t: Float64Array<ArrayBuffer>): Float64Array<ArrayBuffer> => {
      const to = new Float64Array(n * 2);
      to.set(t);
      return to;
    };
    WAY_L = grow(WAY_L);
    WAY_R = grow(WAY_R);
    WAY_SLOPE = grow(WAY_SLOPE);
    WAY_EL = grow(WAY_EL);
    WAY_ER = grow(WAY_ER);
    WAY_FAR = grow(WAY_FAR);
  }
  for (; WAY_HAVE < n; WAY_HAVE++) {
    trailAt(WAY_G, WAY_M, NUM.WAY_BASE + WAY_HAVE * NUM.WAY_STEP);
    WAY_L[WAY_HAVE] = TP.L;
    WAY_R[WAY_HAVE] = TP.R;
    if (WAY_HAVE > 0) wayTilt(WAY_HAVE - 1);
    WAY_EL[WAY_HAVE] = TP.EL;
    WAY_ER[WAY_HAVE] = TP.ER;
    far(WAY_G);
    WAY_FAR[WAY_HAVE] = NUM.FAR;
  }
}

/**
 * How far the point of the trail in `TP` is from the goal for a row to give way to a lone obstacle at one end
 * (`ease`), into `NUM.FAR`: not at all within one marching width of the goal, where the column deploys, and in full
 * from one and a half.
 */
function far(g: March): void {
  const dx = TP.x - g.destX, dy = TP.y - g.destY, d = Math.sqrt(dx * dx + dy * dy) / g.width;
  NUM.FAR = d <= 1 ? 0 : d >= 1.5 ? 1 : smooth((d - 1) * 2);
}

/** For `way`: whether it allows for an end of the row giving way alone (`ease`): not for a rank that is deploying. And whether it did. */
let PRESS_ON = true, WAY_EASED = false;

/**
 * How close two files may stand where one of them stands half a row spacing `d` behind the other, in the gap between
 * its rows: as close as leaves their members `tight` apart.
 */
function least(tight: number, d: number): number {
  const deep = d / 2;
  return tight > deep ? Math.sqrt(tight * tight - deep * deep) : tight / 2;
}

/** Among split sections only a lone obstacle outside the open frontage can make one end give way. */
function canEase(K: number): boolean {
  if (K < 2 || PARTS.n > 1) return false;
  if (!PARTS.n) return true;
  const half = ((K - 1) * NUM.BLOCK_SP) / 2;
  return !(PARTS.m[0] > -half && PARTS.m[0] < half);
}

/**
 * Whether a row of K files a spacing `sp` apart keeps its files where an end of it meets something for a short
 * stretch, and only the files at that end give way. `L` and `R` are the room for its centres left and right of the
 * trail, `EL` and `ER` the same by the trail's eased widths (what the room is without the short stretches on one
 * side, see `eased` in `marchTrail.ts`); with `split`, `parts` was just called for the row, and `open` is `far` of
 * where it stands. Sets `EASE_A` to
 * `EASE_B`, the room the row is laid out by, and `EASE_LO` to `EASE_HI`, the room its places are then brought into
 * (`squeeze`).
 *
 * That is so where the row, laid out by the eased widths, reaches past the room on a side: beside a stretch the
 * trail's eased widths leave out, or beside an obstacle its ranks would part round that no file passes on the far
 * side of (all its files in one part). The files at that end close up on their neighbours by as much, every other
 * one dropping back into the gaps between the rows, and no closer than members can stand that way: what the row
 * reaches past the room by beyond that (`BLOCK_LEAST`), it is not laid out wider by, and moves over or closes up for
 * as a whole, as it does where nothing is eased.
 *
 * `L`, `R`, `EL`, `ER`, `sp` and `open` are passed in `NUM.E_L`, `NUM.E_R`, `NUM.E_EL`, `NUM.E_ER`, `NUM.E_SP` and
 * `NUM.E_OPEN`.
 */
function ease(K: number, split: boolean): boolean {
  const L = NUM.E_L, R = NUM.E_R, EL = NUM.E_EL, ER = NUM.E_ER, sp = NUM.E_SP, open = NUM.E_OPEN;
  let lo = -L, hi = R;
  if (split) {
    // (all its files in one part: no file passes an obstacle on its far side)
    const part = singlePart(K, K);
    if (part < 0) return false;
    lo = PART_LO[part];
    hi = PART_HI[part];
  }
  let A = -EL < lo ? -EL : lo, B = ER > hi ? ER : hi;
  // (where the row stands by that room: its middle on the trail, moved over only as far as the room asks)
  const full = (K - 1) * sp;
  let xa = A, xb = B;
  if (B - A >= full) {
    xa = A > -full / 2 ? A : B < full / 2 ? B - full : -full / 2;
    xb = xa + full;
  }
  let cl = lo > xa ? lo - xa : 0, cr = xb > hi ? xb - hi : 0;
  if (split) {
    // (as beside a stretch of the trail: not where the obstacle takes more room than members closing up make good)
    // (nor near the goal, where the column deploys: `open`)
    const all = PRESS_ALL * NUM.BLOCK_W, over = cl + cr;
    if (over > all || open < 1) {
      const fit = open * (over <= all ? 1 : over >= PRESS_MOST * NUM.BLOCK_W ? 0 : 1 - smooth((over - all) / (PRESS_MOST * NUM.BLOCK_W - all)));
      cl *= fit;
      cr *= fit;
      A = lo - cl;
      B = hi + cr;
    }
  }
  const c = cl + cr;
  if (c <= 1e-9) return false;
  const most = (K - 1) * (sp - NUM.BLOCK_LEAST);
  if (most <= 1e-9) return false;
  if (c > most) {
    A = lo - (cl * most) / c;
    B = hi + (cr * most) / c;
  }
  NUM.EASE_A = A;
  NUM.EASE_B = B;
  NUM.EASE_LO = lo;
  NUM.EASE_HI = hi;
  NUM.EASE_C = c < most ? c : most;
  return true;
}

/**
 * The most a row of K files is short of room (`EASE_C` of `ease`) anywhere along the trail near the point `b`
 * behind the probe: within the stretch over which the widths come and go for as much as its files can give way to.
 */
function peak(g: March, M: MarchRules, b: number, rad: number, K: number, sp: number): number {
  const slope = M.narrowIn < M.narrowOut ? M.narrowIn : M.narrowOut;
  const reach = ((K - 1) * (sp - NUM.BLOCK_LEAST)) / slope, step = reach / PEAK_N;
  let most = 0;
  for (let k = -PEAK_N; k <= PEAK_N; k++) {
    const at = b + k * step, f = (at - NUM.WAY_BASE) / NUM.WAY_STEP, j = f > 0 ? Math.floor(f) : 0, u = f > 0 ? f - j : 0;
    wayFill(j + 2);
    const l = WAY_L[j] + (WAY_L[j + 1] - WAY_L[j]) * u - rad, r = WAY_R[j] + (WAY_R[j + 1] - WAY_R[j]) * u - rad;
    const el = WAY_EL[j] + (WAY_EL[j + 1] - WAY_EL[j]) * u - rad, er = WAY_ER[j] + (WAY_ER[j + 1] - WAY_ER[j]) * u - rad;
    partsAt(g, M, at);
    if (!canEase(K)) continue;
    const split = PARTS.n > 0;
    if (split) {
      NUM.P_LO = -l;
      NUM.P_HI = r;
      NUM.P_SP = sp;
      NUM.P_RAD = rad;
      parts(K);
    }
    NUM.E_L = l;
    NUM.E_R = r;
    NUM.E_EL = el;
    NUM.E_ER = er;
    NUM.E_SP = sp;
    NUM.E_OPEN = WAY_FAR[j] + (WAY_FAR[j + 1] - WAY_FAR[j]) * u;
    if (ease(K, split) && NUM.EASE_C > most) most = NUM.EASE_C;
  }
  return most;
}

/** How many points either way `peak` looks at. */
const PEAK_N = 8;
/** For `lay`: the row `peak` was last taken for (what it gave: `NUM.PEAK`). */
let PEAK_AT = -1;

/**
 * Where a place of a row of K files stands across the trail once the ends of the row that reach past the room give
 * way (`ease`, just called for the row): `x` is where it stands by the room the row keeps its files by, the row
 * reaching from `xa` to `xb` there with its files `pitch` apart, and `c` its file. Sets `PRESS_BACK`, how far it
 * steps back along the trail (less than nothing: forward).
 *
 * From the edge of the room on, `zone` files stand closer by the same share (as many as it takes for none to stand
 * closer than `BLOCK_LEAST` where the row is shortest of room, and at least half the row, so that many members give
 * way a little rather than a few a lot); the files beyond keep their offsets. Every other file of the row
 * steps back and the others forward, the more the closer they stand, up to a quarter of a row spacing `d` each
 * where they stand as close as they may: every other file is then in the gap between its neighbours' rows, its
 * members `tight` from theirs. Stepping both ways halves how fast a place has to make that up behind the obstacle,
 * and the first the files close up they begin to: the front rank then hardly slows down for it.
 */
function squeeze(x: number, xa: number, xb: number, c: number, K: number, pitch: number, d: number, zone: number): number {
  const lo = NUM.EASE_LO, hi = NUM.EASE_HI, cl = lo > xa ? lo - xa : 0, cr = xb > hi ? xb - hi : 0, all = cl + cr, low = NUM.BLOCK_LEAST;
  NUM.PRESS_BACK = 0;
  if (all <= 0 || pitch - low < 1e-9) return x < lo ? lo : x > hi ? hi : x;
  let rho = 1 - all / (zone * pitch);
  if (rho < low / pitch) rho = low / pitch;
  NUM.PRESS_XA = xa;
  NUM.PRESS_XB = xb;
  NUM.PRESS_RHO = rho;
  const at = squeezed(x);
  let gap = at - squeezed(x - pitch);
  const next = squeezed(x + pitch) - at;
  if (c === 0 || (c < K - 1 && next < gap)) gap = next;
  const t = gap >= pitch ? 0 : gap <= low ? 1 : (pitch - gap) / (pitch - low);
  NUM.PRESS_BACK = (c & 1 ? d / 4 : -d / 4) * t * t * (3 - 2 * t);
  return at < lo ? lo : at > hi ? hi : at;
}

/** For `squeeze`: where the offset `x` across the trail comes to stand. */
function squeezed(x: number): number {
  const l = NUM.EASE_LO + (x - NUM.PRESS_XA) * NUM.PRESS_RHO, r = NUM.EASE_HI - (NUM.PRESS_XB - x) * NUM.PRESS_RHO;
  return l > x ? l : r < x ? r : x;
}

/** The most a file is taken to slant (see `layout`). */
const TILT = 0.5;

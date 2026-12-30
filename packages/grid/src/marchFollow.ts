/**
 * Column march: the members. A member's place right now, the point it heads for this step, whether it leaves the
 * column while it winds up, and what it does each step (`steerMember`).
 */
import { smooth } from '@pocketrts/determinism';
import type { March, MarchGround, MarchRules } from './marchTypes.js';
import { frontReach, rankBehind } from './marchFlow.js';
import { TP, trailAt } from './marchTrail.js';

/**
 * Result of `marchSlot`: the place and the direction of travel there, the point of the column's middle line level
 * with it, the place's distance behind the probe along the trail, its lateral offset from the middle line and the
 * half width there, its velocity over the last step (`vx`, `vy`; `v` along its direction of travel), the largest
 * radius in its rank and its rank's row spacing (`rad`, `d`), whether it has come up to its rank's line in the
 * formation at the goal (`onLine`) and stands on its member's spot there (`home`), how many places nobody holds any
 * more are directly ahead of it short of a narrow place while the column winds up (`empty`, see `March.mEmpty`), and
 * whether it has come to its rank's line (`stands`: with a narrow place ahead of it still, it will not pass it).
 */
export const SLOT = { x: 0, y: 0, hx: 0, hy: 0, cx: 0, cy: 0, b: 0, l: 0, half: 1, v: 0, vx: 0, vy: 0, rad: 0, d: 0, home: false, onLine: false, empty: 0, stands: false };

/** Fraction of the backward correction to suppress while waiting for a moving place. */
export function reverseBrake(ahead: number, spacing: number): number {
  return 1 - smooth((ahead - spacing / 4) / (0.75 * spacing));
}

/**
 * The place right now of the member in rank r, place c of the rank; the result goes to `SLOT`. The places are laid
 * out once per step (`layout`); this only reads them.
 */
export function marchSlot(g: March, r: number, c: number): void {
  const i = g.rowStart[r] + c, S = SLOT;
  S.x = g.mX[i];
  S.y = g.mY[i];
  S.hx = g.mHx[i];
  S.hy = g.mHy[i];
  S.cx = g.mCx[i];
  S.cy = g.mCy[i];
  S.b = g.mB[i];
  const ox = S.x - S.cx, oy = S.y - S.cy;
  S.l = ox * -S.hy + oy * S.hx;
  S.half = g.mHalf[i];
  S.vx = g.mVx[i];
  S.vy = g.mVy[i];
  S.v = S.vx * S.hx + S.vy * S.hy;
  S.rad = g.rowRad[r];
  S.d = g.rowD[r];
  S.home = g.mHome[i] === 1;
  S.onLine = g.mNear[i] >= 1;
  S.empty = g.mEmpty[i];
  S.stands = g.endB < Infinity && S.b <= g.endB + rankBehind(g, r, false) - (rankBehind(g, 0, false) + frontReach(g));
}

/** Result of `marchSlotAhead`: a position and the direction of travel there. */
export const SLOT_AHEAD = { x: 0, y: 0, hx: 0, hy: 0 };

/**
 * Where the place of the same member as `marchSlot` is once it is `ahead` further along the trail, keeping its
 * offset from the trail as far as the room there lets it, into `SLOT_AHEAD`.
 */
export function marchSlotAhead(g: March, M: MarchRules, r: number, c: number, ahead: number): void {
  const i = g.rowStart[r] + c, rad = g.rowRad[r];
  trailAt(g, M, g.mB[i] - ahead);
  const L = TP.L > rad ? TP.L - rad : 0, R = TP.R > rad ? TP.R - rad : 0;
  let x = g.mT[i];
  if (x < -L) x = -L;
  if (x > R) x = R;
  const ux = x < 0 ? TP.llx : TP.lx, uy = x < 0 ? TP.lly : TP.ly;
  SLOT_AHEAD.x = TP.x + ux * x;
  SLOT_AHEAD.y = TP.y + uy * x;
  SLOT_AHEAD.hx = uy;
  SLOT_AHEAD.hy = -ux;
}

/** Whether a disc of radius r about (x, y) stands clear of obstacles: its middle and eight points on its rim. */
function discClear(gr: MarchGround, x: number, y: number, r: number): boolean {
  return gr.standable(x, y) && rimClear(gr, x, y, r);
}

function rimClear(gr: MarchGround, x: number, y: number, r: number): boolean {
  const d = r * Math.SQRT1_2;
  return gr.standable(x + r, y) && gr.standable(x - r, y) && gr.standable(x, y + r) && gr.standable(x, y - r)
    && gr.standable(x + d, y + d) && gr.standable(x + d, y - d) && gr.standable(x - d, y + d) && gr.standable(x - d, y - d);
}

/** Whether a member of radius r walking straight from (ax, ay) to (bx, by) would brush an obstacle: its middle line and the two lines along its sides. */
export function sweepBlocked(gr: MarchGround, ax: number, ay: number, bx: number, by: number, r: number): boolean {
  if (gr.lineBlocked(ax, ay, bx, by)) return true;
  const dx = bx - ax, dy = by - ay, d = Math.sqrt(dx * dx + dy * dy);
  if (d < 1e-6) return false;
  const ox = -dy / d * r, oy = dx / d * r;
  return gr.lineBlocked(ax + ox, ay + oy, bx + ox, by + oy) || gr.lineBlocked(ax - ox, ay - oy, bx - ox, by - oy);
}

/** How many places nobody holds any more, directly ahead of its own short of a narrow place, a member winding up does not queue behind (see `marchRelease`). */
const EMPTY_AHEAD = 8;

/** The room a member following its place keeps from obstacles beyond its rank's largest radius, in cells (see `marchFollow`). */
const FOLLOW_PAD = 1 / 16;

/**
 * `marchFollow`, in cells: the speed (a second) below which a place's own heading counts for more than the way it
 * moved; how far apart the points it tries along the rank's line are; what an offset that is clear a cell on but not
 * a cell further on costs more.
 */
const FOLLOW_STILL = 1 / 8, FOLLOW_STEP = 1 / 8, FOLLOW_ON = 1 / 8;
/** Result of `marchFollow`: the point to head for this step. */
export const FOLLOW = { x: 0, y: 0 };
/** What `marchFollow` returns: head for the place; close in towards the middle line and go along with the rank; neither the place nor the rank is in reach (find your own way). */
export const FOLLOW_SLOT = 0, FOLLOW_SQUEEZE = 1, FOLLOW_APART = 2;

/**
 * Which point the member standing at (ux, uy) heads for this step, into `FOLLOW`. Its place must be in `SLOT` (from
 * `marchSlot`).
 * - The place can be stood on and walked to in a straight line: head for it.
 * - The place is out of reach but the point on the rank's middle line is in sight: an obstacle has cut this side
 *   narrower, so the member closes in towards the middle line and goes along with its rank. From the middle point
 *   towards the place, the line runs up to the obstacle: that is the width left on this side, and the member stands at
 *   the same share of it as its offset is of the half width there (`SLOT.l` ÷ `SLOT.half`). The outermost member is at
 *   the obstacle and the others spread inwards, instead of all crowding at its edge. When the place itself can be
 *   stood on and reached from the middle point (only a small obstacle is in this member's way), this side is no
 *   narrower and the place stands. With the chosen point out of sight for a moment (round a corner), the member heads
 *   for the middle point first.
 * - The place, or where it will be a cell on the way it is moving, is on or against an obstacle (a tree, a rock's
 *   corner, the edge of a passage): the member makes for a point beside its place along the rank's line. First the
 *   offset it will need a cell on: of those where a member stands clear there, the one that costs least, by how far
 *   it is from the place, how far the member has to go over to it, and a little more where it is not clear a cell
 *   further on. Then the point nearest to that offset where a member stands clear now and that it can walk to
 *   straight. So it steps aside by as little as the obstacle asks, favouring the side nearer to the member, and stays
 *   beside a tree until it is past.
 * - The same rule on every ground and at every stage of the march. Clear means by its rank's largest radius and a
 *   sixteenth of a cell: where a body passes, the member does.
 * - Not even the middle point is in sight (a wall, a building, a river in between): returns `FOLLOW_APART` and leaves
 *   `FOLLOW` alone; the member finds its own way along its route.
 */
export function marchFollow(gr: MarchGround, ux: number, uy: number): number {
  // Clear by its rank's largest radius and a little more (`FOLLOW_PAD`): where a body passes, the member does
  const px = SLOT.x, py = SLOT.y, cx = SLOT.cx, cy = SLOT.cy, l = SLOT.l, rad = SLOT.rad + gr.cellSize * FOLLOW_PAD;
  const open = gr.standable(px, py);
  // Which way the place is going: as it moved over the last step, and along its rank's heading when it stands
  let hx = SLOT.vx + SLOT.hx * gr.cellSize * FOLLOW_STILL, hy = SLOT.vy + SLOT.hy * gr.cellSize * FOLLOW_STILL;
  const hl = Math.sqrt(hx * hx + hy * hy);
  if (hl > 1e-9) {
    hx /= hl;
    hy /= hl;
  } else {
    hx = SLOT.hx;
    hy = SLOT.hy;
  }
  // A cell on along that way, where will the member have to be? At the offset from the place, along the rank's line,
  // that costs least of those where a member stands clear there (`ahead`): how far it is from the place, and how far
  // the member has to go over to it (so that it does not change sides before a tree as its place drifts across), and
  // `FOLLOW_ON` more where it is not clear a cell further on (so that a member beside a tree does not come back in
  // for the gap before the next one, and go out again). On the place itself where that costs least
  const T = gr.cellSize, ex = -SLOT.hy, ey = SLOT.hx, step = T * FOLLOW_STEP, mo = (ux - px) * ex + (uy - py) * ey, on = T * FOLLOW_ON;
  const fx = px + hx * T, fy = py + hy * T, gx = fx + hx * T, gy = fy + hy * T;
  const here = open && rimClear(gr, px, py, rad) && !sweepBlocked(gr, ux, uy, px, py, SLOT.rad);
  let ahead = NaN;
  if (SLOT.rad > 0) {
    let best = Infinity;
    const lateral = mo < 0 ? -mo : mo, clear = discClear(gr, fx, fy, rad);
    if (clear) {
      ahead = 0;
      // Even with the full penalty, a tie keeps the centre. The cheapest possible
      // sidestep costs at least one step out and the remaining distance to the member.
      if (step + (step - lateral) >= lateral + on) best = 0;
      else best = lateral + (discClear(gr, gx, gy, rad) ? 0 : on);
    }
    // A member stepping out round an obstacle can make up the extra distance as it advances past it.
    // A place sweeping across the rank can make a member look further out than it is. Allow for up to
    // one radius of that sweep: beyond a whole body width the member is already on its own side. Give it
    // up to a cell to rejoin as its offset beyond the sweep grows from zero to a radius.
    let advance = 0;
    if (!clear) {
      const across = Math.min(rad, Math.abs(hx * ex + hy * ey) * T);
      advance = T * smooth((lateral - across) / rad);
    }
    const diagonal = advance > 0 ? Math.sqrt(advance * advance + mo * mo) : 0;
    // (towards the rank's middle first when level)
    const n = Math.ceil((2 * T + rad) / step), first = l > 0 ? -1 : 1;
    let one = false, other = false;
    for (let k = 1; k <= n && best > 0 && !(one && other); k++) {
      const offset = k * step;
      // Charge only the extra length of the diagonal beyond the member's own offset. Up to that offset
      // keep the full cost, so a member already clear closes in to the near edge.
      const back = advance > 0 && offset > lateral ? lateral + (Math.sqrt(advance * advance + offset * offset) - diagonal) : offset;
      if (back >= best) break;
      for (let side = 0; side < 2; side++) {
        if (side ? other : one) continue;
        const o = (side ? -first : first) * offset, over = o - mo;
        let cost = back + (over < 0 ? -over : over);
        if (cost >= best || !discClear(gr, fx + ex * o, fy + ey * o, rad)) continue;
        if (discClear(gr, gx + ex * o, gy + ey * o, rad)) {
          if (side) other = true;
          else one = true;
        } else if ((cost += on) >= best) continue;
        best = cost;
        ahead = o;
      }
    }
  }
  if (ahead === 0 && here) {
    FOLLOW.x = px;
    FOLLOW.y = py;
    return FOLLOW_SLOT;
  }
  // The point nearest to that offset where a member stands clear now and that it can walk to straight: beside a tree
  // it is passing it stays where it is clear, and as the tree falls behind it comes back to its place, or goes over
  // to where it has to be for the next one. (Not the point that is clear for the longest way on: with a second tree
  // further on, on the side it is passing the first, that point moves further and further out, and jumps back once
  // the place comes into sight again)
  if (ahead === ahead) {
    const reach = Math.ceil((2 * T + rad) / step) * step, n = 2 * Math.ceil((2 * T + rad) / step), first = ahead > 0 ? -1 : 1;
    for (let k = 0; k <= n; k++) {
      for (let side = 0; side < (k ? 2 : 1); side++) {
        const o = ahead + (side ? -first : first) * k * step;
        // (within two cells or so of the place either way, as the offset itself)
        if (o > reach || o < -reach) continue;
        if (o === 0 ? !here : !discClear(gr, px + ex * o, py + ey * o, rad) || sweepBlocked(gr, ux, uy, px + ex * o, py + ey * o, SLOT.rad)) continue;
        FOLLOW.x = px + ex * o;
        FOLLOW.y = py + ey * o;
        return o === 0 ? FOLLOW_SLOT : FOLLOW_SQUEEZE;
      }
    }
  }
  if (open && !gr.lineBlocked(ux, uy, px, py)) {
    FOLLOW.x = px;
    FOLLOW.y = py;
    return FOLLOW_SLOT;
  }
  if (gr.lineBlocked(ux, uy, cx, cy)) return FOLLOW_APART;
  const reach = gr.lineReach(cx, cy, px, py);
  let k = reach < 1 || !gr.standable(px, py) ? reach * (l < 0 ? -l : l) / SLOT.half : 1;
  if (k > 1) k = 1;
  const qx = cx + (px - cx) * k, qy = cy + (py - cy) * k;
  if (gr.lineBlocked(ux, uy, qx, qy)) {
    FOLLOW.x = cx;
    FOLLOW.y = cy;
  } else {
    FOLLOW.x = qx;
    FOLLOW.y = qy;
  }
  return FOLLOW_SQUEEZE;
}

/** With no narrowing on the trail, narrowB is Infinity and every place is clear. */
function pastNarrowing(g: March): boolean {
  return SLOT.b < g.narrowB - SLOT.d;
}

/**
 * While the column winds up (`g.tail`), whether the member standing at (ux, uy), with its spot at the goal at
 * (dx, dy), should leave for the spot: its place stands on the spot (the place has come up to its rank's line in
 * the formation and gone over to the spot on the way, see `lay`). Until then it keeps its place and rides it there:
 * the ranks come up to their lines one after the other at the pace, the front rank first. A member whose place has
 * not passed the narrow place yet leaves for a spot in plain sight on its own side of the narrow place. Its place
 * must be in `SLOT` (from `marchSlot`).
 */
export function marchRelease(gr: MarchGround, g: March, M: MarchRules, ux: number, uy: number, dx: number, dy: number): boolean {
  if (pastNarrowing(g)) return SLOT.home;
  // Not a row spacing through the narrow place yet (where a place begins to go over to its spot, see `lay`). Its place has come to its rank's line short of the narrow place and will never
  // pass it (the formation reaches back to the narrow place, and the spot was fitted somewhere else): the member
  // finds its own way. So does one that would queue behind places nobody holds any more (their members have left
  // for spots this side of the narrow place): the places file through it one by one all the same
  if (SLOT.stands || SLOT.empty >= EMPTY_AHEAD) return true;
  // A spot this side of it (behind the narrow place as the trail passes it) and in plain sight is reached straight
  // away rather than by filing through the narrow place and back. (However far it is: a spot beside a room's door,
  // further from the member than the door, had its member led in through the door and back out against the column)
  return spotBeforeNarrowing(gr, g, M, ux, uy, dx, dy);
}

/** Judge the entrance side by the trail at the throat, even on a turning approach. */
export function spotBeforeNarrowing(gr: MarchGround, g: March, M: MarchRules, ux: number, uy: number, dx: number, dy: number, approaching = false): boolean {
  if (g.narrowB === Infinity) return false;
  trailAt(g, M, g.narrowB);
  // On a wide front even the edge of an open destination narrows
  // the trail. Only break ranks there early for a tight channel.
  if (approaching && g.narrowB < gr.cellSize && TP.L + TP.R > 2 * gr.cellSize) return false;
  return (dx - TP.x) * TP.hx + (dy - TP.y) * TP.hy < 0 && !gr.lineBlocked(ux, uy, dx, dy);
}

/** The most of its full speed a member off its place is given to close in with, by the front rank slowing down (see `MarchRules.catchUp`). */
const CATCH_SHARE = 0.5;

/** How far along the trail `steerMember` looks for a point of the member's place nearer to its spot than the member is, in halves of the distance to the spot. */
const PASS_LOOK = 4;

/**
 * Result of `steerMember`. With `STEER_KEEP`: the velocity to move at. With `STEER_APART` and `STEER_PUSH`: the speed
 * to move at along its own route. `apart`: whether the member heads for another point than its place this step (it
 * passes an obstacle, or closes in beside one).
 */
export const STEER = { vx: 0, vy: 0, speed: 0, apart: false };
/**
 * What `steerMember` returns:
 * - `STEER_IDLE`: the group is not marching in ranks right now; the member moves as if it had no march.
 * - `STEER_LEAVE`: the member has left the march (the game clears its membership) and makes for its own spot.
 * - `STEER_PUSH`: the member stays in the march but walks on along its route while the group is opposed.
 * - `STEER_APART`: the member finds its own way along its route at `STEER.speed`, and rejoins when it can.
 * - `STEER_KEEP`: the member keeps its place: it moves at (`STEER.vx`, `STEER.vy`).
 */
export const STEER_IDLE = 0, STEER_LEAVE = 1, STEER_PUSH = 2, STEER_APART = 3, STEER_KEEP = 4;

/** What stands between a place and its member's spot keeps the place in the column where it is at least this many cells thick along the way between them (see `steerMember`). */
const THICK = 3;

/**
 * What a member of march `g` does this step; call it for each member after `updateMarches`.
 * @param row, col The member's rank and place in it, from the formation the march was made with.
 * @param ux, uy Where the member stands; destX, destY its own spot at the goal.
 * @param speed The member's full speed on the ground it stands on, in world units per second: it never moves faster,
 *   and no slower to come up with its place.
 * @param free The member acts on its own this step (it keeps no place).
 */
export function steerMember(gr: MarchGround, g: March, M: MarchRules, row: number, col: number, ux: number, uy: number,
  destX: number, destY: number, speed: number, free: boolean): number {
  STEER.vx = STEER.vy = 0;
  STEER.apart = false;
  STEER.speed = speed;
  if (!g.alive || (g.arrived && !g.tail)) return STEER_LEAVE;
  // Places are kept only while nothing else is going on
  if (g.blocked || g.loose || free) return STEER_IDLE;
  // (its place goes over to the spot as it comes up to the goal: `layout` reads it from here)
  g.mSpotX[g.rowStart[row] + col] = destX;
  g.mSpotY[g.rowStart[row] + col] = destY;
  marchSlot(g, row, col);
  // Winding up: its place stands on its spot, or it has not passed the narrow place and the spot is nearer
  if (g.tail && marchRelease(gr, g, M, ux, uy, destX, destY)) return STEER_LEAVE;
  // A thick obstacle keeps the place in its file until the way to its spot opens.
  // Thin obstacles can be stepped round as the place moves across.
  const reach = gr.lineReach(SLOT.x, SLOT.y, destX, destY);
  let barred = reach < 1;
  if (barred) {
    const wx = destX - SLOT.x, wy = destY - SLOT.y, wl = Math.sqrt(wx * wx + wy * wy), at = reach * wl + THICK * gr.cellSize;
    barred = at >= wl || !gr.standable(SLOT.x + (wx / wl) * at, SLOT.y + (wy / wl) * at);
  }
  g.mBlock[g.rowStart[row] + col] = barred ? 1 : 0;
  if (barred && SLOT.stands) return STEER_LEAVE;
  // The approach to a distant spot can begin while this file is still
  // inside a gate. A wall across the moving place calls for a temporary
  // detour, not a permanent departure from the rank.
  if ((SLOT.home || (g.tail && !barred && g.mNear[g.rowStart[row] + col] > 0)) && (!gr.standable(SLOT.x, SLOT.y) || gr.lineBlocked(ux, uy, SLOT.x, SLOT.y))) return STEER_LEAVE;
  // Passing its own spot: the spot is no longer ahead of the member along its rank's direction of travel, it is near
  // and in plain sight, and no point its place reaches further along the trail is nearer to the spot than the member
  // is now (round a bend the spot is behind the member for a moment and ahead of it again after the turn). Keeping its
  // place from here on would take it past the spot and back again, so it leaves for the spot now, and the column goes
  // on without it. A narrow place ahead of its place does not hold it: nothing lies between it and the spot
  const tx = destX - ux, ty = destY - uy, td2 = tx * tx + ty * ty;
  if (tx * SLOT.hx + ty * SLOT.hy <= 0 && td2 < g.wide * g.wide && !gr.lineBlocked(ux, uy, destX, destY)) {
    const half = Math.sqrt(td2) / 2;
    let nearer = false;
    for (let k = 1; k <= PASS_LOOK && !nearer; k++) {
      marchSlotAhead(g, M, row, col, k * half);
      const ax = destX - SLOT_AHEAD.x, ay = destY - SLOT_AHEAD.y;
      nearer = ax * ax + ay * ay < td2;
    }
    if (!nearer) return STEER_LEAVE;
  }
  if (g.opposedT > 0 && (SLOT.x - ux) * SLOT.hx + (SLOT.y - uy) * SLOT.hy < -M.pushAhead) return STEER_PUSH;
  // Once the front stops and the file is clear of the last narrowing, waiting for
  // a blocked place to deploy can strand its member until the march times out.
  if (barred && g.tail && pastNarrowing(g)) return STEER_LEAVE;
  const mode = marchFollow(gr, ux, uy);
  if (mode !== FOLLOW_SLOT) STEER.apart = true;
  // Winding up with neither the place nor the rank in reach: no rejoining
  if (mode === FOLLOW_APART && g.tail) return STEER_LEAVE;
  if (mode === FOLLOW_APART) return STEER_APART;
  // As its place moves (its velocity over the last step), plus what closes the distance to the point to follow within
  // `leadTime`: on its place the member moves as the place does, behind it hurries, up to its own full speed, and
  // ahead of it holds back. The place does not move as the rank's point on the trail does: on a bend the inside of
  // the rank hardly moves and the outside sweeps round
  const ex = FOLLOW.x - ux, ey = FOLLOW.y - uy;
  let vx = SLOT.vx + ex / M.leadTime, vy = SLOT.vy + ey / M.leadTime;
  // A little ahead of a place that is coming on, it waits for the place and does not step back to it: where the
  // column crawls behind a narrow place its places move on by starts, and a member that stepped back for each would
  // walk to and fro. Up to a quarter of a row spacing ahead it does not step back at all, from there the more the
  // further ahead it is, and from a whole row spacing ahead as fast as it would otherwise: gradually, or a member
  // that its neighbours press forward would go to and fro where the waiting ends
  // (not while the column stands or gathers: its places stand for good then, and the members come onto them)
  const back = vx * SLOT.hx + vy * SLOT.hy, ahead = -(ex * SLOT.hx + ey * SLOT.hy);
  if (mode === FOLLOW_SLOT && (g.v > 0 || g.tail) && !g.gather && back < 0 && SLOT.v >= -0.05 * speed && ahead > 0 && ahead < SLOT.d) {
    const keep = reverseBrake(ahead, SLOT.d);
    vx -= back * keep * SLOT.hx;
    vy -= back * keep * SLOT.hy;
  }
  const v = Math.sqrt(vx * vx + vy * vy), d = Math.sqrt(ex * ex + ey * ey);
  // Its full speed the way it is going: the places move with the heading factor, so the member has to as well
  speed *= gr.headingScale(vx, vy);
  // How fast the place moves, and how fast away from the member
  const p2 = SLOT.vx * SLOT.vx + SLOT.vy * SLOT.vy, away = d > 1e-9 ? (SLOT.vx * ex + SLOT.vy * ey) / d : 0;
  if (v > speed) {
    // More than it can do: it goes on as its place does and closes in with what speed it has left over that (`c`
    // towards the point, the whole being its full speed), so it makes for where it will meet its place instead of
    // for where the place is now, and walks no further than it must. If the place itself is too fast, the far
    // intersection with the speed circle can reverse a member just ahead of it. Cap the requested velocity instead.
    const disc = away * away - p2 + speed * speed;
    const c = p2 <= speed * speed && d > 1e-9 && disc >= 0 ? Math.sqrt(disc) - away : 0;
    if (c > 0) {
      vx = SLOT.vx + (ex / d) * c;
      vy = SLOT.vy + (ey / d) * c;
    } else {
      vx *= speed / v;
      vy *= speed / v;
    }
  }
  // Off its place with nothing left over to close in with (the slowest members, whose places move at the pace, their
  // own full speed): the front rank goes slower, by as much as lets the member close what it is off by within
  // `catchUp`, at no more than `CATCH_SHARE` of its full speed. `g.cEase` is the fastest the front rank may go for
  // that: the place moves as the front rank does, so at `k` times the front rank's top speed it leaves the member
  // √(speed² − k² (p2 − away²)) − k × away to close in with
  // (not for a place that is itself coming up with where the layout has it, or going over to its spot: those do not
  // move as the front rank does)
  const off = d - SLOT.rad / 2, place = g.rowStart[row] + col;
  const most = CATCH_SHARE * speed, need = off <= 0 ? 0 : off / M.catchUp < most ? off / M.catchUp : most;
  // (a place going over to its spot does not move as the front rank does: it waits for its member itself, stepping
  // that much shorter, see `lay`)
  g.mWait[place] = g.tail && g.mNear[place] > 0 ? need / speed : 0;
  if (off > 0 && p2 > 0 && g.pace > 0 && g.mLag[place] <= 0 && g.mNear[place] <= 0) {
    const k = (Math.sqrt(need * need * away * away + p2 * (speed * speed - need * need)) - need * away) / p2;
    if (k * g.pace < g.cEase) g.cEase = k * g.pace;
  }
  STEER.vx = vx;
  STEER.vy = vy;
  return STEER_KEEP;
}

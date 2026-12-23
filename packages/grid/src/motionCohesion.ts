/**
 * Travel for an assembled army. The trail supplies tangents and a nominal
 * spacing. Each small section carries its own displacement and momentum
 * relative to that moving frame. An outside file can fall back on a turn
 * without pulling the inside file off its shorter arc.
 */
import { FOLLOW, FOLLOW_APART, FOLLOW_SLOT, SLOT, STEER, STEER_APART, STEER_KEEP, STEER_LEAVE, marchFollow, marchSlot, reverseBrake, spotBeforeNarrowing } from './marchFollow.js';
import { MEMBER_FREE, type March, type MarchGround } from './marchTypes.js';
import type { Motion } from './motion.js';

export function sections(n: number) {
  return { occupant: new Int32Array(n), dx: new Float32Array(n), dy: new Float32Array(n) };
}

/** A lane change may move a place several steps in one tick. Measure
 * how far the bodies and their places have actually fallen behind.
 * Average within a rank so a single file can catch up locally, then
 * take the largest delay so a small rear rank still gets a full vote. */
function splitLag(mo: Motion, g: March, occupant: Int32Array): number {
  let delay = 0;
  for (let r = 0; r < g.rows; r++) {
    let sum = 0, count = 0;
    for (let j = g.rowStart[r]; j < g.rowStart[r + 1]; j++) {
      const i = occupant[j];
      if (i < 0) continue;
      const along = (g.mX[j] - mo.x[i]) * g.mHx[j] + (g.mY[j] - mo.y[i]) * g.mHy[j];
      sum += Math.max(0, along - g.rowRad[r]) + g.mLag[j];
      count++;
    }
    if (count) delay = Math.max(delay, sum / count);
  }
  return delay;
}

/** Take one simultaneous reading before anyone moves. A section overlaps
 * its neighbours by one file either side, including the corresponding
 * files in the adjacent ranks. A wall breaks contact even at arm's length. */
export function readSections(mo: Motion): void {
  const { x, y, work, rules } = mo;
  const { occupant, dx, dy } = work.sections;
  for (const G of mo.groups) {
    const g = G.march;
    if (!G.alive || !G.together || !g?.alive || g.gather || g.tail) continue;
    const gr = mo.options.grounds(G.layer);
    occupant.fill(-1, 0, g.rowStart[g.rows]);
    for (const i of G.units) {
      if (mo.marchOf[i] === g.id && !(work.members.state(i) & MEMBER_FREE)) {
        occupant[g.rowStart[mo.row[i]] + mo.col[i]] = i;
      }
    }
    if (g.split && !g.blocked && !g.loose && g.opposedT <= 0) g.splitLag = splitLag(mo, g, occupant);
    for (const i of G.units) {
      if (mo.marchOf[i] !== g.id) continue;
      const r = mo.row[i], c = mo.col[i], j = g.rowStart[r] + c;
      const reach = 2 * Math.max(g.rowSp[r], g.rowD[r]);
      let sx = 0, sy = 0, weight = 0;
      for (let q = Math.max(0, r - 1); q <= Math.min(g.rows - 1, r + 1); q++) {
        const file = Math.floor((c + 0.5) * g.rowN[q] / g.rowN[r]);
        const start = g.rowStart[q];
        const lo = q === r ? Math.max(0, c - 1) : file;
        const hi = q === r ? Math.min(g.rowN[r] - 1, c + 1) : file;
        for (let k = start + lo; k <= start + hi; k++) {
          const peer = occupant[k];
          if (peer < 0 || peer === i || work.passage[peer] || work.rejoin[peer]) continue;
          const ax = x[peer] - x[i], ay = y[peer] - y[i];
          const w = 1 - (ax * ax + ay * ay) / (reach * reach);
          if (w <= 0 || g.mHx[j] * g.mHx[k] + g.mHy[j] * g.mHy[k] <= 0
            || gr.lineBlocked(x[i], y[i], x[peer], y[peer])) continue;
          // Predict the neighbour's error half a response time ahead.
          // Remove its own arc velocity before sharing the correction.
          const t = rules.leadTime / 2;
          sx += w * (x[peer] - g.mX[k] + (mo.vx[peer] - g.mVx[k]) * t);
          sy += w * (y[peer] - g.mY[k] + (mo.vy[peer] - g.mVy[k]) * t);
          weight += w;
        }
      }
      // The nominal file has a vote too. Even a whole displaced section
      // comes back into line, and a distant neighbour cannot drag it away.
      const scale = 1 / Math.max(1 + weight, 2 * Math.sqrt(sx * sx + sy * sy) / reach);
      dx[i] = sx * scale;
      dy[i] = sy * scale;
    }
  }
}

/** Keep ownership until deployment. A lost file rejoins the moving body
 * even when its final spot happens to be visible across the next turn. */
export function travel(mo: Motion, gr: MarchGround, g: March, i: number, top: number): number {
  const r = mo.row[i], c = mo.col[i], j = g.rowStart[r] + c;
  const x = mo.x[i], y = mo.y[i], M = mo.rules;
  marchSlot(g, r, c);
  g.mSpotX[j] = mo.spotX[i];
  g.mSpotY[j] = mo.spotY[i];
  g.mBlock[j] = gr.lineBlocked(SLOT.x, SLOT.y, mo.spotX[i], mo.spotY[i]) ? 1 : 0;
  g.mWait[j] = 0;
  // The front may reach the last door before the column winds up. If
  // the unit has drawn level with a visible spot outside, peel off here
  // so it need not walk through the door and back against the next rank.
  // A distant bend can also count as a narrowing. Only use the
  // entrance rule within a marching width of the destination.
  // A dead end can stay narrow all the way to the goal. Let the rear
  // stop on its own spots there even far short of the last narrow point.
  const sx = mo.spotX[i], sy = mo.spotY[i];
  if (g.pDone && !mo.work.passage[i] && !mo.work.rejoin[i] && SLOT.b >= g.narrowB - SLOT.d
    && ((g.narrowB <= g.width && SLOT.b <= g.narrowB + g.width) || (sx - x) ** 2 + (sy - y) ** 2 <= SLOT.d ** 2)
    && (sx - x) * SLOT.hx + (sy - y) * SLOT.hy < 0
    && spotBeforeNarrowing(gr, g, M, x, y, sx, sy, true)) return STEER_LEAVE;
  const mode = marchFollow(gr, x, y);
  const ex = SLOT.x - x, ey = SLOT.y - y;
  const gap = Math.sqrt(ex * ex + ey * ey);
  const along = ex * SLOT.hx + ey * SLOT.hy;
  // Reserve some of the pace for a trailing section to close the gap.
  // One delayed member can slow the front, but cannot stop it. Members
  // taking a parallel street have a different longitudinal reference.
  if (g.splitLag === undefined && along > SLOT.rad && !mo.work.passage[i] && !mo.work.rejoin[i]) {
    const half = 0.5 * top, reserve = Math.min(half, (along - SLOT.rad) / M.catchUp);
    const demand = Math.max(g.v, SLOT.v);
    if (demand > 0) {
      let ease = g.pace * (top - reserve) / demand;
      // A place coming up with where the layout has it, or going over to its spot, moves at its own speed and not
      // as the front rank does: a slower front rank does not slow it, so the same share would be taken off the pace
      // again on every step, down to a stand. The reserve is at most half the member's speed, so the front rank
      // goes no slower for it than at that half. Such a place still counts, bounded: with no reserve for it, the
      // slowest unit class stays off its places for a long time
      if ((g.mLag[j] > 0 || g.mNear[j] > 0) && g.v > 0) ease = Math.max(ease, g.pace * half / g.v);
      g.cEase = Math.min(g.cEase, ease);
    }
  }
  if (mode === FOLLOW_APART) return STEER_APART;
  const section = mo.work.sections;
  const share = mode === FOLLOW_SLOT ? Math.max(0, 1 - gap / (2 * SLOT.d)) : 0;
  const dx = FOLLOW.x - x + section.dx[i] * share;
  const dy = FOLLOW.y - y + section.dy[i] * share;
  // Follow the section along the local tangent. Side steps to merge or
  // open files remain possible even when the inside of a bend must wait.
  let vx = SLOT.vx + dx / M.leadTime, vy = SLOT.vy + dy / M.leadTime;
  if (g.splitLag !== undefined && mode === FOLLOW_SLOT) {
    // Keep lateral steering for the walls, but close forward gaps over
    // the catch-up time. Restore the spot's own motion as it deploys.
    const drift = dx * SLOT.hx + dy * SLOT.hy;
    const response = Math.max(M.leadTime, M.catchUp);
    const pace = g.v * gr.headingScale(g.hx, g.hy);
    const adjust = (1 - g.mNear[j]) * (pace + drift / response - (vx * SLOT.hx + vy * SLOT.hy));
    vx += adjust * SLOT.hx;
    vy += adjust * SLOT.hy;
  }
  const back = vx * SLOT.hx + vy * SLOT.hy;
  // If the last constriction falls inside the unfolding formation,
  // a file can be a row ahead while the next rank is still coming
  // through. Allow for the extra depth of the fold, up to one row.
  const braking = g.pDone && g.narrowB < g.wide && g.width < g.wide
    ? SLOT.d * Math.min(2, g.wide / g.width) : SLOT.d;
  if (mode === FOLLOW_SLOT && back < 0 && along > -braking) {
    const wait = reverseBrake(-along, braking);
    vx -= back * wait * SLOT.hx;
    vy -= back * wait * SLOT.hy;
  }
  const speed = top * gr.headingScale(vx, vy);
  const v = Math.sqrt(vx * vx + vy * vy);
  const factor = v > speed ? speed / v : 1;
  STEER.vx = vx * factor;
  STEER.vy = vy * factor;
  STEER.apart = mode !== FOLLOW_SLOT;
  STEER.speed = top;
  return STEER_KEEP;
}

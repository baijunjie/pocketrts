/**
 * How close, in coordinate units, the mouse must be to an edge of the view to scroll. Only the outermost strip: panels
 * along the edge keep their buttons out of it with their border and padding.
 */
export const EDGE_ZONE = 6;

/**
 * How close to an edge the last known position may be for the mouse to count as having left through that edge: a fast
 * flick's last `pointermove` before leaving can still be tens of pixels inside.
 */
export const EXIT_BAND = 64;

/**
 * Scroll speed, 0 to 1, along one direction for a mouse `v` units from that edge: 1 on or beyond the edge, down to 0.5
 * at the inner side of the zone, 0 outside it.
 */
export function edgeSpeed(v: number, zone = EDGE_ZONE): number {
  if (v >= zone) return 0;
  return 0.5 + 0.5 * (1 - Math.max(0, v) / zone);
}

/**
 * Which way to keep scrolling after the mouse left the page (each −1, 0 or 1), from its last position `x`, `y`, its
 * last movement `mx`, `my` and the view size `w`, `h`. An axis counts as left through an edge when the last position
 * is inside the scroll zone (sliding out along the edge, the last move may run only along it), or inside the band
 * with the last move strictly towards the edge (a fast flick). When both axes count, both keep scrolling only if both
 * are inside the zone (truly leaving through a corner); otherwise only the axis nearer its edge does: rushing up into
 * the browser's tab bar should not drag the view sideways for a little horizontal jitter. `null` when neither counts
 * (switching to another window from the middle, say).
 */
export function exitDirection(x: number, y: number, mx: number, my: number, w: number, h: number,
  band = EXIT_BAND, zone = EDGE_ZONE): { dx: number; dy: number } | null {
  const axis = (p: number, m: number, size: number): { dir: number; gap: number } => {
    const lo = p, hi = size - 1 - p;
    if (lo < zone || (lo <= band && m < 0)) return { dir: -1, gap: lo };
    if (hi < zone || (hi <= band && m > 0)) return { dir: 1, gap: hi };
    return { dir: 0, gap: Infinity };
  };
  const ax = axis(x, mx, w), ay = axis(y, my, h);
  if (!ax.dir && !ay.dir) return null;
  if (ax.dir && ay.dir && !(ax.gap < zone && ay.gap < zone)) {
    return ax.gap <= ay.gap ? { dx: ax.dir, dy: 0 } : { dx: 0, dy: ay.dir };
  }
  return { dx: ax.dir, dy: ay.dir };
}

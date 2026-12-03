import type { CameraRig, Point } from '../src/index.js';

/**
 * A top-down camera over a `size` × `size` world: `x`, `y` is the ground at the centre of a `width` × `height` view,
 * `zoom` screen units per world unit, and `yaw` (when given) turns the ground clockwise on screen. `clamp` keeps the
 * centre on the world. Without `yaw` it is a fixed-orientation camera.
 */
export function topDown(opts: { x?: number; y?: number; zoom?: number; yaw?: number; size?: number } = {}): CameraRig {
  const size = opts.size ?? 10000;
  const rig: CameraRig = {
    x: opts.x ?? 5000,
    y: opts.y ?? 5000,
    zoom: opts.zoom ?? 1,
    width: 800,
    height: 600,
    toWorld(sx, sy) {
      const ox = (sx - this.width / 2) / this.zoom, oy = (sy - this.height / 2) / this.zoom;
      const a = -(this.yaw ?? 0), c = Math.cos(a), s = Math.sin(a);
      return { x: this.x + ox * c - oy * s, y: this.y + ox * s + oy * c };
    },
    clamp() {
      this.x = Math.max(0, Math.min(size, this.x));
      this.y = Math.max(0, Math.min(size, this.y));
    },
  };
  if (opts.yaw !== undefined) rig.yaw = opts.yaw;
  return rig;
}

/** Where world point `p` is on screen for `rig` (the inverse of `topDown`'s `toWorld`). */
export function toScreen(rig: CameraRig, p: Point): Point {
  const dx = (p.x - rig.x) * rig.zoom, dy = (p.y - rig.y) * rig.zoom;
  const a = rig.yaw ?? 0, c = Math.cos(a), s = Math.sin(a);
  return { x: rig.width / 2 + dx * c - dy * s, y: rig.height / 2 + dx * s + dy * c };
}

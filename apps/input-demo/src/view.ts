import type { Point } from '@pocketrts/input';
import type { SelectionBox } from '@pocketrts/input/battlefield/core';

export const width = 960, height = 640;

export function bounds({ x, y }: Point, margin = 0): Point {
  return {
    x: Math.min(width - margin, Math.max(margin, x)),
    y: Math.min(height - margin, Math.max(margin, y)),
  };
}

/** The SVG and all input share CSS pixels, including at high device pixel ratios. */
export class FlightView {
  width = 1;
  height = 1;
  x = width / 2;
  y = height / 2;
  zoom = 1;
  yaw = 0;

  get scale(): number { return this.zoom * Math.min(this.width / 480, this.height / 360); }

  clamp(): void {
    const center = bounds(this);
    this.x = center.x;
    this.y = center.y;
  }

  toWorld(sx: number, sy: number): Point {
    const dx = (sx - this.width / 2) / this.scale, dy = (sy - this.height / 2) / this.scale;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return { x: this.x + c * dx + s * dy, y: this.y - s * dx + c * dy };
  }

  project(point: Point): Point {
    const dx = (point.x - this.x) * this.scale, dy = (point.y - this.y) * this.scale;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return { x: this.width / 2 + c * dx - s * dy, y: this.height / 2 + s * dx + c * dy };
  }

  boxHits(at: Point, { from, to }: SelectionBox, previewed: boolean): boolean {
    if (from.x === to.x && from.y === to.y) return false;
    const { x, y } = this.project(at);
    const dx = Math.max(Math.min(from.x, to.x) - x, 0, x - Math.max(from.x, to.x));
    const dy = Math.max(Math.min(from.y, to.y) - y, 0, y - Math.max(from.y, to.y));
    // Scale the fuselage with the map, but allow the same hand jitter in CSS pixels at any zoom.
    return Math.hypot(dx, dy) <= 8 * this.scale + (previewed ? 4 : 0);
  }

  get transform(): string {
    return `translate(${this.width / 2} ${this.height / 2}) rotate(${this.yaw * 180 / Math.PI}) scale(${this.scale}) translate(${-this.x} ${-this.y})`;
  }

  get corners(): Point[] {
    return [this.toWorld(0, 0), this.toWorld(this.width, 0),
      this.toWorld(this.width, this.height), this.toWorld(0, this.height)];
  }
}

import type { Point } from '@pocketrts/input';
import { bounds } from './view.js';

export interface Aircraft {
  at: Point;
  angle: number;
  landingDeg?: number;
  goal: Point | null;
}

export interface Flight {
  squad: Aircraft[];
  destination: Point;
}

export const coords = (at: Point) => `${Math.round(at.x)}, ${Math.round(at.y)}`;

export function depart(squad: Aircraft[], target: Point, landingDeg?: number): Flight {
  // Keep the landing slots distinct even when the flag is at the edge.
  const columns = Math.ceil(Math.sqrt(squad.length));
  const rows = Math.ceil(squad.length / columns);
  const spacing = 58;
  const center = bounds(target, 20 + (columns - 1) * spacing / 2);
  squad.forEach((drone, i) => {
    const row = Math.floor(i / columns);
    const rowSize = Math.min(columns, squad.length - row * columns);
    drone.goal = {
      x: center.x + (i % columns - (rowSize - 1) / 2) * spacing,
      y: center.y + (row - (rows - 1) / 2) * spacing,
    };
    drone.landingDeg = landingDeg;
    drone.angle = Math.atan2(drone.goal.y - drone.at.y, drone.goal.x - drone.at.x) * 180 / Math.PI;
  });
  return { squad, destination: { ...target } };
}

/** Presentation time in seconds. Return whether any aircraft changed position this frame. */
export function advance(drones: Aircraft[], dt: number): boolean {
  let moving = false;
  for (const d of drones) {
    if (!d.goal) continue;
    moving = true;
    const dx = d.goal.x - d.at.x, dy = d.goal.y - d.at.y;
    const distance = Math.hypot(dx, dy), step = 165 * dt;
    if (step >= distance) {
      d.at = d.goal;
      d.goal = null;
      d.angle = d.landingDeg ?? d.angle;
      d.landingDeg = undefined;
    } else {
      d.at = { x: d.at.x + dx * step / distance, y: d.at.y + dy * step / distance };
    }
  }
  return moving;
}

export function arrival({ squad, destination }: Flight, flag: Point | null): string | null {
  if (squad.some(d => d.goal)) return null;
  const marker = flag && coords(flag) !== coords(destination) ? ` Flag now at ${coords(flag)}.` : '';
  return `${squad.length} arrived near ${coords(destination)}.${marker}`;
}

import type { Position } from './combat.js';

/** Earliest nonnegative interception time in ticks. Velocity and positive speed are world units per tick. */
export function intercept(
  from: Position, target: Position, velocity: Position, speed: number,
): (Position & { ticks: number }) | undefined {
  if (!(speed > 0 && Number.isFinite(speed))) throw new RangeError('speed must be positive and finite');
  const x = target.x - from.x, y = target.y - from.y;
  const a = velocity.x * velocity.x + velocity.y * velocity.y - speed * speed;
  const b = 2 * (x * velocity.x + y * velocity.y);
  const c = x * x + y * y;
  if (c === 0) return { x: target.x, y: target.y, ticks: 0 };
  if (a >= 0 && b >= 0) return undefined;
  let ticks: number;
  if (a > 0) {
    // A faster, approaching target has two positive roots or none. Near tangency compare
    // the transverse speed directly to avoid cancellation in the speed difference a.
    const cross = x * velocity.y - y * velocity.x;
    const limit = speed * speed * c;
    const gap = limit - cross * cross;
    const tolerance = 8 * Number.EPSILON * limit;
    if (gap < -tolerance) return undefined;
    ticks = c / (-0.5 * b + (gap <= tolerance ? 0 : Math.sqrt(gap)));
  } else {
    // Preserve small positive discriminants when the target crosses at nearly shot speed.
    // Use the conjugate for approaching targets to avoid subtracting similar terms.
    const root = Math.sqrt(b * b - 4 * a * c);
    ticks = b < 0 ? 2 * c / (root - b) : (-b - root) / (2 * a);
  }
  if (!Number.isFinite(ticks)) return undefined;
  return { x: target.x + velocity.x * ticks, y: target.y + velocity.y * ticks, ticks };
}

/** Uniform disc by rejection. Supply independent seeded draws in [0,1). Zero radius uses no draws. */
export function scatter(center: Position, radius: number, draw: () => number): Position {
  if (!(radius >= 0 && Number.isFinite(radius))) throw new RangeError('radius must be finite and nonnegative');
  if (radius === 0) return { x: center.x, y: center.y };
  for (let i = 0; i < 64; i++) {
    const x = draw() * 2 - 1, y = draw() * 2 - 1;
    if (x * x + y * y <= 1) return { x: center.x + x * radius, y: center.y + y * radius };
  }
  throw new RangeError('draw must supply samples inside the unit disc within 64 pairs');
}

/** Fixed endpoints, optional parabolic lift in world units. Zero duration is an instant hit. */
export interface Flight {
  from: Position;
  to: Position;
  durationTicks: number;
  /** Maximum height above the straight line. Defaults to zero. */
  lift?: number;
}

/** Sample at or after launch. Resolve impact once on the first arrived tick and remove the flight. */
export function sampleFlight(flight: Flight, elapsedTicks: number): Position & { height: number; arrived: boolean } {
  const { durationTicks, from, to } = flight;
  if (!(Number.isFinite(durationTicks) && durationTicks >= 0 && Number.isFinite(elapsedTicks) && elapsedTicks >= 0)) {
    throw new RangeError('durationTicks and elapsedTicks must be finite and nonnegative');
  }
  if (elapsedTicks >= durationTicks) return { x: to.x, y: to.y, height: 0, arrived: true };
  const t = elapsedTicks / durationTicks;
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t,
    height: 4 * (flight.lift ?? 0) * t * (1 - t), arrived: false };
}

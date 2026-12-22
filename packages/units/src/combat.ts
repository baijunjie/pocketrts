export * from './projectile.js';

export interface Position { x: number; y: number }

export interface Reach {
  max: number;
  /** Defaults to zero. */
  min?: number;
  /** Omit for a full circle. Use a nonzero facing and the cosine of the half angle. */
  arc?: { facing: Position; cosine: number };
}

/** Inclusive boundaries. Pass a signed surface gap to override center distance for range only. */
export function inReach(from: Position, to: Position, reach: Reach, gap?: number): boolean {
  const x = to.x - from.x, y = to.y - from.y;
  const length = Math.sqrt(x * x + y * y);
  const distance = gap === undefined ? length : Math.max(0, gap);
  if (!(distance >= (reach.min ?? 0) && distance <= reach.max)) return false;
  if (!reach.arc) return true;
  const { facing, cosine } = reach.arc;
  const size = Math.sqrt(facing.x * facing.x + facing.y * facing.y);
  if (!(size > 0 && cosine >= -1 && cosine <= 1)) return false;
  // Coincident centers have no preferred direction. Avoid rounding at a full turn.
  if (length === 0 || cosine === -1) return true;
  const dot = x * facing.x + y * facing.y;
  // The two products can round in opposite directions on the arc boundary.
  const scale = length * size;
  if (cosine === 1) return dot > 0 && Math.abs(x * facing.y - y * facing.x) <= 4 * Number.EPSILON * scale;
  return dot >= cosine * scale - 4 * Number.EPSILON * scale;
}

export interface Candidate extends Position {
  /** Unique, stable numeric identity. */
  id: number;
}

export interface TargetQuery<T> {
  /** Filter by visibility, allegiance or any other game rule before testing range. */
  allow?: (target: T) => boolean;
  /** Signed distance, e.g. to a box. Defaults to center distance. */
  gap?: (target: T) => number;
  /** Lowest finite score wins. Defaults to distance. */
  score?: (target: T, distance: number) => number;
}

/** Scan caller-provided broad-phase candidates. Break ties by id, independent of iteration order. */
export function acquireTarget<T extends Candidate>(
  from: Position, candidates: Iterable<T>, reach: Reach, query: TargetQuery<T> = {},
): T | undefined {
  let best: T | undefined, minimum = Infinity;
  for (const target of candidates) {
    if (query.allow && !query.allow(target)) continue;
    const distance = query.gap ? Math.max(0, query.gap(target))
      : Math.sqrt((target.x - from.x) ** 2 + (target.y - from.y) ** 2);
    if (!inReach(from, target, reach, distance)) continue;
    const score = query.score ? query.score(target, distance) : distance;
    if (Number.isFinite(score) && (score < minimum || (score === minimum && best && target.id < best.id))) {
      minimum = score;
      best = target;
    }
  }
  return best;
}

/** Collect before applying damage. Multiple broad-phase entries per id produce one hit, in ascending id order. */
export function areaHits<T extends Candidate>(
  center: Position, candidates: Iterable<T>, radius: number, query: Omit<TargetQuery<T>, 'score'> = {},
): { target: T; distance: number }[] {
  const hits = new Map<number, { target: T; distance: number }>();
  for (const target of candidates) {
    if (hits.has(target.id) || (query.allow && !query.allow(target))) continue;
    const distance = query.gap ? Math.max(0, query.gap(target))
      : Math.sqrt((target.x - center.x) ** 2 + (target.y - center.y) ** 2);
    if (distance <= radius) hits.set(target.id, { target, distance });
  }
  return [...hits.values()].sort((a, b) => a.target.id - b.target.id);
}

export interface AttackClock {
  /** Stable target identity during windup. */
  target: number | null;
  remaining: number;
  cooldown: number;
}

export interface AttackTiming { windup: number; cooldown: number }

function duration(ticks: number): void {
  if (!Number.isSafeInteger(ticks) || ticks < 0) throw new RangeError('duration must be nonnegative integer ticks');
}

/**
 * Call once per tick. A new target starts fresh, null cancels windup, cooldown survives either.
 * Windup N started at t fires at t+N. Cooldown M allows another start at fire tick + max(1, M).
 */
export function stepAttack(clock: AttackClock, target: number | null, timing: AttackTiming): boolean {
  duration(timing.windup);
  duration(timing.cooldown);
  if (clock.cooldown > 0) clock.cooldown--;
  if (target === null || clock.cooldown > 0) {
    clock.target = null;
    clock.remaining = 0;
    return false;
  }
  if (target !== clock.target) {
    clock.target = target;
    clock.remaining = timing.windup;
  } else if (clock.remaining > 0) clock.remaining--;
  if (clock.remaining > 0) return false;
  clock.target = null;
  clock.cooldown = timing.cooldown;
  return true;
}

export interface Deployment {
  phase: 'packed' | 'deploying' | 'deployed' | 'packing';
  remaining: number;
}

/** Advance an existing transition first. Ignore requests while still transitioning. Keep requesting to reverse on completion. */
export function stepDeployment(
  state: Deployment, request: 'packed' | 'deployed' | null, deployTicks: number, packTicks: number,
): Deployment['phase'] {
  duration(deployTicks);
  duration(packTicks);
  if (state.remaining > 0 && --state.remaining > 0) return state.phase;
  if (state.phase === 'deploying') state.phase = 'deployed';
  if (state.phase === 'packing') state.phase = 'packed';
  if (request && request !== state.phase) {
    state.remaining = request === 'deployed' ? deployTicks : packTicks;
    state.phase = state.remaining === 0 ? request : request === 'deployed' ? 'deploying' : 'packing';
  }
  return state.phase;
}

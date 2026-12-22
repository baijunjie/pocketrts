import { smooth } from './ease.js';
import { hash2 } from './random.js';

function positiveTicks(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(name + ' must be positive integer ticks');
}

function checkTick(tick: number): void {
  if (!Number.isSafeInteger(tick) || tick < 0) throw new RangeError('tick must be a nonnegative safe integer');
}

export interface LightKey { tick: number; light: number }

/** Compile a periodic light curve. Smoothly interpolate between keys, including across the cycle boundary. */
export function daylight(periodTicks: number, keys: readonly LightKey[]): (tick: number) => number {
  positiveTicks(periodTicks, 'periodTicks');
  if (!keys.length) throw new RangeError('keys must contain at least one light level');
  const curve = keys.map(({ tick, light }, i) => {
    checkTick(tick);
    if (tick >= periodTicks || (i && tick <= keys[i - 1].tick)) {
      throw new RangeError('key ticks must be strictly increasing within the period');
    }
    if (typeof light !== 'number') throw new TypeError('light must be a number');
    if (!(light >= 0 && light <= 1)) throw new RangeError('light must be in [0, 1]');
    return { tick, light };
  });
  return tick => {
    checkTick(tick);
    const phase = tick % periodTicks;
    const next = curve.findIndex(key => key.tick > phase);
    const left = curve[next <= 0 ? curve.length - 1 : next - 1];
    const right = curve[next < 0 ? 0 : next];
    const elapsed = phase - left.tick + (next === 0 ? periodTicks : 0);
    const span = right.tick - left.tick + (next <= 0 ? periodTicks : 0);
    return left.light + (right.light - left.light) * smooth(elapsed / span);
  };
}

export interface WeatherSample<T> {
  previous: T;
  current: T;
  /** Weight of current, in [0, 1]. */
  blend: number;
}

/**
 * Seek directly to a tick without consuming the simulation RNG. Each fixed window draws independently,
 * so repeats are possible. The first window starts at full strength. Treat values as immutable.
 */
export function weather<T>(
  seed: number, windowTicks: number, choices: readonly { value: T; weight: number }[], fadeTicks = 0,
): (tick: number) => WeatherSample<T> {
  positiveTicks(windowTicks, 'windowTicks');
  if (!Number.isSafeInteger(fadeTicks) || fadeTicks < 0 || fadeTicks > windowTicks) {
    throw new RangeError('fadeTicks must be integer ticks between zero and windowTicks');
  }
  if (!Number.isSafeInteger(seed)) throw new RangeError('seed must be a safe integer');
  let total = 0;
  const table = choices.map(({ value, weight }) => {
    if (!(weight >= 0 && Number.isFinite(weight))) throw new RangeError('weight must be finite and nonnegative');
    total += weight;
    return { value, limit: total };
  }).filter((entry, i, all) => entry.limit > (i ? all[i - 1].limit : 0));
  if (!(total > 0 && Number.isFinite(total))) throw new RangeError('choices must have positive finite total weight');
  function pick(index: number): T {
    const at = hash2(index, Math.floor(index / 4294967296), seed) * total;
    return (table.find(entry => at < entry.limit) ?? table[table.length - 1]).value;
  }
  return tick => {
    checkTick(tick);
    const index = Math.floor(tick / windowTicks);
    const current = pick(index);
    const previous = index ? pick(index - 1) : current;
    const blend = index && fadeTicks ? smooth((tick % windowTicks) / fadeTicks) : 1;
    return { previous, current, blend };
  };
}

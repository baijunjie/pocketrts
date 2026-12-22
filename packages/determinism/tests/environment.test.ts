import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { daylight, weather } from '../src/environment.js';
import { findNondeterminism } from '../src/guard.js';

it('crosses midnight, honors exact keys and handles constant light', () => {
  const light = daylight(24, [{ tick: 4, light: 0 }, { tick: 20, light: 1 }]);
  expect([0, 4, 12, 20, 24, 28].map(light)).toEqual([0.5, 0, 0.5, 1, 0.5, 0]);
  expect(daylight(30, [{ tick: 8, light: 0.3 }])(90)).toBe(0.3);
  expect(() => daylight(2, [{ tick: 2, light: 1 }])).toThrow(RangeError);
  expect(() => daylight(24, [{ tick: 0, light: '0.5' as unknown as number }])).toThrow(TypeError);
  expect(() => daylight(24, [{ tick: 0, light: NaN }])).toThrow(RangeError);
  expect(() => light(-1)).toThrow(RangeError);
});

it('can seek and restore without replaying weather or advancing other random streams', () => {
  const palette = ['fog', 'sun', 'rain'].map((value, i) => ({ value, weight: i }));
  const sample = weather(411, 12, palette, 4);
  const sequence = Array.from({ length: 240 }, (_, tick) => sample(tick));
  expect(new Set(sequence.map(s => s.current))).toEqual(new Set(['sun', 'rain']));
  expect(sequence[0].blend).toBe(1);
  expect(sequence[12].previous).toBe(sequence[11].current);
  expect([12, 14, 16].map(t => sample(t).blend)).toEqual([0, 0.5, 1]);
  expect(weather(411, 12, palette, 4)(119)).toEqual(sequence[119]);
  expect(sample(2)).toEqual(sequence[2]);
  expect(() => weather(1, 1, [])).toThrow(RangeError);
  expect(() => weather(1, 1, palette, 2)).toThrow(RangeError);
});

it('uses only deterministic operations', () => {
  expect(findNondeterminism(readFileSync(new URL('../src/environment.ts', import.meta.url), 'utf8'))).toEqual([]);
});

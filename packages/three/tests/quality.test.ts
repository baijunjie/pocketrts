import { expect, it } from 'vitest';
import { deviceTier, DynamicRes, pixelRatioFor } from '../src/quality.js';

const policy = { minScale: 0.65, step: 0.25, fastMs: 12, slowMs: 20, windowFrames: 3,
  cooldownMs: 10, raiseAfterMs: 20, minGain: 0.1, retryMs: 180, maxFrameMs: 100 };

it('selects only supported tiers and scales the capped pixel ratio', () => {
  const tiers = [{ value: 'full', minMemoryGB: 6 }, { value: 'lite', minCores: 2 }];
  expect(deviceTier({ cores: 4 }, tiers, 'safe')).toBe('lite');
  expect(deviceTier({}, tiers, 'safe')).toBe('safe');
  expect(pixelRatioFor(3, 2, 0.75)).toBe(1.5);
  expect(pixelRatioFor(undefined, 2)).toBe(1);
});

it('ignores stalls, cools down and requires sustained fast frames before raising', () => {
  const d = new DynamicRes(policy);
  expect([0, 300, NaN, 30, 10, 30].map(x => d.update(x))).toEqual([1, 1, 1, 1, 1, 0.75]);
  expect([30, 10, 10, 10, 10].map(x => d.update(x))).toEqual([0.75, 0.75, 0.75, 0.75, 1]);
});

it('rolls back to the exact prior scale even at the floor, then pauses retries', () => {
  const d = new DynamicRes(policy);
  for (const ms of [40, 40, 40, 30, 30, 30, 30]) d.update(ms);
  expect(d.scale).toBe(0.65);
  for (let i = 0; i < 9; i++) d.update(30);
  expect(d.scale).toBe(0.75);
  expect(d.update(30)).toBe(0.65);
  d.reset();
  expect(d.scale).toBe(1);
  expect(() => new DynamicRes({ ...policy, windowFrames: 0 })).toThrow(RangeError);
});

it('lands on decimal scale limits without extra trials from accumulated rounding', () => {
  const d = new DynamicRes({ ...policy, step: 0.1, minScale: 0.6, windowFrames: 1, cooldownMs: 0, raiseAfterMs: 0 });
  for (const ms of [65, 52, 43, 33]) d.update(ms);
  expect(d.scale).toBe(0.6);
  for (let i = 0; i < 4; i++) d.update(8);
  expect(d.scale).toBe(1);
});

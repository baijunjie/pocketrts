import { describe, expect, it } from 'vitest';
import { RNG } from '@pocketrts/determinism';
import {
  acquireTarget, areaHits, inReach, intercept, sampleFlight, scatter, stepAttack, stepDeployment,
  type AttackClock, type Deployment,
} from '../src/combat.js';

const origin = { x: 0, y: 0 };
const a = { id: 3, x: 3, y: 4 }, b = { id: 1, x: 4, y: -3 };

describe('queries', () => {
  it('accepts decimal coordinates on a zero-width ray without widening it to nearby directions', () => {
    const reach = { max: 5, arc: { facing: { x: 1, y: 3 }, cosine: 1 } };
    expect(inReach(origin, { x: 0.1, y: 0.3 }, reach)).toBe(true);
    expect(inReach(origin, { x: -0.1, y: -0.3 }, reach)).toBe(false);
    expect(inReach(origin, { x: 0.1, y: 0.300000001 }, reach)).toBe(false);
  });

  it('combines inclusive surface range and center arcs, including a rear blind spot', () => {
    const reach = { min: 2, max: 5, arc: { facing: { x: 2, y: 0 }, cosine: 0.6 } };
    expect(inReach(origin, a, reach)).toBe(true);
    expect(inReach(origin, a, reach, 1.99)).toBe(false);
    expect(inReach(origin, { x: 6, y: 0 }, reach, 2)).toBe(true);
    expect(inReach(origin, { x: -2, y: 0 }, reach)).toBe(false);
    expect(inReach(origin, { x: 0, y: 4 }, { max: 4, arc: { facing: a, cosine: -0.1 } })).toBe(true);
    expect(inReach(origin, origin, { max: 0 }, -2)).toBe(true);
  });

  it('selects consistently on ties, filters hidden candidates and permits custom scoring', () => {
    for (const list of [[a, b], [b, a]]) {
      expect(acquireTarget(origin, list, { max: 5 })).toBe(b);
      expect(acquireTarget(origin, list, { max: 5 }, { allow: t => t !== b })).toBe(a);
      expect(acquireTarget(origin, list, { max: 2 }, { gap: () => 1, score: t => -t.id })).toBe(a);
      expect(acquireTarget(origin, list, { max: 4 })).toBeUndefined();
      expect(areaHits(origin, [...list, a], 5)).toEqual([{ target: b, distance: 5 }, { target: a, distance: 5 }]);
    }
    expect(areaHits(origin, [a, b], 0, { allow: t => t !== b, gap: () => -1 })).toEqual([{ target: a, distance: 0 }]);
  });
});

it('restarts on target change, survives a save and cannot bypass cooldown by losing the target', () => {
  let clock: AttackClock = { target: null, remaining: 0, cooldown: 0 };
  const fired = [3, 3, 1, 1, 1, null, 2, 2, 2, 2].flatMap((id, tick) => {
    if (tick === 4) clock = JSON.parse(JSON.stringify(clock));
    return stepAttack(clock, id, { windup: 2, cooldown: 3 }) ? [tick] : [];
  });
  expect(fired).toEqual([4, 9]);
  const instant = { target: null, remaining: 0, cooldown: 0 };
  expect([1, 1].map(id => stepAttack(instant, id, { windup: 0, cooldown: 0 }))).toEqual([true, true]);
  expect(() => stepAttack(instant, null, { windup: -1, cooldown: 0 })).toThrow(RangeError);
});

it('holds and finishes transitions, including instantaneous packing', () => {
  const state: Deployment = { phase: 'packed', remaining: 0 };
  expect(stepDeployment(state, 'deployed', 2, 1)).toBe('deploying');
  expect(stepDeployment(state, 'packed', 2, 1)).toBe('deploying');
  expect(stepDeployment(state, null, 2, 1)).toBe('deployed');
  expect(stepDeployment(state, 'packed', 2, 0)).toBe('packed');
});

it('leads a crossing target, handles linear and impossible shots and chooses the earlier root', () => {
  const target = { x: 12, y: 0 };
  expect(intercept(origin, target, { x: 0, y: 3 }, 5)).toEqual({ x: 12, y: 9, ticks: 3 });
  expect(intercept(origin, target, { x: -3, y: 0 }, 3)?.ticks).toBe(2);
  expect(intercept(origin, target, { x: -4, y: 0 }, 2)?.ticks).toBe(2);
  expect(intercept(origin, target, { x: 3, y: 0 }, 3)).toBeUndefined();
  expect(intercept(origin, target, { x: 0, y: 4 }, 2)).toBeUndefined();
  expect(intercept(origin, origin, a, 1)?.ticks).toBe(0);
});

it('replays seeded spread and bounds bad sources', () => {
  function volley() {
    const rng = new RNG(44);
    return Array.from({ length: 64 }, () => scatter(origin, 4, () => rng.next()));
  }
  expect(volley()).toEqual(volley());
  expect(volley().every(p => p.x * p.x + p.y * p.y <= 16)).toBe(true);
  expect(() => scatter(origin, 1, () => 0)).toThrow(RangeError);
});

it('lands exactly, including hitscan and overshooting the arrival tick', () => {
  const flight = { from: origin, to: a, lift: 3, durationTicks: 4 };
  expect(sampleFlight(flight, 2)).toEqual({ x: 1.5, y: 2, height: 3, arrived: false });
  const impact = { x: 3, y: 4, height: 0, arrived: true };
  expect(sampleFlight(flight, 5)).toEqual(impact);
  expect(sampleFlight({ ...flight, durationTicks: 0 }, 0)).toEqual(impact);
});

it('includes a diagonal on the arc without admitting directions just outside', () => {
  const reach = { max: 2, arc: { facing: { x: 1, y: 0 }, cosine: Math.SQRT1_2 } };
  const edge = { x: 1, y: 1, id: 1 };
  expect(acquireTarget(origin, [edge], reach)).toBe(edge);
  expect(inReach(origin, { x: 1, y: 1.000001 }, reach)).toBe(false);
  expect(inReach(origin, { x: 1, y: 0.999999 }, reach)).toBe(true);
});

it('keeps a tangent interception but rejects a faster crossing', () => {
  const target = { x: 10, y: 0 };
  const hit = intercept(origin, target, { x: -0.1, y: 0.1 }, 0.1)!;
  expect(hit.ticks).toBeCloseTo(100);
  expect(hit.x).toBeCloseTo(0);
  expect(hit.y).toBeCloseTo(10);
  const grazing = intercept(origin, { x: 3, y: 0 }, { x: -0.15, y: 3 }, 3)!;
  expect(grazing.ticks).toBeCloseTo(20);
  expect(grazing.y).toBeCloseTo(60);
  expect(intercept(origin, target, { x: -0.1, y: 0.100001 }, 0.1)).toBeUndefined();
});

it('accepts a held reverse request on the exact completion tick', () => {
  const state: Deployment = { phase: 'packed', remaining: 0 };
  const phases = (['deployed', 'packed', 'packed', null] as const).map(d => stepDeployment(state, d, 2, 1));
  expect(phases).toEqual(['deploying', 'deploying', 'packing', 'packed']);
});

it('never mistakes a near-equal perpendicular speed for an instant impact', () => {
  const v = Math.SQRT1_2;
  expect(intercept(origin, { x: 1, y: 1 }, { x: -v, y: v }, 1)).toBeUndefined();
  const speed = 1 - Number.EPSILON;
  const hit = intercept(origin, { x: 10, y: 0 }, { x: 0, y: speed }, 1)!;
  expect(hit.ticks).toBeCloseTo(10 / Math.sqrt(1 - speed * speed));
});

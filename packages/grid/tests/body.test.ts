import { expect, it } from 'vitest';
import { bodyContact, orientBody } from '../src/index.js';

const box = orientBody({ halfLength: 2, halfWidth: 1 });
const disc = orientBody({ radius: 1 });

it('distinguishes a separating projection from a corner distance', () => {
  expect(bodyContact(box, box, 7, 6, 'separate').gap).toBe(4);
  expect(bodyContact(box, box, 7, 6)).toEqual({ gap: 5, x: 0.6, y: 0.8 });
  expect(bodyContact(disc, disc, -3, -4)).toEqual({ gap: 3, x: -0.6, y: -0.8 });
  expect(bodyContact(box, disc, 0, 0).gap).toBe(-2);
  expect(bodyContact(disc, box, 3, 0).gap).toBe(0);
});

it('uses the rounded corner normal even in the overlap-only query', () => {
  const capsule = orientBody({ halfLength: 3, halfWidth: 1, cornerRadius: 1 });
  const c = bodyContact(capsule, disc, 3, 1, 'separate');
  expect(c.gap).toBeCloseTo(Math.SQRT2 - 2);
  expect(bodyContact(capsule, disc, 3 - c.x * c.gap, 1 - c.y * c.gap).gap).toBeCloseTo(0);
  expect(() => orientBody({ halfLength: 2, halfWidth: 1, cornerRadius: 2 })).toThrow(RangeError);
});

it('rotates offset and projected bounds about the pivot', () => {
  const vehicle = orientBody({ halfLength: 3, halfWidth: 1, forwardOffset: 2 }, Math.PI / 2);
  expect(vehicle.extentX).toBeCloseTo(1);
  expect(vehicle.extentY).toBeCloseTo(3);
  expect(vehicle.offsetY).toBeCloseTo(2);
  expect(bodyContact(vehicle, box, 0, -6).gap).toBeCloseTo(0);
  expect(bodyContact(vehicle, box, 0, -5).y).toBeCloseTo(-1);
});

it('keeps the separating axis when rotated cores touch to roundoff', () => {
  const a = orientBody({ halfLength: 4, halfWidth: 2, cornerRadius: 1 }, 0.008);
  for (const mode of ['exact', 'separate'] as const) {
    const dx = 6 * a.fx, dy = 6 * a.fy;
    const c = bodyContact(a, a, dx, dy, mode);
    expect(c.gap).toBeCloseTo(-2);
    expect(bodyContact(a, a, dx - c.gap * c.x, dy - c.gap * c.y).gap).toBeCloseTo(0, 10);
  }
});

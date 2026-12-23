import { expect, it } from 'vitest';
import { advance, arrival, depart, type Aircraft } from '../src/flight.js';
import { FlightView } from '../src/view.js';

function drone(x: number, y: number): Aircraft {
  return { at: { x, y }, goal: null, angle: 0 };
}

it('reports the ordered destination after a radar edit and waits for the last drone', () => {
  const squad = [drone(200, 320), drone(495, 320)];
  const flag = { x: 500, y: 320 };
  const flight = depart(squad, flag);
  advance(squad, 0.5);
  expect(squad[0].at.x).toBeGreaterThan(200);
  expect(squad[1].goal).toBeNull();
  flag.x += 10;
  expect(arrival(flight, flag)).toBeNull();
  advance(squad, 2);
  expect(arrival(flight, flag)).toBe('2 arrived near 500, 320. Flag now at 510, 320.');
  expect((squad[0].at.x + squad[1].at.x) / 2).toBe(500);
  expect(advance(squad, 1)).toBe(false);
});

it('redirects a subset mid-flight while the others continue to their own slots', () => {
  const a = drone(100, 100), b = drone(100, 150);
  depart([a, b], { x: 500, y: 200 });
  const slot = b.goal;
  advance([a, b], 0.2);
  const before = a.at.x;
  const flight = depart([a], { x: 40, y: 180 });
  advance([a, b], 0.2);
  expect(a.at.x).toBeLessThan(before);
  advance([a, b], 3);
  expect(a.at).toEqual(flight.destination);
  expect(b.at).toEqual(slot);
});

it('picks the same ground point on the rotated and zoomed map at both aspect ratios', () => {
  const view = new FlightView();
  for (const [width, height] of [[320, 267], [720, 432]]) {
    Object.assign(view, { width, height, yaw: Math.PI / 6, zoom: 2 });
    const point = { x: 517, y: 305 };
    const screen = view.project(point);
    const result = view.toWorld(screen.x, screen.y);
    expect(result.x).toBeCloseTo(point.x);
    expect(result.y).toBeCloseTo(point.y);
  }
});

it('keeps a preview through small reversals but drops it on a deliberate retreat at any zoom', () => {
  const view = new FlightView();
  const at = { x: 523, y: 302 };
  for (const zoom of [1, 2, 4]) {
    Object.assign(view, { width: 480, height: 360, x: 490, yaw: Math.PI / 6, zoom });
    const { x, y } = view.project(at);
    const from = { x: x - 40, y: y - 60 };
    const to = { x: x + 40, y: y - 8 * zoom + 1 };
    const box = { from, to, extend: false };
    expect(view.boxHits(at, box, false)).toBe(true);
    to.y -= 4;
    expect(view.boxHits(at, box, true)).toBe(true);
    expect(view.boxHits(at, box, false)).toBe(false);
    to.y -= 2;
    expect(view.boxHits(at, box, true)).toBe(false);
  }
});

it('tests the closest corner in either drag direction and ignores a stationary hold', () => {
  const view = Object.assign(new FlightView(), { width: 480, height: 360 });
  const at = { x: 480, y: 320 };
  const from = { x: 200, y: 140 }, to = { x: 234, y: 174 };
  expect(view.boxHits(at, { from, to, extend: false }, false)).toBe(false);
  to.x++;
  expect(view.boxHits(at, { from: to, to: from, extend: true }, false)).toBe(true);
  expect(view.boxHits(at, { from: to, to, extend: false }, true)).toBe(false);
});

it('lands at the press with the chosen heading and drops it on redirection', () => {
  const a = drone(100, 100), b = drone(120, 150);
  const destination = { x: 430, y: 300 };
  depart([a, b], destination, -90);
  advance([a, b], 0.1);
  expect(a.angle).not.toBe(-90);
  depart([b], { x: b.at.x, y: 400 });
  advance([a, b], 4);
  expect(a.angle).toBe(-90);
  expect(a.at.y).toBe(destination.y);
  expect(b.angle).toBe(90);
});

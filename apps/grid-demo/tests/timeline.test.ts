import { expect, it } from 'vitest';
import { ARMY } from '../src/armies.js';
import { CELL, GridMap, H, presetOf, W } from '../src/map.js';
import { createSim, DT, HOME, IDLE } from '../src/sim.js';
import { Timeline } from '../src/timeline.js';

function demo() {
  const sim = createSim(new GridMap(W, H), { ...ARMY, counts: ARMY.counts.map(n => Math.ceil(n / 10)) });
  const trip = new Timeline(sim);
  trip.reset(presetOf('streets'), 'column');
  const step = (n: number) => {
    for (let i = 0; i < n; i++) trip.advance();
  };
  const finishSeek = () => {
    for (let i = 0; trip.busy && i < 6000; i++) trip.advance();
    expect(trip.busy).toBe(false);
  };
  return { sim, trip, step, finishSeek };
}

const across = [58 * CELL, 8 * CELL, 1, 0] as const;
const near = [16 * CELL, 20 * CELL, 0, 0] as const;

it('scrubs to actual rest, replays from the click and leaves the map idle on reset', () => {
  const { sim, trip, step, finishSeek } = demo();
  step(10);
  expect(sim.tick).toBe(0);
  expect(trip.active).toBe(false);
  const start = sim.ux.slice();
  trip.change([...near]);
  trip.seek(1);
  finishSeek();
  expect(trip.progress).toBe(1);
  expect(sim.inside.motion.state.every(s => s === HOME || s === IDLE)).toBe(true);
  const end = sim.ux.slice(), ticks = sim.tick;
  expect(end).not.toEqual(start);
  step(3);
  expect(sim.tick).toBe(ticks);
  trip.toggle();
  finishSeek();
  expect(sim.ux).toEqual(start);
  step(ticks);
  expect(sim.ux).toEqual(end);
  expect(trip.progress).toBe(1);
  trip.seek(0.5);
  trip.reset(presetOf('river'), 'line');
  step(1);
  expect([trip.busy, trip.active, trip.progress, sim.goalCell]).toEqual([false, false, 0, -1]);
});

it('starts each range at the current ranks and restores prior orders, facing and formation at their steps', () => {
  const { sim, trip, step, finishSeek } = demo();
  trip.change([...across]);
  step(90);
  const start = sim.ux.slice();
  trip.change([45 * CELL, 23 * CELL, 0, 1]);
  expect(trip.elapsed).toBe(0);
  expect(trip.progress).toBe(0);
  step(45);
  trip.change('wedge');
  step(35);
  const expected = sim.uy.slice();
  trip.seek(0);
  expect(trip.view.ux).toEqual(start);
  expect(trip.shape).toBe('column');
  finishSeek();
  expect(sim.tick).toBe(90);
  expect(sim.inside.facing).toEqual([0, 1]);
  trip.toggle();
  step(80);
  expect(trip.shape).toBe('wedge');
  expect(sim.uy).toEqual(expected);
  expect(trip.elapsed).toBe(80 * DT);
});

it('honours the last drag, then branches at the visible step even while restoring the simulation', () => {
  const { sim, trip, step, finishSeek } = demo();
  trip.change([...across]);
  trip.seek(0.1);
  finishSeek();
  const x = sim.ux.slice(), tick = sim.tick;
  expect(trip.playing).toBe(false);
  trip.toggle();
  step(20);
  trip.change('line');
  step(50);
  trip.seek(0);
  trip.seek(0.1);
  expect(trip.view.ux).toEqual(x);
  trip.change([...near]);
  finishSeek();
  expect(sim.tick).toBe(tick);
  expect(sim.ux).toEqual(x);
  expect(trip.elapsed).toBe(0);
  expect(trip.shape).toBe('column');
  expect(sim.goalCell).toBe(20 * W + 16);
  step(75);
  expect(trip.shape).toBe('column');
});

it('can step backwards by one slider division even when a single tick spans several divisions', () => {
  const { trip, finishSeek } = demo();
  trip.change([...near]);
  trip.seek(0.45);
  finishSeek();
  for (let i = 0; i < 4; i++) {
    const before = Math.round(trip.requested * 1000);
    trip.seek((before - 1) / 1000);
    finishSeek();
    expect(Math.round(trip.requested * 1000)).toBeLessThan(before);
  }
});

it('keeps the last fractional percentage distinct from the endpoint', () => {
  const { trip, step, finishSeek } = demo();
  trip.change([...near]);
  trip.seek(1);
  finishSeek();
  trip.change('wedge');
  step(50);
  expect(trip.progress).toBe(0.999);
  trip.seek(99.9 / 100);
  finishSeek();
  expect(trip.progress).toBe(0.999);
  trip.seek(1);
  finishSeek();
  expect(trip.progress).toBe(1);
});

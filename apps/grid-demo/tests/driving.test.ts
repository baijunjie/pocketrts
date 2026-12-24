import { expect, it } from 'vitest';
import { BODIES, DCELL, Driver } from '../src/driving.js';

const mid = (cell: number): number => (cell + 0.5) * DCELL;

it('never leaves a body in an obstacle, wherever it is sent', () => {
  let pushes = 0;
  for (const { id } of BODIES) {
    const driver = new Driver(id);
    for (let n = 0; n < 60; n++) {
      const x = mid(2 + (n * 17) % 36), y = mid(2 + (n * 11) % 18);
      for (let step = 0; step < 150 && !driver.steer(x, y); step++) {
        expect(driver.contacts.isClear(driver.body, driver.x, driver.y)).toBe(true);
        if (driver.turning === 'moved' || driver.driving === 'moved') pushes++;
      }
    }
  }
  expect(pushes).toBeGreaterThan(100);
});

it('lets the tank turn round in the alley and leaves the truck no room to', () => {
  const turnRound = (id: 'tank' | 'truck'): Driver => {
    const driver = new Driver(id);
    driver.place(mid(18), mid(15), 0);
    for (let step = 0; step < 90 && driver.turning !== 'stuck' && driver.radians < Math.PI; step++) driver.step(1, 0);
    return driver;
  };
  expect(turnRound('tank').radians).toBeGreaterThanOrEqual(Math.PI);
  const truck = turnRound('truck');
  expect(truck.turning).toBe('stuck');
  // Still able to leave the way it came in
  truck.step(0, -1);
  expect(truck.driving).not.toBe('stuck');
});

it('backs the wedged truck out of the alley towards a point behind it', () => {
  const driver = new Driver('truck');
  driver.place(mid(18), mid(15), 0);
  for (let step = 0; step < 60; step++) driver.step(1, 0);
  expect(driver.turning).toBe('stuck');
  let steps = 0;
  while (steps < 600 && !driver.steer(mid(10), mid(15))) steps++;
  expect(steps).toBeLessThan(600);
});

it('stops at the house with its reach measured from the bumper', () => {
  const driver = new Driver('truck');
  driver.place(mid(26), mid(15), 0);
  for (let step = 0; step < 120; step++) driver.step(0, 1);
  expect(driver.reach).toBeGreaterThan(-0.01);
  expect(driver.reach).toBeLessThan(0.1);
});

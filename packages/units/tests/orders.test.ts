import { expect, it } from 'vitest';
import { advanceOrders, issueOrder, orderRoutes, type Order } from '../src/orders.js';

it('routes a rescue convoy, sharing flags without following replacement units or exposing hidden locations', () => {
  const view = { alive: [1], uid: [8], position: () => ({ x: 6, y: 1 }) };
  const queue: Order<string>[] = [];
  issueOrder(queue, { command: 'wait', destination: { kind: 'point', point: { x: 0, y: 1 } } });
  issueOrder(queue, { command: 'rescue', destination: { kind: 'unit', slot: 0, uid: 8 } });
  issueOrder(queue, { command: 'return', destination: { kind: 'point', point: { x: 5, y: 5 } } }, true);
  const groups = [0, 2].map(x => ({ from: { x, y: 0 }, orders: queue }));
  expect(orderRoutes(view, groups, s => s.command)).toEqual([
    { from: { x: 1, y: 0 }, to: { x: 6, y: 1 }, command: 'rescue', count: 2 },
    { from: { x: 6, y: 1 }, to: { x: 5, y: 5 }, command: 'return', count: 2 },
  ]);
  expect(orderRoutes({ ...view, position: () => undefined }, groups).map(s => s.command)).toEqual(['return', 'return']);
  expect(queue).toHaveLength(2);
  view.uid[0]++;
  expect(orderRoutes(view, groups)).toHaveLength(2);
  expect(advanceOrders(queue, view, () => false)?.command).toBe('return');
  expect(advanceOrders(queue, view, () => true)).toBeUndefined();
});

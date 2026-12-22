import { expect, it, vi } from 'vitest';
import { CombatPings, fogLayer, Minimap, minimapGestures } from '../src/minimap.js';

it('maps a rectangular camera, markers and local pointer coordinates through the same rotation', () => {
  const map = new Minimap(80, 60, 240, 200, Math.PI / 2);
  const at = { x: 15, y: 20 };
  const [p] = map.path([at, { x: 80, y: 60 }]);
  expect(p.x).toBeCloseTo(140);
  expect(p.y).toBeCloseTo(50);
  expect(map.toWorld(p.x, p.y).x).toBeCloseTo(at.x);
  expect(map.toWorld(p.x, p.y).y).toBeCloseTo(at.y);
  expect(map.toWorld(-100, 500)).toEqual({ x: 80, y: 60 });
  expect(map.markers([{ layer: 'group', at, data: 7 }])[0].at).toEqual(p);
  expect(fogLayer([0, 0, 1], [0, 1, 1])).toEqual(Uint8Array.of(0, 1, 2));
});

it('filters, merges and expires hits without extending the first flash or sharing sides', () => {
  const map = new Minimap(80, 60, 200, 200);
  const pings = new CombatPings(100, 5);
  const hits = [{ x: 1, y: 0 }, { x: 3, y: 0 }, { x: 40, y: 0 }];
  expect(pings.update(map, 0, 1, hits, p => p.x < 40)).toHaveLength(1);
  expect(pings.update(map, 20, 1, hits, () => false)).toHaveLength(0);
  expect(pings.update(map, 30, 2, [], () => true)).toHaveLength(0);
  expect(pings.update(map, 80, 1, hits.slice(1, 2), () => true)[0].startMs).toBe(0);
  expect(pings.update(map, 100, 1, [], () => true)).toHaveLength(0);
});

it('routes taps to orders and drags to positioning without issuing orders on cancel', () => {
  const emit = vi.fn();
  const g = minimapGestures(() => new Minimap(80, 60, 200, 200), 'order', emit);
  g.down(1, 100, 100);
  g.up(1, 100, 100);
  g.down(2, 90, 100);
  g.move(2, 120, 100);
  g.cancel();
  g.up(2, 120, 100);
  expect(emit.mock.calls).toEqual([['order', { x: 40, y: 30 }], ['locate', { x: 50, y: 30 }]]);
});

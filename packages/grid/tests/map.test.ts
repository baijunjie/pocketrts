import { expect, it } from 'vitest';
import { riverChannel, roadNetwork, scatterCells, sitesConnected, terrainLayer } from '../src/index.js';

const map = { w: 13, h: 9 };
it('repeats layers and sites without sharing random streams and respects exclusions', () => {
  const height = terrainLayer(map, 31, 6);
  const sites = () => scatterCells(map, 9, 5, 3, c => height[c] < 0.8, [0]);
  const first = sites();
  expect(first).toHaveLength(5);
  expect(terrainLayer(map, 32, 6)).not.toEqual(height);
  expect(terrainLayer(map, 31, 6)).toEqual(height);
  expect(sites()).toEqual(first);
  for (const a of first) {
    for (const b of [0, ...first]) if (a !== b) {
      expect(Math.hypot(a % 13 - b % 13, Math.floor(a / 13) - Math.floor(b / 13))).toBeGreaterThanOrEqual(3);
    }
  }
  expect(scatterCells(map, 7, 10, 0, c => c <= 2, [0]).sort()).toEqual([1, 2]);
});

it('lets infantry ford, trucks use a bridge and heavy vehicles remain cut off', () => {
  const river = riverChannel(map, 42, { along: 'y', radius: 1, meander: 2, wavelength: 3, fords: [4], bank: c => c < 26 });
  const sites = [0, 12];
  const land = (c: number) => !river.deep[c] && !river.shallow[c];
  expect(sitesConnected(map, sites, land)).toBe(false);
  expect(sitesConnected(map, sites, c => !river.deep[c])).toBe(true);
  const bridge = river.bridges[0];
  expect(land(bridge[0]) && land(bridge.at(-1)!)).toBe(true);
  expect(sitesConnected(map, sites, c => land(c) || bridge.includes(c))).toBe(true);
  expect(roadNetwork(map, [[0, 12]], c => +land(c)).paths).toEqual([null]);
});

it('reuses the first road when paving makes the detour cheaper', () => {
  const plan = roadNetwork(map, [[0, 12], [13, 25]], (_, paved) => paved ? 0.1 : 1);
  expect(plan.paths[1]?.[0]).toBe(13);
  expect(plan.paths[1]?.at(-1)).toBe(25);
  expect(plan.paths[1]).toContain(6);
  expect(roadNetwork(map, [[13, 25]], () => 1).paths[0]).not.toContain(6);
});

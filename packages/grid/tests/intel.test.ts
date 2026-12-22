import { expect, it } from 'vitest';
import { LastSeen, SideVision } from '../src/index.js';

it('shares allied reveals, separates detection from exploration and remembers only observations', () => {
  const v = new SideVision<string>(8, 2, 2);
  const site = { turrets: [1] };
  const intel = new LastSeen<string, typeof site>(8, 2, 2, structuredClone);
  v.reveal(1, 0, 0, 1);
  v.reveal(1, 7, 0, 0);
  v.detect('site', 7);
  v.detect('hidden', 1, () => false);
  expect(v.detected[1].has('hidden')).toBe(false);
  intel.update(v, 1, () => site);
  intel.fog.watch(1);
  expect(intel.fog.isVisible(1, 0)).toBe(true);
  expect(intel.get('site')?.current).toBe(true);
  site.turrets.push(2);
  v.clear();
  v.detect('site', 7, s => s === 2);
  intel.update(v, 2, (_, s) => { expect(s).toBe(2); return site; });
  expect(intel.get('site')).toEqual({ current: false, version: 1, value: { turrets: [1] } });
  expect(intel.fog.isExplored(7, 0)).toBe(true);
  intel.fog.watch(2);
  expect(intel.fog.isExplored(7, 0)).toBe(false);
  expect(intel.get('site')?.value.turrets).toEqual([1, 2]);
  intel.fog.watch(0);
  expect(intel.get('site')).toBeUndefined();
  intel.fog.watch(1);
  v.clear();
  v.reveal(1, 7, 0, 1);
  v.detect('site', 7);
  intel.update(v, 3, () => site);
  expect(intel.get('site')?.value.turrets).toEqual([1, 2]);
  intel.update(v, 4, () => undefined);
  expect(intel.get('site')).toBeUndefined();
  intel.reset();
  intel.fog.watch(2);
  expect(intel.get('site')).toBeUndefined();
});

it('can retry an observation if capture fails on a later side', () => {
  const v = new SideVision<number>(1, 1, 2), local = new LastSeen<number, number>(1, 1, 2, structuredClone);
  v.detect(1, 0, () => true);
  local.fog.watch(1);
  expect(() => local.update(v, 1, (_, s) => {
    if (s === 2) throw new Error('capture failed');
    return 1;
  })).toThrow('capture failed');
  expect(local.get(1)).toBeUndefined();
  expect(local.update(v, 1, () => 2)).toBe(true);
  expect(local.get(1)?.value).toBe(2);
});

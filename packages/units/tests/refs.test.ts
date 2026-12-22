import { describe, expect, it } from 'vitest';
import { isLiveUnit, liveSlots, liveUids, pruneUnits, rememberUnits } from '../src/index.js';

function world(n: number) {
  return { alive: new Uint8Array(n).fill(1), uid: Int32Array.from({ length: n }, (_, i) => 100 + i) };
}

describe('unit references', () => {
  it('keeps the unprocessed tail without duplicating units if a filter throws', () => {
    const units = world(5);
    const refs = rememberUnits(units, [0, 1, 2, 3, 4]);
    units.alive[1] = 0;
    expect(() => pruneUnits(units, refs, slot => {
      if (slot === 3) throw new Error('filter failed');
      return true;
    })).toThrow('filter failed');
    expect(refs).toEqual(rememberUnits(units, [0, 2, 3, 4]));
  });

  it('a reference to a reused slot is no longer live', () => {
    const units = world(4);
    expect(isLiveUnit(units, 2, 102)).toBe(true);
    units.alive[2] = 0;
    expect(isLiveUnit(units, 2, 102)).toBe(false);
    units.alive[2] = 1;
    units.uid[2] = 900;
    expect(isLiveUnit(units, 2, 102)).toBe(false);
    expect(isLiveUnit(units, 2, 900)).toBe(true);
  });

  it('a slot outside the arrays is never live', () => {
    expect(isLiveUnit(world(2), 5, 0)).toBe(false);
  });

  it('works with plain arrays', () => {
    expect(isLiveUnit({ alive: [0, 1], uid: [7, 8] }, 1, 8)).toBe(true);
  });

  it('remembered units keep their order and drop replaced or filtered slots', () => {
    const units = world(6);
    const refs = rememberUnits(units, [4, 1, 3, 0]);
    units.uid[3] = 999;
    expect(liveSlots(units, refs)).toEqual([4, 1, 0]);
    expect(liveUids(units, refs)).toEqual([104, 101, 100]);
    expect(liveSlots(units, refs, s => s !== 1)).toEqual([4, 0]);
    expect(refs.slots).toEqual([4, 1, 3, 0]);
  });

  it('prunes in place and reports dropped slots', () => {
    const units = world(6);
    const refs = rememberUnits(units, [5, 2, 3, 1]);
    const slotsArray = refs.slots;
    expect(pruneUnits(units, refs)).toBe(false);
    units.alive[2] = 0;
    const dropped: number[] = [];
    expect(pruneUnits(units, refs, s => s !== 1, s => dropped.push(s))).toBe(true);
    expect(refs.slots).toBe(slotsArray);
    expect(refs).toEqual({ slots: [5, 3], uids: [105, 103] });
    expect(dropped).toEqual([2, 1]);
  });
});

import { describe, expect, it } from 'vitest';
import { UnitSelection } from '../src/index.js';

/** A world of `n` slots with UIDs handed out in order, and a per-slot team for the filter. */
function world(n: number) {
  let nextUid = 1;
  const units = { alive: new Uint8Array(n), uid: new Uint32Array(n), team: new Uint8Array(n) };
  const spawn = (slot: number, team = 0) => {
    units.alive[slot] = 1;
    units.uid[slot] = nextUid++;
    units.team[slot] = team;
  };
  const kill = (slot: number) => {
    units.alive[slot] = 0;
  };
  for (let s = 0; s < n; s++) spawn(s);
  return { units, spawn, kill };
}

const marked = (sel: UnitSelection) => [...sel.marks.keys()].filter(s => sel.marks[s]);

describe('UnitSelection', () => {
  it('replaces, adds and toggles, keeping selection order', () => {
    const { units } = world(8);
    const sel = new UnitSelection(units);
    expect(sel.set([3, 1, 3, 5])).toBe(3);
    expect(sel.slots).toEqual([3, 1, 5]);
    expect(sel.set([0, 1], 'add')).toBe(4);
    expect(sel.slots).toEqual([3, 1, 5, 0]);
    sel.set([1, 6, 6], 'toggle');
    expect(sel.slots).toEqual([3, 5, 0, 6]);
    expect(marked(sel)).toEqual([0, 3, 5, 6]);
    sel.set([2]);
    expect(sel.slots).toEqual([2]);
    expect(marked(sel)).toEqual([2]);
    sel.clear();
    expect(sel.size).toBe(0);
    expect(marked(sel)).toEqual([]);
  });

  it('applies the filter when selecting', () => {
    const { units, kill } = world(6);
    units.team.set([0, 1, 0, 1, 0, 0]);
    kill(4);
    const sel = new UnitSelection(units, s => units.team[s] === 0);
    sel.set([0, 1, 2, 3, 4, 5]);
    expect(sel.slots).toEqual([0, 2, 5]);
  });

  it('prunes dead, replaced and filtered members in place', () => {
    const { units, kill, spawn } = world(6);
    const sel = new UnitSelection(units, s => units.team[s] === 0);
    sel.set([5, 4, 3, 2, 1]);
    expect(sel.prune()).toBe(false);
    kill(4);
    spawn(3);
    units.team[1] = 1;
    expect(sel.liveSlots()).toEqual([5, 2]);
    expect(sel.slots).toEqual([5, 4, 3, 2, 1]);
    expect(sel.prune()).toBe(true);
    expect(sel.slots).toEqual([5, 2]);
    expect(marked(sel)).toEqual([2, 5]);
  });

  it('orders by the UIDs remembered at selection, never a new unit in a reused slot', () => {
    const { units, kill, spawn } = world(4);
    const sel = new UnitSelection(units);
    sel.set([2, 0]);
    const [a, b] = [units.uid[2], units.uid[0]];
    expect(sel.liveUids()).toEqual([a, b]);
    kill(2);
    spawn(2);
    expect(sel.liveUids()).toEqual([b]);
    expect(sel.liveSlots()).toEqual([0]);
  });

  it('recalls control groups in their member order', () => {
    const { units } = world(10);
    const sel = new UnitSelection(units);
    sel.set([7, 2, 9]);
    expect(sel.assignGroup(1)).toBe(3);
    sel.set([4, 2, 8]);
    expect(sel.appendGroup(1)).toBe(2);
    expect(sel.group(1)).toEqual([7, 2, 9, 4, 8]);
    sel.set([0]);
    expect(sel.recallGroup(1)).toBe(5);
    expect(sel.slots).toEqual([7, 2, 9, 4, 8]);
    sel.set([3]);
    sel.recallGroup(1, 'add');
    expect(sel.slots).toEqual([3, 7, 2, 9, 4, 8]);
    sel.recallGroup(1, 'toggle');
    expect(sel.slots).toEqual([3]);
    expect(sel.recallGroup(7)).toBe(1);
    expect(sel.slots).toEqual([3]);
    expect(sel.groupUids(1)).toEqual([7, 2, 9, 4, 8].map(s => units.uid[s]));
  });

  it('lists occupied groups by number and removes groups with no living member', () => {
    const { units, kill } = world(6);
    const sel = new UnitSelection(units);
    sel.set([1]);
    sel.assignGroup(5);
    sel.set([2, 3]);
    sel.assignGroup(0);
    sel.clear();
    expect(sel.assignGroup(3)).toBe(0);
    expect(sel.hasGroup(3)).toBe(false);
    expect(sel.occupiedGroups()).toEqual([
      { group: 0, slots: [2, 3] },
      { group: 5, slots: [1] },
    ]);
    sel.assignGroup(0);
    expect(sel.hasGroup(0)).toBe(false);
    sel.set([2, 3]);
    sel.assignGroup(0);
    kill(1);
    expect(sel.hasGroup(5)).toBe(false);
    expect(sel.occupiedGroups()).toEqual([{ group: 0, slots: [2, 3] }]);
    sel.clearGroup(0);
    expect(sel.hasGroup(0)).toBe(false);
  });

  it('keeps a group member the filter rejects for a while', () => {
    const { units } = world(4);
    const sel = new UnitSelection(units, s => units.team[s] === 0);
    sel.set([0, 1, 2]);
    sel.assignGroup(2);
    units.team[1] = 1;
    expect(sel.group(2)).toEqual([0, 2]);
    expect(sel.hasGroup(2)).toBe(true);
    sel.set([3]);
    expect(sel.appendGroup(2)).toBe(1);
    units.team[1] = 0;
    expect(sel.group(2)).toEqual([0, 1, 2, 3]);
  });

  it('a slot reused after the group was saved does not join the group', () => {
    const { units, kill, spawn } = world(5);
    const sel = new UnitSelection(units);
    sel.set([1, 3, 4]);
    sel.assignGroup(1);
    kill(3);
    spawn(3);
    expect(sel.group(1)).toEqual([1, 4]);
    sel.set([3]);
    sel.appendGroup(1);
    expect(sel.group(1)).toEqual([1, 4, 3]);
    expect(sel.groupUids(1)).toEqual([units.uid[1], units.uid[4], units.uid[3]]);
    sel.recallGroup(1);
    expect(sel.slots).toEqual([1, 4, 3]);
    sel.clearGroups();
    expect(sel.occupiedGroups()).toEqual([]);
  });
});

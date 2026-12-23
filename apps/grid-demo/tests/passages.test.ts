import { describe, expect, it } from 'vitest';
import { cellOf, type ClassId, GROUND, Passages, PH, PW } from '../src/passages.js';

const TOWN = cellOf(31, 9), WEST = cellOf(5, 13), QUARRY = cellOf(36, 21), CAMP = cellOf(20, 12);

describe('orders on the passages map', () => {
  it('everything open: every class walks to every place, over ground it may use', () => {
    const m = new Passages();
    for (const unit of ['infantry', 'wagon', 'sapper'] as ClassId[]) {
      for (const goal of [TOWN, WEST, QUARRY]) {
        const o = m.order(unit, CAMP, goal);
        expect(o.to).toBe(goal);
        expect(o.path[0]).toBe(CAMP);
        expect(o.path[o.path.length - 1]).toBe(goal);
        for (const c of o.path) expect(m.layers[unit].block[c]).toBe(0);
      }
    }
  });

  it('gate closed: the town lights up and units stop at its wall, but a sapper cuts in; reopening lets them carry on', () => {
    const m = new Passages();
    m.setOpen('gate', false);
    const o = m.order('infantry', CAMP, TOWN);
    expect(o.result).toBe('cut-off');
    expect(o.area!.cells.length).toBe(12 * 9);
    expect(o.area!.has(o.to)).toBe(false);
    expect(o.path[o.path.length - 1]).toBe(o.to);
    expect(m.order('sapper', CAMP, TOWN).path.some(c => GROUND[c] === 'timber')).toBe(true);
    m.setOpen('gate', true);
    expect(m.order('infantry', o.to, TOWN).to).toBe(TOWN);
  });

  it('bridge closed: infantry wades, a wagon stays on its bank', () => {
    const m = new Passages();
    m.setOpen('bridge', false);
    expect(m.order('infantry', CAMP, WEST).path.some(c => GROUND[c] === 'ford')).toBe(true);
    const o = m.order('wagon', CAMP, WEST);
    expect(o.result).toBe('over-limit');
    expect(o.to % PW).toBe(16);
  });

  it('nobody climbs out of the quarry', () => {
    const o = new Passages().order('infantry', QUARRY, CAMP);
    expect(GROUND[o.to]).toBe('quarry');
    expect(o.path.every(c => GROUND[c] === 'quarry')).toBe(true);
  });

  it('a unit caught in a closing passage still gets off it, and a wall is not a place to stand', () => {
    const m = new Passages();
    m.setOpen('bridge', false);
    const o = m.order('infantry', cellOf(15, 6), CAMP);
    expect(o.to).toBe(CAMP);
    expect(o.path.length).toBeGreaterThan(1);
    const wall = m.order('infantry', CAMP, cellOf(24, 8));
    expect(wall.result).toBe('blocked');
    expect(m.layers.infantry.block[wall.to]).toBe(0);
    expect(m.order('infantry', CAMP, cellOf(PW - 1, PH - 1)).to).toBe(cellOf(PW - 2, PH - 2));
  });
});

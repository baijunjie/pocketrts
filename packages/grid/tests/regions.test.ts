import { describe, expect, it } from 'vitest';
import { gridRegions } from '../src/index.js';

/** A grid from rows of text: '.' passable, '#' impassable. */
function grid(rows: string[]) {
  const w = rows[0].length, h = rows.length;
  const open = (c: number) => rows[(c / w) | 0][c % w] === '.';
  return { w, h, open };
}

describe('gridRegions', () => {
  it('all blocked: no regions, no largest', () => {
    const g = grid(['###', '###']);
    const r = gridRegions(g.w, g.h, g.open);
    expect(r.sizes).toEqual([]);
    expect(r.largest).toBe(-1);
    expect(Array.from(r.region)).toEqual([-1, -1, -1, -1, -1, -1]);
  });

  it('cells touching only diagonally are separate regions', () => {
    const g = grid(['.#', '#.']);
    const r = gridRegions(g.w, g.h, g.open);
    expect(Array.from(r.region)).toEqual([0, -1, -1, 1]);
    expect(r.sizes).toEqual([1, 1]);
  });

  it('a one-cell bridge joins two areas into one region', () => {
    const g = grid([
      '..#..',
      '.....',
      '..#..',
    ]);
    const r = gridRegions(g.w, g.h, g.open);
    expect(r.sizes).toEqual([13]);
    expect(r.largest).toBe(0);
    const cut = grid([
      '..#..',
      '..#..',
      '..#..',
    ]);
    expect(gridRegions(cut.w, cut.h, cut.open).sizes).toEqual([6, 6]);
  });

  it('regions are numbered in row-major order of their first cell; equal sizes keep the first', () => {
    const g = grid([
      '##..',
      '..#.',
      '..##',
    ]);
    const r = gridRegions(g.w, g.h, g.open);
    // The top-right region's first cell (2, 0) comes before the left one's (0, 1)
    expect(r.region[2]).toBe(0);
    expect(r.region[4]).toBe(1);
    expect(r.sizes).toEqual([3, 4]);
    expect(r.largest).toBe(1);
    const tie = grid(['..#..']);
    const t = gridRegions(tie.w, tie.h, tie.open);
    expect(t.sizes).toEqual([2, 2]);
    expect(t.largest).toBe(0);
  });

  it('asks only about cells inside the grid', () => {
    const asked: number[] = [];
    gridRegions(3, 2, c => { asked.push(c); return true; });
    expect(asked.every(c => c >= 0 && c < 6)).toBe(true);
  });
});

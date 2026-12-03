import { describe, expect, it } from 'vitest';
import { FogOfWar, stampDisc } from '../src/index.js';

const W = 8, H = 6;

/** Visible cells per side (index 0 unused), each side seeing the listed cells */
function sight(...sides: [number, number][][]): Uint8Array[] {
  return [new Uint8Array(W * H), ...sides.map(cells => {
    const v = new Uint8Array(W * H);
    for (const [x, y] of cells) v[y * W + x] = 1;
    return v;
  })];
}

const count = (a: Uint8Array): number => a.reduce((n, v) => n + v, 0);

describe('stampDisc', () => {
  const show = (vis: Uint8Array, w: number): string[] => {
    const out: string[] = [];
    for (let k = 0; k < vis.length; k += w) out.push(Array.from(vis.subarray(k, k + w)).map(v => (v ? '#' : '.')).join(''));
    return out;
  };

  it('marks a slightly full disc: radius 1 and 2; radius 0 marks nothing', () => {
    const w = 7;
    for (const [r, want] of [
      [0, ['.......', '.......', '.......', '.......', '.......', '.......', '.......']],
      [1, ['.......', '.......', '..###..', '..###..', '..###..', '.......', '.......']],
      [2, ['.......', '..###..', '.#####.', '.#####.', '.#####.', '..###..', '.......']],
    ] as [number, string[]][]) {
      const vis = new Uint8Array(w * w), st = new Uint8Array(w * w);
      stampDisc(vis, st, w, w, 3, 3, r);
      expect(show(vis, w), `r=${r}`).toEqual(want);
    }
  });

  it('clips at the raster edges', () => {
    const vis = new Uint8Array(16), st = new Uint8Array(16);
    stampDisc(vis, st, 4, 4, 0, 0, 2);
    expect(show(vis, 4)).toEqual(['###.', '###.', '##..', '....']);
  });

  it('skips a disc no larger than one already stamped from the same cell', () => {
    const vis = new Uint8Array(49), st = new Uint8Array(49);
    stampDisc(vis, st, 7, 7, 3, 3, 1);
    vis.fill(0);
    stampDisc(vis, st, 7, 7, 3, 3, 1);
    expect(vis.every(v => v === 0)).toBe(true);
    stampDisc(vis, st, 7, 7, 3, 3, 2);
    expect(vis.filter(v => v).length).toBe(21);
    expect(st[24]).toBe(2);
  });
});

describe('FogOfWar', () => {
  it('starts on the whole map, all visible and explored, and unseen for every side', () => {
    const fog = new FogOfWar(W, H, 2);
    expect(fog.side).toBe(0);
    expect(count(fog.visible)).toBe(W * H);
    expect(count(fog.explored)).toBe(W * H);
    fog.watch(1);
    expect(count(fog.visible)).toBe(0);
    expect(count(fog.explored)).toBe(0);
  });

  it('keeps each side\'s history apart when the view switches', () => {
    const fog = new FogOfWar(W, H, 2, 1);
    fog.update(sight([[1, 1]], [[6, 4]]), 1);
    fog.update(sight([[2, 1]], [[6, 5]]), 2);
    expect(fog.isExplored(1, 1) && fog.isExplored(2, 1)).toBe(true);
    expect(fog.isExplored(6, 4) || fog.isExplored(6, 5)).toBe(false);
    fog.watch(2);
    expect(fog.isExplored(6, 4) && fog.isExplored(6, 5)).toBe(true);
    expect(fog.isExplored(1, 1) || fog.isExplored(2, 1)).toBe(false);
    expect(fog.isVisible(6, 5) && !fog.isVisible(6, 4)).toBe(true);
    fog.watch(1);
    expect(count(fog.explored)).toBe(2);
    expect(fog.isVisible(2, 1) && !fog.isVisible(1, 1)).toBe(true);
  });

  it('accumulates sides that are not viewed', () => {
    const fog = new FogOfWar(W, H, 2, 1);
    fog.update(sight([], [[3, 3]]), 1);
    fog.update(sight([], []), 2);
    expect(fog.exploredOf(2)[3 * W + 3]).toBe(1);
    expect(fog.visibleOf(2)[3 * W + 3]).toBe(0);
  });

  it('a cell no longer seen goes dark but stays explored', () => {
    const fog = new FogOfWar(W, H, 1, 1);
    fog.update(sight([[4, 2]]), 1);
    expect(fog.isVisible(4, 2) && fog.isExplored(4, 2)).toBe(true);
    fog.update(sight([]), 2);
    expect(fog.isVisible(4, 2)).toBe(false);
    expect(fog.isExplored(4, 2)).toBe(true);
  });

  it('the whole-map view sees and has explored everything, and leaves the sides\' history alone', () => {
    const fog = new FogOfWar(W, H, 2, 1);
    fog.update(sight([[0, 0]], []), 1);
    fog.watch(0);
    expect(fog.isVisible(7, 5) && fog.isExplored(7, 5)).toBe(true);
    fog.update(sight([[1, 0]], []), 2);
    fog.watch(1);
    expect(count(fog.explored)).toBe(2);
  });

  it('does not take the same version twice', () => {
    const fog = new FogOfWar(W, H, 1, 1);
    const vis = sight([[1, 1]]);
    expect(fog.update(vis, 7)).toBe(true);
    vis[1][2 * W + 2] = 1;
    expect(fog.update(vis, 7)).toBe(false);
    expect(fog.isVisible(2, 2) || fog.isExplored(2, 2)).toBe(false);
    expect(fog.version).toBe(7);
    expect(fog.update(vis, 8)).toBe(true);
    expect(fog.isVisible(2, 2)).toBe(true);
  });

  it('reset forgets every side and takes the next update whatever its version', () => {
    const fog = new FogOfWar(W, H, 1, 1);
    fog.update(sight([[1, 1]]), 3);
    fog.reset();
    expect(count(fog.explored)).toBe(0);
    expect(fog.side).toBe(1);
    expect(fog.update(sight([[2, 2]]), 3)).toBe(true);
    expect(fog.isExplored(1, 1)).toBe(false);
  });

  it('rejects sides out of range and visible cells of the wrong size', () => {
    const fog = new FogOfWar(W, H, 2);
    expect(() => fog.watch(3)).toThrow(RangeError);
    expect(() => fog.watch(-1)).toThrow(RangeError);
    expect(() => fog.update([new Uint8Array(0), new Uint8Array(W * H)], 1)).toThrow(RangeError);
    expect(() => fog.update(sight([], []).map((v, s) => (s === 2 ? new Uint8Array(3) : v)), 1)).toThrow(RangeError);
    expect(fog.isVisible(-1, 0) || fog.isExplored(W, 0)).toBe(false);
  });
});

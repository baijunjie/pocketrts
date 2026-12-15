import { RNG } from '@pocketrts/determinism';
import type { MapPreset } from '@pocketrts/grid-demo/map';

export const SPAWN = [3, 3, 18, 26] as const;

type DemoMapId = 'corridor' | 'rocks' | 'pillars' | 'streets' | 'gates' | 'open';

/** Fixed terrain and starting positions for the lab's replay checksums. */
export const DEMO_MAPS: Record<DemoMapId, MapPreset> = {
  corridor: {
    id: 'corridor',
    name: 'Winding corridor',
    paint(m) {
      // Walls reaching alternately from the top and the bottom leave one long way through
      m.rect(22, 1, 23, 34, 'wall');
      m.rect(34, 9, 35, 42, 'wall');
      m.rect(46, 1, 47, 36, 'wall');
      m.rect(58, 7, 59, 42, 'wall');
      m.rect(36, 24, 41, 25, 'wall');
      m.rect(48, 14, 57, 20, 'mud');
    },
  },
  rocks: {
    id: 'rocks',
    name: 'Boulder field',
    paint(m) {
      const rng = new RNG(7);
      for (let k = 0; k < 4; k++) m.disc(rng.int(26, 64), rng.int(6, 38), rng.int(3, 4), 'mud');
      for (let k = 0; k < 36; k++) m.disc(rng.int(23, 67), rng.int(3, 40), rng.int(0, 2), 'wall');
    },
  },
  pillars: {
    id: 'pillars',
    name: 'Pillars in the way',
    start: [13, 22],
    paint(m) {
      // Pillars in open ground, one of them right on the route: a rank's wings pass a small one on either side
      for (const [x, y] of [[31, 15], [31, 28], [35, 21], [39, 13], [39, 26], [43, 18], [43, 31]]) m.rect(x, y, x + 1, y + 1, 'wall');
    },
  },
  streets: {
    id: 'streets',
    name: 'Parallel streets',
    start: [13, 20],
    paint(m) {
      // A block with four streets through it onto the same ground: a short one where the block is thin, a wide and a
      // narrow one straight through, and one that dips south on its way, twice as long. The ground on either side
      // is deep enough for the army to stand in column
      m.rect(28, 15, 42, 42, 'wall');
      m.rect(32, 1, 38, 14, 'wall');
      m.rect(32, 7, 38, 9, 'plain');
      m.rect(28, 18, 42, 21, 'plain');
      m.rect(28, 27, 42, 28, 'plain');
      m.rect(28, 33, 32, 35, 'plain');
      m.rect(30, 33, 32, 41, 'plain');
      m.rect(30, 39, 40, 41, 'plain');
      m.rect(38, 33, 40, 41, 'plain');
      m.rect(38, 33, 42, 35, 'plain');
    },
  },
  gates: {
    id: 'gates',
    name: 'Several gates',
    start: [13, 22],
    paint(m) {
      // One wall with many gates two and three cells wide, two or three cells of wall between them: the short pieces
      // of wall lie under the column's lane like trees, and the column goes through the gates within its width side
      // by side
      m.rect(35, 1, 36, 42, 'wall');
      for (const [y0, y1] of [[3, 4], [8, 10], [14, 15], [19, 21], [24, 26], [30, 31], [35, 37], [40, 41]]) m.rect(35, y0, 36, y1, 'plain');
    },
  },
  open: { id: 'open', name: 'Open field', paint() {} },
};

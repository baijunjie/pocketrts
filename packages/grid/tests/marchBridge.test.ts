import { describe, expect, it } from 'vitest';
import { BridgeGame } from './bridge.js';

describe('a column of 549 crossing an oblique bridge a seventh of its width', () => {
  it('keeps its ranks through the bridge mouths, where the trail passes cells that are solid on the grid', () => {
    // Every member as slow as the march allows: nobody can make up for a place that runs away from it
    const game = new BridgeGame(-44.12, -12, 6, false, {}, [0, 1, 2, 3].map(row => ({ row, radius: 7.2, speed: 33 }))).run(200);
    const s = game.summary();
    expect(s.rows).toBeGreaterThanOrEqual(16);
    expect(s.foldMax).toBeGreaterThan(3.5);
    // Everybody arrives, and on the way the members stay with their places: a narrow place of no width measured at a
    // bridge mouth would swing the ranks' places sideways faster than anyone can follow
    expect(s.done).toBeGreaterThan(0);
    expect(s.done).toBeLessThan(150);
    expect(s.lagMean).toBeLessThan(6);
    expect(s.apartPeak).toBeLessThan(10);
    expect(s.behind).toBeLessThan(1000);
  }, 60_000);

  it('strings out rather than crawl: the fast ranks cross at their own pace and the column closes up after it', () => {
    const game = new BridgeGame(0, 0, 0, false), g = game.g;
    const room = game.M.slack * g.depth;
    let most = 0, last = 0;
    while (game.done < 0 && game.tick < 200 * 30) {
      game.step();
      if (!g.alive) continue;
      let gaps = 0;
      for (let r = 0; r < g.rows; r++) {
        // A gap is never negative, and no rank is asked to move backwards
        expect(g.rowGap[r]).toBeGreaterThanOrEqual(0);
        expect(g.rowV[r]).toBeGreaterThanOrEqual(-1e-6);
        gaps += g.rowGap[r];
        // The ranks keep their order
        if (r > 0) expect(g.rowB[r]).toBeGreaterThan(g.rowB[r - 1]);
      }
      if (gaps > most) most = gaps;
      last = gaps;
    }
    const s = game.summary();
    // The slow ranks behind fell back in the bridge, by less than the column may string out, and were closing up again by the time the front rank arrived
    expect(most).toBeGreaterThan(g.depth / 4);
    expect(most).toBeLessThan(room);
    expect(last).toBeLessThan(most / 2);
    // The front rank never slows to a crawl, and the members stay with their places all the way
    expect(s.vMin).toBeGreaterThan(8);
    expect(s.crawlT).toBe(0);
    expect(s.marchT).toBeLessThan(105);
    expect(s.done).toBeGreaterThan(0);
    expect(s.done).toBeLessThan(125);
    expect(s.lagMean).toBeLessThan(5);
    expect(s.apartPeak).toBeLessThan(5);
  }, 60_000);

  it('with a slow rank at the rear, the front rank does not run ahead in the narrow place and then stand waiting for it', () => {
    // Three classes that trot at twice the pace of the last one, which hardly trots faster than the column marches
    const classes = [{ row: 0, radius: 7.5, speed: 56 }, { row: 1, radius: 7, speed: 56 }, { row: 2, radius: 7, speed: 56 }, { row: 3, radius: 8.5, speed: 28 }];
    const s = new BridgeGame(0, 0, 0, false, {}, classes).run(200).summary();
    // At the fast ranks' pace all the way through, the front rank crawls for some eleven seconds afterwards
    expect(s.crawlT).toBeLessThan(3);
    expect(s.vMin).toBeGreaterThan(5);
    // And the column is through no later for it
    expect(s.marchT).toBeLessThan(112);
    expect(s.done).toBeGreaterThan(0);
  }, 60_000);
});

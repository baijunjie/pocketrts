import { describe, expect, it } from 'vitest';
import { BridgeGame } from './bridge.js';
import { rankSpan, rankSpeeds } from './helpers.js';

describe('a column of 549 crossing an oblique bridge a seventh of its width', () => {
  it('keeps its ranks through the bridge mouths, where the trail passes cells that are solid on the grid', () => {
    // Every member as slow as the march: nobody can make up for a place that runs away from it
    const game = new BridgeGame(-44.12, -12, 6, false, {}, [0, 1, 2, 3].map(row => ({ row, radius: 7.2, speed: 33 }))).run(340);
    const s = game.summary();
    expect(s.rows).toBeGreaterThanOrEqual(16);
    expect(s.foldMax).toBeGreaterThan(3.5);
    // Everybody arrives, and on the way the members stay with their places: a narrow place of no width measured at a
    // bridge mouth would swing the ranks' places sideways faster than anyone can follow
    // Marching 240 wide rather than in its formation's 650, the column is nearly three times as deep as it was, and it
    // files over the bridge as long as its members stand, no place moving faster than a member can, sideways at the
    // bridge mouths included (264.8 s measured)
    expect(s.done).toBeGreaterThan(0);
    expect(s.done).toBeLessThan(340);
    expect(s.lagMean).toBeLessThan(6);
    // Members stepping aside along the bridge's sides count as apart (42 measured: the column keeps its spacing as it
    // narrows to the bridge, as dense before it as in the open, so more members are beside the bridge's sides at once)
    expect(s.apartPeak).toBeLessThan(48);
    expect(s.behind).toBeLessThan(1000);
  }, 60_000);

  it('stays one block behind the bridge: the ranks out of it wait for the ranks still in it, and the column closes up', () => {
    const game = new BridgeGame(0, 0, 0, false), g = game.g;
    let most = 0;
    while (game.done < 0 && game.tick < 200 * 30) {
      game.step();
      if (!g.alive) continue;
      let gaps = 0;
      for (let r = 0; r < g.rows; r++) {
        // No place moves backwards (beyond a hundredth of the pace)
        expect(rankSpeeds(g, r).slow).toBeGreaterThanOrEqual(-0.01 * g.speed);
        if (r > 0) {
          // The ranks keep their order
          const ahead = rankSpan(g, r - 1), span = rankSpan(g, r);
          expect(span.head).toBeGreaterThanOrEqual(ahead.head - 1e-6);
          expect(span.rear).toBeGreaterThanOrEqual(ahead.rear - 1e-6);
          // A rank of another kind begins a spacing behind the one ahead of it (ranks of one kind share rows)
          if (Math.abs(g.rowSp[r] - g.rowSp[r - 1]) < 1e-6 && g.rowRad[r] === g.rowRad[r - 1]) continue;
          // (less what a place may be ahead of the layout while it slows down instead of standing at once: 0.6 of an
          // eighth of a `trailStep`)
          const gap = span.head - ahead.rear - (g.rowD[r - 1] + g.rowD[r]) / 2;
          expect(gap).toBeGreaterThanOrEqual(-0.6 * (game.M.trailStep / 8) - 1e-6);
          gaps += gap;
        }
      }
      if (gaps > most) most = gaps;
    }
    const s = game.summary();
    // Behind the bridge the column flows out like water from a narrow mouth: the front rank goes no faster than the
    // ranks filing over let the block behind it grow, so the gaps between ranks stay small (the front rank crawls
    // while it waits for them, and the column arrives no later for it)
    expect(most).toBeLessThan(g.depth / 3);
    // The front rank waits behind the bridge for the rows still filing over (117.5 s measured)
    expect(s.marchT).toBeLessThan(130);
    expect(s.done).toBeGreaterThan(0);
    expect(s.done).toBeLessThan(160);
    expect(s.lagMean).toBeLessThan(5);
    // (49 measured, as above)
    expect(s.apartPeak).toBeLessThan(55);
  }, 60_000);

  it('with a slow rank at the rear, the front rank does not run ahead in the narrow place and then stand waiting for it', () => {
    // Three classes that trot at twice the pace of the last one, which hardly trots faster than the column marches
    const classes = [{ row: 0, radius: 7.5, speed: 56 }, { row: 1, radius: 7, speed: 56 }, { row: 2, radius: 7, speed: 56 }, { row: 3, radius: 8.5, speed: 28 }];
    const s = new BridgeGame(0, 0, 0, false, {}, classes).run(260).summary();
    // The front rank waits behind the bridge for the ranks still coming over, the slow rank last of all, so that the
    // column stays one block and is as long as its members stand: it crawls while they file over, but never stands
    expect(s.crawlT).toBeLessThan(95);
    expect(s.vMin).toBeGreaterThan(1);
    expect(s.marchT).toBeLessThan(225);
    expect(s.done).toBeGreaterThan(0);
  }, 60_000);
});

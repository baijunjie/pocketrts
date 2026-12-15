/**
 * Writes `current.json`: every scenario's metrics on the march as it stands, for the page to show beside
 * `baseline.json` (the march before the rebuild). Runs only with `--mode current`
 * (`pnpm --filter @pocketrts/march-lab current`); a plain test run skips it. With `SCENARIOS=id,id,…` in the
 * environment it runs only those and prints their metrics against the baseline instead of writing the file.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, it } from 'vitest';
import baseline from '../baseline.json';
import type { Metrics } from '../src/metrics.js';
import { Run } from '../src/runner.js';
import { SCENARIOS } from '../src/scenarios.js';
import { breathe } from './run.js';

const recorded = (baseline as unknown as { scenarios: Record<string, Metrics> }).scenarios;
const only = process.env.SCENARIOS?.split(',').filter(Boolean) ?? [];
const chosen = only.length ? SCENARIOS.filter(s => only.includes(s.id)) : SCENARIOS;
/** The metrics printed against the baseline when only some scenarios run. */
const SHOWN: (keyof Metrics)[] = [
  'finishS', 'finishRatio', 'startDelayS', 'frontGoS', 'walkRatioMax', 'walkRatioP95', 'pathRatioMax', 'pathRatioP95',
  'orderInvertShare', 'heavyOverlapTicks', 'heavyOverlapPairsMax', 'heavyOverlapPairS', 'marchOverlapPairsMax',
  'gaveUp', 'frontStallMaxS', 'cutOffUnits', 'placeDistMean', 'farSideUnitS', 'sideSteps', 'sideStepCells',
  'placeBackMemberTicks', 'rankEndBackTicks', 'overSpeedMemberTicks', 'overSpeedMax', 'bendPaceShare',
  'straightPaceShare', 'wallOverlapMemberTicks', 'formationS', 'laneOutS', 'formSlantShare', 'slantShareMax',
  'holeShareMax', 'rankMidSwing', 'rankMidSwingS', 'rankHoldSwing', 'rankHoldSwingS', 'deployFarMax',
  'unitOverNowMax', 'paceOverMax', 'paceOverS', 'drawnOutMax', 'drawnOutS', 'closeUpS', 'placeGapMin',
  'classMixShare', 'unitMixShare', 'rowBentShare', 'earlySpreadUnits', 'looseEarlyMax', 'looseEarlyUnitS',
  'laneWallCells', 'placeInWallS', 'placeCrossings', 'placeBodyS', 'restInWall', 'leaveLateralMax', 'cutOffMaxS',
  'placeSideSpeedMax', 'jitterRate', 'jitterWorst', 'unitSpeedMax', 'formUpS', 'offPlaceMaxS', 'frontStopGo',
  'frontSpeedChange', 'earlyHomeMax', 'deployPaceMax', 'rankHomeInversions', 'leaveDistMax', 'entryWaitMaxS',
  'millUnits', 'millUnitS', 'openShareMin', 'openingsUsed', 'openSideShare', 'funnelLoose', 'gatePaceMean',
  'gatePaceMax', 'gateFastShare', 'columns', 'restOffRowUnits', 'restClassPieces', 'restFarCells', 'msPerTick',
];

describe.runIf(import.meta.env.MODE === 'current')('current', () => {
  const scenarios: Record<string, Metrics> = {};
  it.each(chosen.map(s => [s.id, s] as const))('%s', async (_, sc) => {
    await breathe();
    const m = (scenarios[sc.id] = new Run(sc).runToEnd());
    if (!only.length) return;
    const b = recorded[sc.id];
    const rows = SHOWN.map(k => `${String(k).padEnd(24)} ${String(b?.[k]).padStart(10)} ${String(m[k]).padStart(10)}`);
    const open = m.openings.map((o, k) => `opening ${o.name}: share ${b?.openings[k]?.share} -> ${o.share}`);
    const cls = m.classesAtOpenings.map(c => `class ${c.name.padEnd(14)} loose ${c.loose} open ${c.open} pace mean ${c.paceMean} max ${c.paceMax} fast ${c.fastShare}`);
    console.log([`== ${sc.id} (baseline, current)`, ...rows, ...open, ...cls].join('\n'));
  }, 600_000);
  afterAll(() => {
    if (only.length || Object.keys(scenarios).length !== SCENARIOS.length) return;
    const file = fileURLToPath(new URL('../current.json', import.meta.url));
    const note = 'Metrics of every scenario on the march as it stands; regenerate with pnpm --filter @pocketrts/march-lab current. msPerTick depends on the machine.';
    writeFileSync(file, `${JSON.stringify({ note, scenarios }, null, 1)}\n`);
  });
});

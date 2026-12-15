/**
 * Runs one scenario in the background for the page and sends its recorded steps, spot keyframes and metrics back in
 * batches, so the page can replay what is computed while the rest is still running.
 */
import type { Metrics } from './metrics.js';
import type { Frame } from './record.js';
import { Run } from './runner.js';
import { scenarioOf } from './scenarios.js';
import { SNAP } from './snap.js';

export type ToWorker = { type: 'run'; id: string };
export type FromWorker =
  | { type: 'info'; N: number; ucls: Uint8Array; w: number; h: number; block: Uint8Array; mud: Uint8Array }
  | { type: 'error'; message: string }
  | { type: 'batch'; frames: Frame[]; spots: { tick: number; xy: Int32Array }[]; snaps: { tick: number; m: Metrics }[]; done: boolean };

const post = (msg: FromWorker, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);
/** Milliseconds of simulation between batches. */
const SLICE = 60;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const sc = scenarioOf(e.data.id);
  if (!sc) {
    post({ type: 'error', message: `no scenario ${e.data.id}` });
    return;
  }
  let run: Run;
  try {
    run = new Run(sc, { record: true });
  } catch (err) {
    post({ type: 'error', message: message(err) });
    return;
  }
  post({ type: 'info', N: run.N, ucls: run.sim.ucls.slice(), w: run.map.w, h: run.map.h, block: run.map.block.slice(), mud: run.map.mud.slice() });
  let snaps = [{ tick: 0, m: run.metrics() }];
  const slice = (): void => {
    try {
      const t0 = performance.now();
      while (!run.done && performance.now() - t0 < SLICE) {
        run.step();
        if (run.tick % SNAP === 0 || run.done) snaps.push({ tick: run.tick, m: run.metrics() });
      }
    } catch (err) {
      // (the steps computed so far go first, so the page can say where the run failed)
      post({ type: 'batch', frames: run.recording!.frames.splice(0), spots: run.recording!.spots.splice(0), snaps, done: false });
      post({ type: 'error', message: message(err) });
      return;
    }
    // What is sent is handed over, not kept twice
    const frames = run.recording!.frames.splice(0), spots = run.recording!.spots.splice(0);
    const transfer = frames.flatMap(f => [f.pos.buffer, f.place.buffer, f.probes.buffer, ...f.bands.map(b => b.buffer)]);
    post({ type: 'batch', frames, spots, snaps, done: run.done }, transfer);
    snaps = [];
    if (!run.done) setTimeout(slice, 0);
  };
  slice();
};

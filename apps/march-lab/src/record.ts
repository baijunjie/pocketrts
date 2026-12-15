/**
 * Recording a run for the replay page: every unit's position and place per step, the spots whenever they change, and
 * each column's band and probe. No DOM here.
 */
import { MARCH_POINT as TP, marchTrailAt, type March } from '@pocketrts/grid';
import { CELL } from '@pocketrts/grid-demo/map';
import { RULES, type Sim } from '@pocketrts/grid-demo/sim';

/** One recorded step for the replay. Positions in eighths of a world unit; a unit with no place has `NO_PLACE`. */
export interface Frame {
  pos: Int32Array;
  place: Int32Array;
  /** Per column on its way: the trail from the probe back to the last rank, as x, y of the middle line, the left and the right edge of the band per point. */
  bands: Float32Array[];
  /** Per column on its way: the probe's x and y. Then the goal cell (-1: none). */
  probes: Float32Array;
  goal: number;
}
/** A sentinel no recorded position takes (positions are never negative): a unit with no place, or no spots at all. */
export const NO_PLACE = -32768;
const Q = 8;

/** Whether every position on a map of w × h cells fits the replay's positions (eighths of a world unit in an `Int32Array`). */
export function replayFits(w: number, h: number): boolean {
  return Math.max(w, h) * CELL * Q < 2 ** 31;
}

/** A run's recording for the replay page: its recorded steps, and the spot keyframes (the spots as from a step on). */
export class Recorder {
  readonly frames: Frame[] = [];
  readonly spots: { tick: number; xy: Int32Array }[] = [];
  /** The spots recorded last, so that a keyframe is added only where they change. */
  private readonly lastSpots: Int32Array;

  constructor(private readonly N: number) {
    this.lastSpots = new Int32Array(2 * N).fill(NO_PLACE);
  }

  /** Record this step: every unit's position, and its place where `placeOk`. */
  capture(sim: Sim, tick: number, placeX: Float32Array, placeY: Float32Array, placeOk: Uint8Array): void {
    capture(this.frames, this.spots, this.lastSpots, sim, this.N, tick, placeX, placeY, placeOk);
  }
}

function capture(frames: Frame[], keys: { tick: number; xy: Int32Array }[], lastSpots: Int32Array, sim: Sim, N: number, tick: number,
  placeX: Float32Array, placeY: Float32Array, placeOk: Uint8Array): void {
  const pos = new Int32Array(2 * N), place = new Int32Array(2 * N).fill(NO_PLACE);
  for (let i = 0; i < N; i++) {
    pos[2 * i] = Math.round(sim.ux[i] * Q);
    pos[2 * i + 1] = Math.round(sim.uy[i] * Q);
    if (placeOk[i]) {
      place[2 * i] = Math.round(placeX[i] * Q);
      place[2 * i + 1] = Math.round(placeY[i] * Q);
    }
  }
  const spots = new Int32Array(2 * N);
  for (let i = 0; i < N; i++) {
    spots[2 * i] = Math.round(sim.spotX[i] * Q);
    spots[2 * i + 1] = Math.round(sim.spotY[i] * Q);
  }
  if (!sim.planned) spots.fill(NO_PLACE);
  if (!equal(spots, lastSpots)) {
    keys.push({ tick: tick, xy: spots });
    lastSpots.set(spots);
  }
  const on = sim.columns();
  frames.push({ pos, place, bands: on.map(band), probes: Float32Array.from(on.flatMap(g => [g.px, g.py])), goal: sim.goalCell });
}

const equal = (a: Int32Array, b: Int32Array): boolean => a.every((v, k) => v === b[k]);

/**
 * The march's trail from the probe back to its last rank, with the band a rank as wide as the column fills (narrower
 * where the column closes up, to one side where it moves over), as the grid demo draws it.
 */
function band(g: March): Float32Array {
  const rear = g.rear;
  const out: number[] = [];
  for (let b = 0; b <= rear; b += RULES.trailStep) {
    marchTrailAt(g, RULES, b);
    const L = TP.L, R = TP.R;
    const half = Math.min(g.width, L + R) / 2;
    const lo = half - L, hi = R - half;
    const mid = lo > hi ? (R - L) / 2 : lo > 0 ? lo : hi < 0 ? hi : 0;
    out.push(TP.x, TP.y);
    for (const side of [-1, 1]) {
      const d = mid + side * half;
      out.push(TP.x + (d < 0 ? TP.llx : TP.lx) * d, TP.y + (d < 0 ? TP.lly : TP.ly) * d);
    }
  }
  return Float32Array.from(out);
}

/** The current destination's seek bar. A preview holds only what the canvas needs.
 * To resume from it, repeat the original inputs at their fixed steps, including
 * earlier orders that decided which ranks and passages the army still occupies.
 */
import type { FormationShape } from '@pocketrts/grid';
import { routeBand } from './draw.js';
import type { MapPreset } from './map.js';
import { DT, HOME, IDLE, RULES, type Sim } from './sim.js';

type Order = Parameters<Sim['order']>;
type Change = { tick: number; input: Order | FormationShape };
const RESOLUTION = 1000;
// A blocked order must not leave a fast-forward loop running indefinitely.
const SEEK_LIMIT = Math.ceil(300 / DT);

function positions(sim: Sim) {
  return { ux: sim.ux.slice(), uy: sim.uy.slice() };
}

function targets(sim: Sim) {
  return { shape: sim.inside.shape, spotX: sim.spotX.slice(), spotY: sim.spotY.slice() };
}

export function trails(sim: Sim) {
  return sim.columns().map(g => ({ band: routeBand(g, RULES), px: g.px, py: g.py }));
}

function preview(sim: Sim, progress: number, spots: ReturnType<typeof targets>) {
  return { tick: sim.tick, progress, ...positions(sim), ...spots, trails: trails(sim),
    goalCell: sim.goalCell, field: sim.field };
}

type Preview = ReturnType<typeof preview>;

export class Timeline {
  private preset!: MapPreset;
  private initial!: FormationShape;
  private changes: Change[] = [];
  private next = 0;
  private start = 0;
  private samples: Preview[] = [];
  private spots!: ReturnType<typeof targets>;
  private restoring: Preview | null = null;
  private seeking: number | null = null;
  private pending: Change['input'][] = [];
  private seekSteps = 0;
  limited = false;
  private fraction = 0;
  playing = false;

  constructor(private readonly sim: Sim) {}

  get view() { return this.restoring ?? this.sim; }
  get shape() {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const input = this.pending[i];
      if (typeof input === 'string') return input;
    }
    return this.restoring?.shape ?? this.sim.inside.shape;
  }
  get elapsed() { return (this.view.tick - this.start) * DT; }
  get progress() { return this.restoring?.progress ?? this.fraction; }
  get requested() { return this.pending.some(Array.isArray) ? 0 : this.seeking ?? this.progress; }
  get queued() { return this.pending.length > 0; }
  get busy() { return !!this.restoring || this.seeking !== null; }
  get active() { return this.samples.length > 0; }

  reset(preset: MapPreset, shape: FormationShape): void {
    this.preset = preset;
    this.initial = shape;
    this.sim.loadMap(preset);
    this.sim.setFormation(shape);
    this.start = this.next = this.fraction = 0;
    this.samples = [];
    this.changes = [];
    this.pending = [];
    this.restoring = this.seeking = null;
    this.limited = this.playing = false;
  }

  private apply(input: Change['input']): void {
    if (typeof input === 'string') this.sim.setFormation(input);
    else this.sim.order(...input);
  }

  /** A new destination starts a fresh range. Changing ranks edits this trip at the displayed step. */
  change(input: Change['input']): void {
    this.limited = false;
    this.seeking = null;
    if (this.restoring) {
      this.pending.push(input);
      return;
    }
    if (typeof input === 'string' && !this.active) {
      this.initial = input;
      this.sim.setFormation(input);
      return;
    }
    this.apply(input);
    if (!this.sim.planned) return;
    const tick = this.sim.tick;
    this.changes.length = this.next;
    this.changes.push({ tick, input });
    this.next++;
    if (typeof input !== 'string') {
      this.start = tick;
      this.fraction = 0;
      this.samples = [];
    } else {
      this.samples = this.samples.filter(s => s.tick < tick);
      this.fraction = Math.min(this.fraction, 1 - 1 / RESOLUTION);
    }
    this.spots = targets(this.sim);
    this.samples.push(preview(this.sim, this.fraction, this.spots));
    this.playing = true;
  }

  /** Seek to the first recorded step at this fraction, or run ahead in slices until we reach it. */
  seek(fraction: number): void {
    if (!this.active || this.pending.length) return;
    this.limited = this.playing = false;
    this.seekSteps = 0;
    // Normalize decimal percentages (99.9 / 100 is slightly above 0.999).
    fraction = Math.round(fraction * RESOLUTION) / RESOLUTION;
    let index = this.samples.findIndex(s => s.progress >= fraction);
    // A short walk can cover several divisions per tick. An arrow key must
    // still be able to leave the current tick in either direction.
    if (index > 0 && fraction < this.progress && this.samples[index].progress >= this.progress) {
      do index--; while (index > 0 && this.samples[index].progress >= this.progress);
    }
    const sample = this.samples[index];
    this.seeking = sample ? null : fraction;
    const target = sample ?? this.samples[this.samples.length - 1];
    if (!sample && !this.restoring && this.sim.tick >= target.tick) return;
    this.restoring = target;
    if (this.sim.tick > target.tick) {
      this.sim.loadMap(this.preset);
      this.sim.setFormation(this.initial);
      this.next = 0;
    }
  }

  toggle(): void {
    if (!this.active || this.queued) return;
    this.limited = false;
    if (this.progress === 1) this.seek(0);
    this.seeking = null;
    this.playing = !this.playing;
  }

  /** Do one unit of seek work, so long jumps can yield to drawing and new input. */
  advance(): void {
    const sim = this.sim;
    if (this.restoring) {
      while (this.next < this.changes.length && this.changes[this.next].tick === sim.tick) {
        this.apply(this.changes[this.next++].input);
      }
      if (sim.tick < this.restoring.tick) {
        sim.step();
        return;
      }
      this.fraction = this.restoring.progress;
      this.spots = targets(sim);
      this.restoring = null;
      for (const input of this.pending.splice(0)) this.change(input);
      return;
    }
    if (!this.playing && this.seeking === null) return;
    sim.step();
    // Replay any changes of formation still ahead of the scrubbed position.
    while (this.next < this.changes.length && this.changes[this.next].tick === sim.tick) {
      this.apply(this.changes[this.next++].input);
      this.spots = targets(sim);
    }
    const end = this.next === this.changes.length && !sim.marching() && sim.inside.motion.state.every(s => s === HOME || s === IDLE);
    // Estimate the remaining walk from all fitted spots. A detour can lengthen
    // it, so keep the slider monotone and reserve the endpoint for actual rest.
    let remaining = 0;
    for (let i = 0; i < sim.N; i++) remaining += (sim.spotX[i] - sim.ux[i]) ** 2 + (sim.spotY[i] - sim.uy[i]) ** 2;
    const seconds = Math.sqrt(remaining / sim.N) / sim.inside.pace;
    const division = Math.floor(RESOLUTION * this.elapsed / (this.elapsed + seconds));
    this.fraction = end ? 1 : Math.max(this.fraction, Math.min(RESOLUTION - 1, division) / RESOLUTION);
    const last = this.samples[this.samples.length - 1];
    // Keep at most one image per slider division, even on a stalled order.
    if (sim.tick > last.tick && this.fraction > last.progress) {
      this.samples.push(preview(sim, this.fraction, this.spots));
    }
    if (this.seeking !== null && this.fraction >= this.seeking) this.seeking = null;
    if (this.seeking !== null && ++this.seekSteps >= SEEK_LIMIT) {
      this.seeking = null;
      this.limited = true;
    }
    if (end) this.playing = false;
  }
}

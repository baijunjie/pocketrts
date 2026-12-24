import type { Lockstep } from './lockstep.js';
import type { LockstepQueue } from './queue.js';

/**
 * An ordered simulation session. A SimClient from @pocketrts/sync fits directly. Its command source must be the
 * match. Do not step it elsewhere. Calls such as save and restore share the same ordered stream as the batches.
 */
export interface MatchSimulation {
  /** Number of slots acknowledged by this session, including paused slots. Restoring a save does not increment it. */
  readonly frame: number;
  /** True until the batch or any other pending work has completed. */
  readonly busy: boolean;
  /** Report terminal failures even when they leave the simulation idle. */
  readonly failure?: unknown;
  readonly alive?: boolean;
  /** Pull one slot from match.take() synchronously. Return false if none was taken. */
  step(): boolean;
  /** Label the last slot of the pending batch. Return the label unchanged with its integer digest. */
  checkpoint(label: number): void;
  /** Post the entire batch, including all slots following a pause. */
  flush(stopOnPause: false): void;
  /** Owned by the Kit while attached. Digests can arrive late and out of order. */
  onChecksum: ((label: number, value: number) => void) | null;
}

/** A session counts frames since startup, while the scheduler counts slots since the start of the match. */
export class BatchDriver<C> {
  private simulation?: MatchSimulation;
  private offset = 0;
  private label = 0;
  private readonly turns = new Map<number, number>();
  private source?: LockstepQueue<C>;
  private buffered = false;
  private release?: () => void;

  constructor(private readonly checked?: (turn: number, value: number) => void) {}

  get ready(): boolean { return !!this.simulation; }
  get busy(): boolean { return !this.simulation || this.simulation.busy; }
  get slot(): number { return this.offset + (this.simulation?.frame ?? 0); }

  /** Slots were taken for a batch that has not been sent. */
  get partial(): boolean { return this.buffered; }

  start(simulation: MatchSimulation): void {
    this.simulation = simulation;
    this.restored(0);
    this.check();
  }

  restored(slot: number): void {
    this.offset = slot - this.simulation!.frame;
  }

  bind(scheduler: Lockstep): void {
    const sim = this.simulation!;
    const previous = sim.onChecksum;
    const receive = (label: number, value: number) => {
      if (this.release !== release) return;
      const turn = this.turns.get(label);
      if (turn === undefined) return;
      this.turns.delete(label);
      scheduler.checksum(turn, value);
      if (this.release === release) this.checked?.(turn, value);
    };
    const release = () => {
      if (sim.onChecksum === receive) sim.onChecksum = previous;
    };
    this.release = release;
    sim.onChecksum = receive;
  }

  detach(permanent = false): void {
    this.release?.();
    this.release = undefined;
    this.turns.clear();
    // A synchronous disconnect while reporting progress can strand an unsent partial batch. It must never flush
    // into a new connection, even when that connection restores a snapshot first.
    if (permanent || this.buffered) {
      this.offset = this.slot;
      this.simulation = undefined;
    }
    this.source = undefined;
  }

  take(): C[] | null {
    const queue = this.source;
    this.source = undefined;
    const commands = queue?.take() ?? null;
    if (commands) this.buffered = true;
    return commands;
  }

  check(): void {
    const sim = this.simulation;
    if (sim?.failure) throw sim.failure;
    if (sim?.alive === false) throw new Error('the simulation stopped');
  }

  step(queue: LockstepQueue<C>): boolean {
    const before = queue.lockstep.slot;
    this.source = queue;
    try {
      const stepped = this.simulation!.step();
      if (queue.lockstep.slot !== before + Number(stepped)) throw new Error('step must take exactly one slot on success');
      return stepped;
    } finally {
      this.source = undefined;
    }
  }

  checkpoint(turn: number): void {
    // A stale reply can reach even the new listener after reconnecting and replaying the same turn.
    this.turns.set(++this.label, turn);
    this.simulation!.checkpoint(this.label);
  }

  flush(): void {
    this.simulation!.flush(false);
    this.buffered = false;
    this.check();
  }
}

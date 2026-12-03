import type { SyncSchema } from './schema.js';
import { SnapshotWriter, type Snapshot } from './snapshot.js';

/**
 * What the game supplies to run its simulation in a session. `O` is the setup options (structured-clonable), `C` a
 * command (structured-clonable), `G` the game's authoritative object and `S` the state the sync schema reads.
 */
export interface SimRules<O, C, G, S> {
  /** Build the authoritative game. The replica is built from the same options by the same code. */
  create(opts: O): G;
  /** The state the snapshots read. */
  state(game: G): S;
  /**
   * Run `cmds`, then advance one tick. Returns whether the game advanced; false means it is paused (the commands
   * still ran, so a resume command takes effect).
   */
  step(game: G, cmds: readonly C[]): boolean;
  /** A checksum of the authoritative state, for frames that ask for a checkpoint. */
  checksum?(game: G): number;
  /** Named requests besides stepping (debug tools, benchmarks, exporting a recording, …): the result must be structured-clonable. */
  calls?: Record<string, (game: G, arg: unknown) => unknown>;
}

/** One tick to run: the commands that run before it, and an optional checkpoint label to take a checksum after it. */
export interface Frame<C> {
  cmds: C[];
  checkpoint?: number;
}

/** Messages to the simulation. */
export type ToSim<O, C> =
  | { k: 'init'; opts: O }
  /**
   * Run the frames in order. With `stopOnPause`, the frames after one that did not advance are dropped (a single-player
   * game paused by a command); without it, paused frames still run their commands (a lockstep match, where every frame
   * is a turn all peers run).
   */
  | { k: 'run'; frames: Frame<C>[]; stopOnPause: boolean }
  | { k: 'call'; id: number; name: string; arg: unknown };

/** Messages from the simulation. Every reply but `failed` carries the snapshot taken after handling the request. */
export type FromSim =
  | { k: 'ready'; snap: Snapshot }
  /**
   * `frames`: how many frames ran (the rest were dropped by `stopOnPause`); `ticks`: how many of them advanced;
   * `sums`: [checkpoint label, checksum]; `ms`: time spent running and snapshotting.
   */
  | { k: 'ran'; snap: Snapshot; frames: number; ticks: number; sums: [number, number][]; ms: number }
  | { k: 'reply'; id: number; snap: Snapshot; value?: unknown; error?: string }
  /** The game could not be built or failed while running; the session is over. */
  | { k: 'failed'; message: string };

export interface SimReply {
  msg: FromSim;
  /** The buffers to transfer with the message. */
  transfer: ArrayBuffer[];
}

const now = (): number => globalThis.performance?.now() ?? Date.now();

function describe(err: unknown): string {
  return err instanceof Error ? (err.stack ?? `${err.name}: ${err.message}`) : String(err);
}

/**
 * The simulation's end of a session, independent of how messages travel: it holds the authoritative game, runs the
 * frames it is sent and answers each request with one reply. `serveSim` connects it to a Web Worker's scope,
 * `LocalTransport` runs it on the calling thread.
 */
export class SimHost<O, C, G, S> {
  private current: G | null = null;
  private writer: SnapshotWriter<S> | null = null;
  private failure: string | null = null;

  constructor(readonly rules: SimRules<O, C, G, S>, readonly schema: SyncSchema<S>) {}

  /** The authoritative game, or null before `init` succeeds. */
  get game(): G | null {
    return this.current;
  }

  handle(msg: ToSim<O, C>): SimReply {
    if (this.failure !== null) return this.failed(this.failure);
    switch (msg.k) {
      case 'init': return this.init(msg.opts);
      case 'run': return this.run(msg.frames, msg.stopOnPause);
      case 'call': return this.call(msg.id, msg.name, msg.arg);
    }
  }

  private init(opts: O): SimReply {
    try {
      const game = this.rules.create(opts);
      this.current = game;
      this.writer = new SnapshotWriter(this.schema, this.rules.state(game));
      const { snapshot, transfer } = this.writer.write();
      return { msg: { k: 'ready', snap: snapshot }, transfer };
    } catch (err) {
      return this.fail(err);
    }
  }

  private run(frames: Frame<C>[], stopOnPause: boolean): SimReply {
    const game = this.current;
    const writer = this.writer;
    if (game === null || !writer) return this.fail(new Error('run before the game was built'));
    try {
      const t0 = now();
      const sums: [number, number][] = [];
      let ticks = 0;
      let ran = 0;
      for (const f of frames) {
        ran++;
        const advanced = this.rules.step(game, f.cmds);
        if (advanced) ticks++;
        if (f.checkpoint !== undefined) {
          if (!this.rules.checksum) throw new Error('a frame asks for a checkpoint but the rules have no checksum');
          sums.push([f.checkpoint, this.rules.checksum(game)]);
        }
        if (!advanced && stopOnPause) break;
      }
      const { snapshot, transfer } = writer.write();
      return { msg: { k: 'ran', snap: snapshot, frames: ran, ticks, sums, ms: now() - t0 }, transfer };
    } catch (err) {
      return this.fail(err);
    }
  }

  private call(id: number, name: string, arg: unknown): SimReply {
    const game = this.current;
    const writer = this.writer;
    if (game === null || !writer) return this.fail(new Error(`call "${name}" before the game was built`));
    let value: unknown;
    let error: string | undefined;
    const fn = this.rules.calls?.[name];
    if (!fn) error = `no call named "${name}"`;
    else {
      try {
        // Cloned here so a result that cannot be posted rejects this call instead of failing the session
        value = structuredClone(fn(game, arg));
      } catch (err) {
        error = describe(err);
      }
    }
    try {
      // Taken even when the call failed: whatever it changed before throwing reaches the replica
      const { snapshot, transfer } = writer.write();
      const msg: FromSim = { k: 'reply', id, snap: snapshot };
      if (error === undefined) msg.value = value;
      else msg.error = error;
      return { msg, transfer };
    } catch (err) {
      return this.fail(err);
    }
  }

  private fail(err: unknown): SimReply {
    this.failure = describe(err);
    return this.failed(this.failure);
  }

  /**
   * End the session over an error outside `handle`, such as a reply that could not be posted; returns the reply to
   * post instead.
   */
  crash(err: unknown): SimReply {
    return this.failure !== null ? this.failed(this.failure) : this.fail(err);
  }

  private failed(message: string): SimReply {
    return { msg: { k: 'failed', message }, transfer: [] };
  }
}

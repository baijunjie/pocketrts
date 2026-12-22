import type { Frame, FromSim, ToSim } from './host.js';
import type { SyncSchema } from './schema.js';
import { SnapshotReplica, type Snapshot } from './snapshot.js';
import type { SimTransport } from './transport.js';

/** Where the commands of each frame come from: a local queue, or a lockstep scheduler's turns. */
export interface CommandSource<C> {
  /**
   * The commands of frame `frame`, or null when they are not known yet (a lockstep turn still waiting for peers); the
   * session then does not step. Frames are numbered from 1 after setup and count every frame the simulation ran,
   * paused or not, so in a lockstep match a frame is a slot. Frames dropped by `stopOnPause` never ran: their numbers
   * are asked for again, and a source that removes commands as it hands them out loses theirs.
   */
  take(frame: number): C[] | null;
}

export interface SimClientOptions<O, C, S> {
  transport: SimTransport<O, C>;
  /** Setup options, sent to the simulation to build the authoritative game. */
  opts: O;
  schema: SyncSchema<S>;
  /**
   * Build the replica state from the same options, by the same code as the authority. Called after the setup request
   * is posted, so both ends build at the same time.
   */
  replica: () => S;
  commands: CommandSource<C>;
  /** The duration of one tick, in the unit `alpha` is given. */
  tickTime: number;
  /**
   * The transport to switch to when the first one fails before the game is ready (a worker that cannot start). Used
   * once; the setup request and every request sent so far are sent again on it.
   */
  fallback?: () => SimTransport<O, C>;
}

/**
 * Why a session ended. `phase` tells whether the game had been ready (`run`) or not (`init`); `reason` whether the
 * transport failed, the simulation threw, or a snapshot could not be applied to the replica.
 */
export class SimFailure extends Error {
  constructor(
    readonly phase: 'init' | 'run',
    readonly reason: 'transport' | 'simulation' | 'replica',
    message: string,
  ) {
    super(message);
    this.name = 'SimFailure';
  }
}

type Status = 'starting' | 'running' | 'failed' | 'destroyed';

interface PendingCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

const describe = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === 'object' && e !== null && 'message' in e ? String(e.message) : String(e);

/**
 * The calling thread's end of a session: holds the replica, batches the frames stepped since the last flush into one
 * request, applies the snapshot each reply carries, and reports failures.
 *
 * A request is in flight from posting until its reply; while any is (`busy`), the main loop should not step, so a
 * simulation that falls behind slows the game down instead of queueing work. The setup request counts as one.
 */
export class SimClient<O, C, S> {
  /** The replica: what rendering, interface and sound read. */
  readonly replica: S;
  /** Ticks the authority has advanced, as of the last snapshot applied. */
  tick = 0;
  /** Frames the authority has run (advanced or paused), as of the last snapshot applied. */
  frame = 0;
  /** Average simulation time per tick (ms) of the last request that advanced. */
  simMs = 0;
  /** Whether the session switched to the fallback transport. */
  fellBack = false;
  /** Checksums of frames stepped with a checkpoint, as they arrive. */
  onChecksum: ((label: number, value: number) => void) | null = null;
  /** Called once when the session fails; `ready` rejects too if the game was not ready yet. */
  onFailure: ((failure: SimFailure) => void) | null = null;
  /** Resolves when the authority has been built and its first snapshot applied; rejects on an `init` failure or `destroy`. */
  readonly ready: Promise<void>;

  private transport: SimTransport<O, C>;
  private readonly sync: SnapshotReplica<S>;
  private readonly commands: CommandSource<C>;
  private readonly tickTime: number;
  private fallback: (() => SimTransport<O, C>) | undefined;
  private status: Status = 'starting';
  private failureOf: SimFailure | null = null;
  private frames: Frame<C>[] = [];
  /** The last `step` added a frame that is still in the batch: `checkpoint` labels it. */
  private stepped = false;
  /** Frames carried by each request in flight, in posting order; replies come back in that order. */
  private readonly inflight: number[] = [];
  private inflightFrames = 0;
  private readonly calls = new Map<number, PendingCall>();
  private nextCall = 1;
  /** Requests posted before the game was ready, to send again on the fallback transport. */
  private sent: ToSim<O, C>[] | null = [];
  private settle: { resolve: () => void; reject: (e: Error) => void } = { resolve: () => {}, reject: () => {} };

  constructor(options: SimClientOptions<O, C, S>) {
    this.transport = options.transport;
    this.commands = options.commands;
    this.tickTime = options.tickTime;
    this.fallback = options.fallback;
    this.ready = new Promise<void>((resolve, reject) => (this.settle = { resolve, reject }));
    // A caller that never awaits `ready` must not see an unhandled rejection; awaiting it still rejects
    this.ready.catch(() => {});
    this.listen();
    try {
      this.post({ k: 'init', opts: options.opts }, 0);
      this.replica = options.replica();
    } catch (err) {
      this.close('destroyed');
      throw err;
    }
    this.sync = new SnapshotReplica(options.schema, this.replica);
  }

  /** A request is in flight: do not step until it is answered. */
  get busy(): boolean {
    return this.inflight.length > 0;
  }

  /** Why the session ended, or null while it runs. */
  get failure(): SimFailure | null {
    return this.failureOf;
  }

  /** Whether the session can still step (not failed or destroyed). */
  get alive(): boolean {
    return this.status === 'starting' || this.status === 'running';
  }

  /**
   * Take the next frame's commands and add the frame to the batch. Returns false without stepping when the command
   * source has none yet, when `skipEmpty` is set and there are no commands (a paused single-player game only posts
   * frames that carry commands), or when the session is over.
   */
  step(skipEmpty = false): boolean {
    this.stepped = false;
    if (!this.alive) return false;
    const cmds = this.commands.take(this.frame + 1 + this.inflightFrames + this.frames.length);
    if (cmds === null || (skipEmpty && !cmds.length)) return false;
    this.frames.push({ cmds });
    this.stepped = true;
    return true;
  }

  /**
   * Take a checksum after the frame the last `step` added, reported through `onChecksum` with `label`. Does nothing
   * when that step added no frame or the batch has been flushed since.
   */
  checkpoint(label: number): void {
    if (this.stepped) this.frames[this.frames.length - 1].checkpoint = label;
  }

  /** Post the frames stepped since the last flush as one request (see `ToSim` for `stopOnPause`). */
  flush(stopOnPause: boolean): void {
    if (!this.frames.length || !this.alive) return;
    const frames = this.frames;
    this.frames = [];
    this.stepped = false;
    try {
      this.post({ k: 'run', frames, stopOnPause }, frames.length);
    } catch (err) {
      // The command source already consumed these slots. Continuing would skip them.
      this.fail(this.status === 'starting' ? 'init' : 'run', 'transport', describe(err));
    }
  }

  /**
   * The render interpolation factor for `acc`, the main loop's time left over from whole ticks. Frames stepped but not
   * applied yet count as time ahead, so while a request is in flight the replica, still at the last snapshot, is drawn
   * at 1 rather than jumping back.
   */
  alpha(acc: number): number {
    const ahead = this.inflightFrames + this.frames.length;
    return Math.max(0, Math.min(1, (acc + ahead * this.tickTime) / this.tickTime));
  }

  /**
   * Send a named request to the simulation (see `SimRules.calls`). Resolves with its result once its snapshot is
   * applied; rejects when the call throws, when the session fails or is destroyed.
   */
  call(name: string, arg?: unknown): Promise<unknown> {
    if (!this.alive) return Promise.reject(this.failureOf ?? new Error('the session is destroyed'));
    const id = this.nextCall++;
    return new Promise((resolve, reject) => {
      this.calls.set(id, { resolve, reject });
      try {
        this.post({ k: 'call', id, name, arg }, 0);
      } catch (error) {
        this.calls.delete(id);
        reject(error);
      }
    });
  }

  /** End the session: terminate the transport, reject pending calls and, if not ready yet, `ready`. */
  destroy(): void {
    if (this.alive) this.close('destroyed');
  }

  private post(msg: ToSim<O, C>, frames: number): void {
    // The transport can signal an error or be torn down while cloning the request.
    const transport = this.transport;
    const index = this.inflight.length;
    this.sent?.push(msg);
    this.inflight.push(frames);
    this.inflightFrames += frames;
    try {
      transport.postMessage(msg);
    } catch (error) {
      if (!this.alive || this.transport !== transport) return;
      this.sent?.splice(index, 1);
      this.inflight.splice(index, 1);
      this.inflightFrames -= frames;
      throw error;
    }
  }

  private listen(): void {
    this.transport.onmessage = e => this.receive(e.data);
    this.transport.onerror = e => this.transportFailed(e);
  }

  private detach(): void {
    this.transport.onmessage = null;
    this.transport.onerror = null;
    this.transport.terminate();
  }

  private transportFailed(e: unknown): void {
    if (!this.alive) return;
    if (this.status === 'starting' && this.fallback && this.sent) {
      const fallback = this.fallback;
      this.fallback = undefined;
      try {
        const replacement = fallback();
        if (!this.alive) {
          replacement.terminate();
          return;
        }
        this.detach();
        this.transport = replacement;
        this.fellBack = true;
        this.listen();
        // Same requests, same order: the in-flight count is unchanged
        for (const m of this.sent) {
          if (!this.alive) return;
          this.transport.postMessage(m);
        }
      } catch (err) {
        if (!this.alive) return;
        this.fail('init', 'transport', `fallback failed: ${describe(err)}`);
      }
      return;
    }
    this.fail(this.status === 'starting' ? 'init' : 'run', 'transport', `transport failed: ${describe(e)}`);
  }

  private receive(m: FromSim): void {
    if (!this.alive) return;
    if (m.k === 'failed') {
      this.fail(this.status === 'starting' ? 'init' : 'run', 'simulation', m.message);
      return;
    }
    const frames = this.inflight.shift() ?? 0;
    this.inflightFrames -= frames;
    if (!this.applied(m.snap)) return;
    switch (m.k) {
      case 'ready':
        this.status = 'running';
        this.sent = null;
        this.settle.resolve();
        break;
      case 'ran':
        this.frame += m.frames;
        this.tick += m.ticks;
        if (m.ticks) this.simMs = m.ms / m.ticks;
        for (const [label, value] of m.sums) this.onChecksum?.(label, value);
        break;
      case 'reply': {
        const c = this.calls.get(m.id);
        this.calls.delete(m.id);
        if (m.error === undefined) c?.resolve(m.value);
        else c?.reject(new Error(m.error));
        break;
      }
    }
  }

  private applied(snap: Snapshot): boolean {
    try {
      this.sync.apply(snap);
      return true;
    } catch (err) {
      this.fail(this.status === 'starting' ? 'init' : 'run', 'replica', describe(err));
      return false;
    }
  }

  private fail(phase: 'init' | 'run', reason: SimFailure['reason'], message: string): void {
    if (!this.alive) return;
    const failure = new SimFailure(phase, reason, message);
    this.failureOf = failure;
    this.close('failed');
    this.onFailure?.(failure);
  }

  private close(status: 'failed' | 'destroyed'): void {
    const wasStarting = this.status === 'starting';
    this.status = status;
    this.detach();
    this.frames = [];
    this.stepped = false;
    this.inflight.length = 0;
    this.inflightFrames = 0;
    this.sent = null;
    const reason = this.failureOf ?? new Error('the session is destroyed');
    for (const c of this.calls.values()) c.reject(reason);
    this.calls.clear();
    if (wasStarting) this.settle.reject(reason);
  }
}
